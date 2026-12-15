import { execFile } from 'node:child_process';
import { resolve4 } from 'node:dns/promises';
import net from 'node:net';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import snmp from 'net-snmp';
import { db } from '../db/index.ts';
import {
  alertLogs,
  deviceLogs,
  devices,
  probeResults,
  telegramSettings,
} from '../db/schema.ts';

const execFileAsync = promisify(execFile);

const OID_SYS_DESCR = '1.3.6.1.2.1.1.1.0';
const OID_SYS_OBJECT_ID = '1.3.6.1.2.1.1.2.0';
const OID_SYS_UPTIME = '1.3.6.1.2.1.1.3.0';
const OID_SYS_NAME = '1.3.6.1.2.1.1.5.0';

export interface ProbeStepResult {
  probeType: 'icmp' | 'tcp' | 'dns' | 'http' | 'snmp';
  status: 'ok' | 'failed' | 'skipped';
  latencyMs: number | null;
  target: string;
  errorDetail: string | null;
}

export interface ProbeResult {
  status: 'up' | 'warning' | 'degraded' | 'down';
  latencyMs: number | null;
  sysName: string | null;
  sysDescr: string | null;
  sysUptime: string | null;
  upsBatteryCharge: number | null;
  upsBatteryMinutes: number | null;
  upsBatteryVoltage: string | null;
  upsBatteryTemp: number | null;
  upsOutputSource: string | null;
  error: string | null;
  probeResults: ProbeStepResult[];
}

export interface SnmpWalkEntry {
  oid: string;
  value: string;
}

export interface MonitorRuntimeState {
  isPolling: boolean;
  pollIntervalSec: number;
  lastPollStartedAt: string | null;
  lastPollFinishedAt: string | null;
  lastPollDurationMs: number | null;
  nextPollAt: string | null;
  lastCycleCount: number;
}

const runtimeState: MonitorRuntimeState = {
  isPolling: false,
  pollIntervalSec: 60,
  lastPollStartedAt: null,
  lastPollFinishedAt: null,
  lastPollDurationMs: null,
  nextPollAt: null,
  lastCycleCount: 0,
};

let pollTimer: NodeJS.Timeout | null = null;

export function getMonitorRuntimeState(): MonitorRuntimeState {
  return { ...runtimeState };
}

/**
 * Validates strict IPv4 syntax and blocks loopback / link-local metadata / unspecified targets.
 */
export function validateTargetIpv4(ip: string): { valid: boolean; reason?: string } {
  const trimmed = ip.trim();
  const ipv4Regex = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const match = ipv4Regex.exec(trimmed);
  if (!match) {
    return { valid: false, reason: 'Format IP harus IPv4 yang sah (contoh: 10.10.1.1).' };
  }
  const octets = match.slice(1, 5).map((n) => Number(n));
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
    return { valid: false, reason: 'Nilai oktet IPv4 harus antara 0 sampai 255.' };
  }
  const [a, b] = octets;
  if (a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224) {
    return {
      valid: false,
      reason: 'Alamat IP loopback (127.x), link-local (169.254.x), atau multicast tidak diizinkan.',
    };
  }
  return { valid: true };
}

function formatTimeticks(ticks: number): string {
  const totalSeconds = Math.floor(ticks / 100);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  return `${days}h ${hours}j ${mins}m`;
}

function parseSnmpString(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const text = (Buffer.isBuffer(val) ? val.toString('utf8') : String(val))
    .replace(/\0/g, '')
    .trim();
  return text.length > 0 ? text : null;
}

function parseSnmpNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  const str = parseSnmpString(val);
  if (!str) return null;
  const match = /-?\d+(?:\.\d+)?/.exec(str);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function formatVoltage(raw: number, unitScale: '0.1V' | '1V'): string {
  if (unitScale === '1V') {
    return `${raw.toFixed(1)} V`;
  }
  if (!Number.isInteger(raw)) {
    return `${raw.toFixed(1)} V`;
  }
  // Standard UPS-MIB & XPPC report 0.1 VDC (e.g., 136 = 13.6V, 542 = 54.2V).
  // If an agent returns < 100 as whole volts (e.g. 24 or 48), preserve as-is.
  const volts = raw >= 100 ? raw / 10 : raw;
  return `${volts.toFixed(1)} V`;
}

function mapUpsOutputSource(code: number): string {
  switch (code) {
    case 2:
      return 'Mati';
    case 3:
      return 'Normal (PLN)';
    case 4:
      return 'Bypass';
    case 5:
      return 'Baterai';
    case 6:
      return 'Booster';
    case 7:
      return 'Reducer';
    default:
      return 'Lainnya';
  }
}

function mapApcOutputStatus(code: number): string {
  switch (code) {
    case 2:
      return 'Normal (PLN)';
    case 3:
      return 'Baterai';
    case 4:
      return 'Booster';
    case 5:
    case 7:
    case 11:
      return 'Mati';
    case 6:
    case 9:
    case 10:
      return 'Bypass';
    case 12:
      return 'Reducer';
    default:
      return 'Lainnya';
  }
}

async function probeIcmp(ip: string): Promise<ProbeStepResult> {
  const started = Date.now();
  try {
    const isWin = process.platform === 'win32';
    const args = isWin ? ['-n', '1', '-w', '1200', ip] : ['-c', '1', '-W', '1', ip];
    const { stdout } = await execFileAsync('ping', args, { timeout: 2000 });
    const match = /time[=<]\s*([\d.]+)\s*ms/i.exec(stdout);
    const parsedMs = match ? Math.round(Number(match[1])) : Date.now() - started;
    return {
      probeType: 'icmp',
      status: 'ok',
      latencyMs: Math.max(1, parsedMs),
      target: ip,
      errorDetail: null,
    };
  } catch {
    return {
      probeType: 'icmp',
      status: 'failed',
      latencyMs: null,
      target: ip,
      errorDetail: 'ICMP timeout atau diblokir',
    };
  }
}

async function probeTcp(ip: string): Promise<ProbeStepResult> {
  const started = Date.now();
  const ports = [80, 443, 22, 23, 8291];
  for (const port of ports) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = new net.Socket();
      socket.setTimeout(800);
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
      socket.connect(port, ip);
    });
    if (ok) {
      return {
        probeType: 'tcp',
        status: 'ok',
        latencyMs: Math.max(1, Date.now() - started),
        target: `${ip}:${port}`,
        errorDetail: null,
      };
    }
  }
  return {
    probeType: 'tcp',
    status: 'failed',
    latencyMs: null,
    target: `${ip}:80/443/22/23/8291`,
    errorDetail: 'Tidak ada port management TCP umum yang terbuka',
  };
}

async function probeDns(target: string): Promise<ProbeStepResult> {
  const started = Date.now();
  try {
    const addresses = await resolve4(target);
    if (addresses.length === 0) {
      throw new Error('DNS tidak mengembalikan alamat IPv4');
    }
    return {
      probeType: 'dns',
      status: 'ok',
      latencyMs: Math.max(1, Date.now() - started),
      target,
      errorDetail: null,
    };
  } catch (error) {
    return {
      probeType: 'dns',
      status: 'failed',
      latencyMs: null,
      target,
      errorDetail: error instanceof Error ? error.message : 'DNS gagal',
    };
  }
}

async function probeHttp(url: string): Promise<ProbeStepResult> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return {
      probeType: 'http',
      status: 'ok',
      latencyMs: Math.max(1, Date.now() - started),
      target: url,
      errorDetail: null,
    };
  } catch (error) {
    return {
      probeType: 'http',
      status: 'failed',
      latencyMs: null,
      target: url,
      errorDetail: error instanceof Error ? error.message : 'HTTP gagal',
    };
  }
}

function getSingleOid(
  session: snmp.Session,
  oid: string,
): Promise<{ ok: boolean; value?: unknown; error?: string }> {
  return new Promise((resolve) => {
    session.get([oid], (err, varbinds) => {
      if (err || !varbinds || varbinds.length === 0) {
        resolve({ ok: false, error: err?.message ?? 'timeout' });
        return;
      }
      const vb = varbinds[0];
      if (snmp.isVarbindError(vb)) {
        resolve({ ok: false, error: 'noSuchObject' });
        return;
      }
      resolve({ ok: true, value: vb.value });
    });
  });
}

async function getOidsResilient(
  session: snmp.Session,
  oids: string[],
): Promise<{ values: Map<string, unknown>; error: string | null }> {
  const batchResult = await new Promise<{
    ok: boolean;
    values: Map<string, unknown>;
    error: string | null;
  }>((resolve) => {
    session.get(oids, (err, varbinds) => {
      const map = new Map<string, unknown>();
      if (err || !varbinds) {
        resolve({ ok: false, values: map, error: err?.message ?? 'SNMP timeout' });
        return;
      }
      for (const vb of varbinds) {
        if (!snmp.isVarbindError(vb)) {
          map.set(vb.oid, vb.value);
        }
      }
      resolve({ ok: true, values: map, error: null });
    });
  });

  if (batchResult.ok) {
    return { values: batchResult.values, error: null };
  }

  // On SNMPv1 agents, a single unsupported OID causes NoSuchName for the whole batch.
  // Retry individually unless the batch timed out completely.
  const isTimeout = /timed? out/i.test(batchResult.error ?? '');
  if (!isTimeout && oids.length > 1) {
    const map = new Map<string, unknown>();
    const singles = await Promise.all(oids.map((oid) => getSingleOid(session, oid)));
    let anySuccess = false;
    singles.forEach((res, idx) => {
      if (res.ok) {
        anySuccess = true;
        map.set(oids[idx], res.value);
      }
    });
    if (anySuccess) {
      return { values: map, error: null };
    }
  }

  return { values: new Map(), error: batchResult.error };
}

function walkSubtree(
  session: snmp.Session,
  baseOid: string,
  maxItems = 80,
  timeoutMs = 2000,
): Promise<Map<string, unknown>> {
  return new Promise((resolve) => {
    const map = new Map<string, unknown>();
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(map);
    };

    const timer = setTimeout(finish, timeoutMs);

    try {
      session.subtree(
        baseOid,
        20,
        (varbinds) => {
          for (const vb of varbinds) {
            if (!snmp.isVarbindError(vb)) {
              map.set(vb.oid, vb.value);
            }
            if (map.size >= maxItems) {
              return true;
            }
          }
          return false;
        },
        () => {
          finish();
        },
      );
    } catch {
      finish();
    }
  });
}

function findPrefixValue(map: Map<string, unknown>, prefix: string): unknown {
  if (map.has(`${prefix}.0`)) return map.get(`${prefix}.0`);
  if (map.has(`${prefix}.1`)) return map.get(`${prefix}.1`);
  if (map.has(prefix)) return map.get(prefix);
  for (const [oid, val] of map.entries()) {
    if (oid === prefix || oid.startsWith(`${prefix}.`)) {
      return val;
    }
  }
  return undefined;
}

function findAllPrefixNumbers(map: Map<string, unknown>, prefix: string): number[] {
  const nums: number[] = [];
  for (const [oid, val] of map.entries()) {
    if (oid === prefix || oid.startsWith(`${prefix}.`)) {
      const n = parseSnmpNumber(val);
      if (n !== null) nums.push(n);
    }
  }
  return nums;
}

interface UpsTelemetry {
  upsBatteryCharge: number | null;
  upsBatteryMinutes: number | null;
  upsBatteryVoltage: string | null;
  upsBatteryTemp: number | null;
  upsOutputSource: string | null;
  upsBatteryLowFlag: boolean;
}

function parseRfc1628Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const battStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.2.1'));
  if (battStatus === 3 || battStatus === 4) {
    upsBatteryLowFlag = true;
  }

  const secondsOnBatt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.2.2'));
  const mins = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.2.3'));
  if (mins !== null && mins >= 0) upsBatteryMinutes = Math.round(mins);

  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.2.4'));
  if (charge !== null && charge >= 0 && charge <= 100) {
    upsBatteryCharge = Math.round(charge);
  }

  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.2.5'));
  if (volt !== null && volt >= 0) {
    upsBatteryVoltage = formatVoltage(volt, '0.1V');
  }

  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.2.7'));
  if (temp !== null && temp > -30 && temp < 150) {
    upsBatteryTemp = Math.round(temp);
  }

  const src = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.2.1.33.1.4.1'));
  if (src !== null) {
    upsOutputSource = mapUpsOutputSource(src);
  }

  const inputVoltages = findAllPrefixNumbers(map, '1.3.6.1.2.1.33.1.3.3.1.3');
  const inputIsZero =
    inputVoltages.length > 0 && inputVoltages.every((v) => v >= 0 && v <= 50);

  if (
    ((secondsOnBatt !== null && secondsOnBatt > 0) || inputIsZero) &&
    upsOutputSource !== 'Mati'
  ) {
    upsOutputSource = 'Baterai';
  }

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseXppc935Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const battStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.2.1.1'));
  if (battStatus === 3 || battStatus === 4) upsBatteryLowFlag = true;

  const secOnBatt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.2.1.2'));
  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.2.2.1'));
  if (charge !== null && charge >= 0 && charge <= 100) {
    upsBatteryCharge = Math.round(charge);
  }

  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.2.2.2'));
  if (volt !== null && volt >= 0) {
    upsBatteryVoltage = formatVoltage(volt, '0.1V');
  }

  const rawTemp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.2.2.3'));
  if (rawTemp !== null && rawTemp > -30) {
    upsBatteryTemp = rawTemp > 100 ? Math.round(rawTemp / 10) : Math.round(rawTemp);
  }

  const runtime = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.2.2.4'));
  if (runtime !== null && runtime >= 0) {
    if (runtime > 100_000) upsBatteryMinutes = Math.round(runtime / 6000);
    else if (runtime > 300) upsBatteryMinutes = Math.round(runtime / 60);
    else upsBatteryMinutes = Math.round(runtime);
  }

  const outStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.4.1.1'));
  if (outStatus !== null) {
    upsOutputSource = mapApcOutputStatus(outStatus);
  }

  const inVolt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.935.1.1.1.3.2.1'));
  if (
    ((secOnBatt !== null && secOnBatt > 0) || (inVolt !== null && inVolt <= 50)) &&
    upsOutputSource !== 'Mati'
  ) {
    upsOutputSource = 'Baterai';
  }

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseApc318Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const battStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.2.1.1'));
  if (battStatus === 3 || battStatus === 4) upsBatteryLowFlag = true;

  const ticksOnBatt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.2.1.2'));
  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.2.2.1'));
  if (charge !== null && charge >= 0 && charge <= 100) {
    upsBatteryCharge = Math.round(charge);
  }

  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.2.2.2'));
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);

  const ticksRem = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.2.2.3'));
  if (ticksRem !== null && ticksRem >= 0) {
    upsBatteryMinutes = Math.round(ticksRem / 6000);
  }

  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.2.2.8'));
  if (volt !== null && volt >= 0) {
    upsBatteryVoltage = formatVoltage(volt, '1V');
  }

  const outStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.318.1.1.1.4.1.1'));
  if (outStatus !== null) {
    upsOutputSource = mapApcOutputStatus(outStatus);
  }

  if (ticksOnBatt !== null && ticksOnBatt > 0 && upsOutputSource !== 'Mati') {
    upsOutputSource = 'Baterai';
  }

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseSocomec4555Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const status = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.2.1'));
  if (status === 3 || status === 4) upsBatteryLowFlag = true;
  const secOnBatt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.2.2'));
  const mins = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.2.3'));
  if (mins !== null && mins >= 0) upsBatteryMinutes = Math.round(mins);
  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.2.4'));
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);
  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.2.5'));
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '0.1V');
  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.2.6'));
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);
  const src = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.4555.1.1.1.1.4.1'));
  if (src !== null) upsOutputSource = mapUpsOutputSource(src);
  if (secOnBatt !== null && secOnBatt > 0 && upsOutputSource !== 'Mati') {
    upsOutputSource = 'Baterai';
  }
  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseEaton534Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const secRem = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.534.1.2.1'));
  if (secRem !== null && secRem >= 0) upsBatteryMinutes = Math.round(secRem / 60);
  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.534.1.2.2'));
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '1V');
  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.534.1.2.4'));
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);
  const lowStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.534.1.2.5'));
  if (lowStatus === 2 || lowStatus === 3 || lowStatus === 4) upsBatteryLowFlag = true;
  const src = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.534.1.4.5'));
  if (src !== null) upsOutputSource = mapUpsOutputSource(src);

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp: null,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseCyberPower3808Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const status = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.2.1.1'));
  if (status === 3 || status === 4) upsBatteryLowFlag = true;
  const ticksOnBatt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.2.1.2'));
  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.2.2.1'));
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);
  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.2.2.2'));
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '0.1V');
  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.2.2.3'));
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);
  const ticksRem = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.2.2.4'));
  if (ticksRem !== null && ticksRem >= 0) upsBatteryMinutes = Math.round(ticksRem / 6000);
  const outStatus = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.3808.1.1.1.4.1.1'));
  if (outStatus !== null) upsOutputSource = mapApcOutputStatus(outStatus);
  if (ticksOnBatt !== null && ticksOnBatt > 0 && upsOutputSource !== 'Mati') {
    upsOutputSource = 'Baterai';
  }
  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function mergeUpsTelemetry(base: UpsTelemetry, next: UpsTelemetry): UpsTelemetry {
  return {
    upsBatteryCharge: base.upsBatteryCharge ?? next.upsBatteryCharge,
    upsBatteryMinutes: base.upsBatteryMinutes ?? next.upsBatteryMinutes,
    upsBatteryVoltage: base.upsBatteryVoltage ?? next.upsBatteryVoltage,
    upsBatteryTemp: base.upsBatteryTemp ?? next.upsBatteryTemp,
    upsOutputSource:
      next.upsOutputSource === 'Baterai'
        ? 'Baterai'
        : base.upsOutputSource ?? next.upsOutputSource,
    upsBatteryLowFlag: base.upsBatteryLowFlag || next.upsBatteryLowFlag,
  };
}

function hasUsableUpsData(t: UpsTelemetry): boolean {
  return (
    t.upsBatteryCharge !== null ||
    t.upsOutputSource !== null ||
    t.upsBatteryVoltage !== null
  );
}

function parseRiello5491Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  // Riello UPS MIB (1.3.6.1.4.1.5491.10.1 or .1.3.6.1.4.1.5491.1)
  const charge = parseSnmpNumber(
    findPrefixValue(map, '1.3.6.1.4.1.5491.10.1.3.1.2') ??
      findPrefixValue(map, '1.3.6.1.4.1.5491.1.3.1.2'),
  );
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);

  const mins = parseSnmpNumber(
    findPrefixValue(map, '1.3.6.1.4.1.5491.10.1.3.1.3') ??
      findPrefixValue(map, '1.3.6.1.4.1.5491.1.3.1.3'),
  );
  if (mins !== null && mins >= 0) upsBatteryMinutes = Math.round(mins);

  const volt = parseSnmpNumber(
    findPrefixValue(map, '1.3.6.1.4.1.5491.10.1.3.1.4') ??
      findPrefixValue(map, '1.3.6.1.4.1.5491.1.3.1.4'),
  );
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '0.1V');

  const temp = parseSnmpNumber(
    findPrefixValue(map, '1.3.6.1.4.1.5491.10.1.3.1.6') ??
      findPrefixValue(map, '1.3.6.1.4.1.5491.1.3.1.6'),
  );
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);

  const low = parseSnmpNumber(
    findPrefixValue(map, '1.3.6.1.4.1.5491.10.1.3.1.1') ??
      findPrefixValue(map, '1.3.6.1.4.1.5491.1.3.1.1'),
  );
  if (low === 3 || low === 4) upsBatteryLowFlag = true;

  const src = parseSnmpNumber(
    findPrefixValue(map, '1.3.6.1.4.1.5491.10.1.5.1.1') ??
      findPrefixValue(map, '1.3.6.1.4.1.5491.1.5.1.1'),
  );
  if (src !== null) upsOutputSource = mapUpsOutputSource(src);

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseLiebert476Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.476.1.42.3.5.1.18'));
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);
  const mins = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.476.1.42.3.5.1.19'));
  if (mins !== null && mins >= 0) upsBatteryMinutes = Math.round(mins);
  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.476.1.42.3.5.1.20'));
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '0.1V');
  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.476.1.42.3.5.1.22'));
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);
  const src = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.476.1.42.3.5.2.1'));
  if (src !== null) upsOutputSource = mapUpsOutputSource(src);
  const battLow = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.476.1.42.3.5.1.2'));
  if (battLow === 2 || battLow === 3) upsBatteryLowFlag = true;

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseHuawei2011Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  const upsBatteryLowFlag = false;

  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2011.6.174.1.6.1'));
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);
  const secRem = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2011.6.174.1.6.2'));
  if (secRem !== null && secRem >= 0) {
    upsBatteryMinutes = secRem > 300 ? Math.round(secRem / 60) : Math.round(secRem);
  }
  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2011.6.174.1.6.3'));
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '0.1V');
  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2011.6.174.1.6.5'));
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);
  const src = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2011.6.174.1.2.102.1.1'));
  if (src !== null) {
    // Huawei: 1=no power, 2=bypass, 3=normal, 4=battery, 5=combined
    if (src === 4) upsOutputSource = 'Baterai';
    else if (src === 3 || src === 5) upsOutputSource = 'Normal (PLN)';
    else if (src === 2) upsOutputSource = 'Bypass';
    else if (src === 1) upsOutputSource = 'Mati';
  }

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

function parseDelta2254Map(map: Map<string, unknown>): UpsTelemetry {
  let upsBatteryCharge: number | null = null;
  let upsBatteryMinutes: number | null = null;
  let upsBatteryVoltage: string | null = null;
  let upsBatteryTemp: number | null = null;
  let upsOutputSource: string | null = null;
  let upsBatteryLowFlag = false;

  const status = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2254.2.4.7.1'));
  if (status === 2 || status === 3) upsBatteryLowFlag = true;
  const volt = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2254.2.4.7.3'));
  if (volt !== null && volt >= 0) upsBatteryVoltage = formatVoltage(volt, '0.1V');
  const charge = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2254.2.4.7.6'));
  if (charge !== null && charge >= 0 && charge <= 100) upsBatteryCharge = Math.round(charge);
  const mins = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2254.2.4.7.7'));
  if (mins !== null && mins >= 0) upsBatteryMinutes = Math.round(mins);
  const temp = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2254.2.4.7.8'));
  if (temp !== null && temp > -30 && temp < 150) upsBatteryTemp = Math.round(temp);
  const src = parseSnmpNumber(findPrefixValue(map, '1.3.6.1.4.1.2254.2.4.5.1'));
  if (src !== null) upsOutputSource = mapUpsOutputSource(src);

  return {
    upsBatteryCharge,
    upsBatteryMinutes,
    upsBatteryVoltage,
    upsBatteryTemp,
    upsOutputSource,
    upsBatteryLowFlag,
  };
}

async function queryUpsTelemetry(
  session: snmp.Session,
  sysObjectId: string | null,
): Promise<UpsTelemetry> {
  let telemetry: UpsTelemetry = {
    upsBatteryCharge: null,
    upsBatteryMinutes: null,
    upsBatteryVoltage: null,
    upsBatteryTemp: null,
    upsOutputSource: null,
    upsBatteryLowFlag: false,
  };

  // 1. Standard RFC 1628 UPS-MIB (Battery + Input Voltage + Output Source)
  const rfcMap = await walkSubtree(session, '1.3.6.1.2.1.33.1', 80, 4500);
  if (rfcMap.size > 0) {
    telemetry = mergeUpsTelemetry(telemetry, parseRfc1628Map(rfcMap));
  }

  if (telemetry.upsBatteryCharge !== null && telemetry.upsOutputSource !== null) {
    return telemetry;
  }

  // 2. Vendor Enterprise MIBs (prioritize vendor matching sysObjectID if available)
  const vendorProbes: Array<{
    enterpriseId: string;
    run: () => Promise<UpsTelemetry>;
  }> = [
    {
      enterpriseId: '935',
      run: async () =>
        parseXppc935Map(await walkSubtree(session, '1.3.6.1.4.1.935.1.1.1', 60, 4000)),
    },
    {
      enterpriseId: '318',
      run: async () =>
        parseApc318Map(await walkSubtree(session, '1.3.6.1.4.1.318.1.1.1', 60, 4000)),
    },
    {
      enterpriseId: '4555',
      run: async () =>
        parseSocomec4555Map(
          await walkSubtree(session, '1.3.6.1.4.1.4555.1.1.1.1', 50, 4000),
        ),
    },
    {
      enterpriseId: '534',
      run: async () =>
        parseEaton534Map(await walkSubtree(session, '1.3.6.1.4.1.534.1', 50, 4000)),
    },
    {
      enterpriseId: '3808',
      run: async () =>
        parseCyberPower3808Map(
          await walkSubtree(session, '1.3.6.1.4.1.3808.1.1.1', 55, 4000),
        ),
    },
    {
      enterpriseId: '5491',
      run: async () =>
        parseRiello5491Map(await walkSubtree(session, '1.3.6.1.4.1.5491', 55, 4000)),
    },
    {
      enterpriseId: '476',
      run: async () =>
        parseLiebert476Map(
          await walkSubtree(session, '1.3.6.1.4.1.476.1.42.3.5', 50, 4000),
        ),
    },
    {
      enterpriseId: '2011',
      run: async () =>
        parseHuawei2011Map(
          await walkSubtree(session, '1.3.6.1.4.1.2011.6.174', 50, 4000),
        ),
    },
    {
      enterpriseId: '2254',
      run: async () =>
        parseDelta2254Map(await walkSubtree(session, '1.3.6.1.4.1.2254.2.4', 50, 4000)),
    },
  ];

  const matchEnt = sysObjectId ? /1\.3\.6\.1\.4\.1\.(\d+)/.exec(sysObjectId) : null;
  const preferredId = matchEnt?.[1] ?? null;

  if (preferredId) {
    const exact = vendorProbes.filter((p) => p.enterpriseId === preferredId);
    if (exact.length > 0) {
      // Check matching enterprise vendor first; avoid slow multi-vendor scans on matched hardware
      const parsed = await exact[0].run();
      if (hasUsableUpsData(parsed)) {
        telemetry = mergeUpsTelemetry(telemetry, parsed);
      }
      return telemetry;
    }
    if (preferredId === '8072') {
      // Linux Net-SNMP host: only probe common UPS agents if RFC 1628 wasn't present
      for (const id of ['935', '318']) {
        const p = vendorProbes.find((v) => v.enterpriseId === id);
        if (p) {
          const parsed = await p.run();
          if (hasUsableUpsData(parsed)) {
            telemetry = mergeUpsTelemetry(telemetry, parsed);
            break;
          }
        }
      }
      return telemetry;
    }
  }

  for (const probe of vendorProbes) {
    const parsed = await probe.run();
    if (hasUsableUpsData(parsed)) {
      telemetry = mergeUpsTelemetry(telemetry, parsed);
      if (telemetry.upsBatteryCharge !== null && telemetry.upsOutputSource !== null) {
        break;
      }
    }
  }

  return telemetry;
}

async function querySnmpWithVersion(
  ip: string,
  community: string,
  snmpVersionCode: number,
  port: number,
  isUps: boolean,
): Promise<{
  ok: boolean;
  timedOut: boolean;
  latencyMs: number | null;
  sysName: string | null;
  sysDescr: string | null;
  sysUptime: string | null;
  sysObjectId: string | null;
  upsBatteryCharge: number | null;
  upsBatteryMinutes: number | null;
  upsBatteryVoltage: string | null;
  upsBatteryTemp: number | null;
  upsOutputSource: string | null;
  upsBatteryLowFlag: boolean;
  error: string | null;
}> {
  const started = Date.now();
  const session = snmp.createSession(ip, community || 'public', {
    port: port || 161,
    retries: 1,
    timeout: 3500,
    version: snmpVersionCode,
  });

  try {
    const mib2 = await getOidsResilient(session, [
      OID_SYS_NAME,
      OID_SYS_UPTIME,
      OID_SYS_DESCR,
      OID_SYS_OBJECT_ID,
    ]);

    if (mib2.values.size === 0) {
      const errMsg = mib2.error ?? 'SNMP timeout';
      return {
        ok: false,
        timedOut: /timed? out/i.test(errMsg),
        latencyMs: null,
        sysName: null,
        sysDescr: null,
        sysUptime: null,
        sysObjectId: null,
        upsBatteryCharge: null,
        upsBatteryMinutes: null,
        upsBatteryVoltage: null,
        upsBatteryTemp: null,
        upsOutputSource: null,
        upsBatteryLowFlag: false,
        error: errMsg,
      };
    }

    const latencyMs = Math.max(1, Date.now() - started);
    const sysName = parseSnmpString(mib2.values.get(OID_SYS_NAME));
    const rawDescr = parseSnmpString(mib2.values.get(OID_SYS_DESCR));
    const sysObjectId = parseSnmpString(mib2.values.get(OID_SYS_OBJECT_ID));
    const sysDescr = rawDescr
      ? rawDescr.slice(0, 180)
      : sysObjectId
        ? `OID: ${sysObjectId}`
        : null;
    const rawUptime = mib2.values.get(OID_SYS_UPTIME);
    const sysUptime = typeof rawUptime === 'number' ? formatTimeticks(rawUptime) : null;

    let ups: UpsTelemetry = {
      upsBatteryCharge: null,
      upsBatteryMinutes: null,
      upsBatteryVoltage: null,
      upsBatteryTemp: null,
      upsOutputSource: null,
      upsBatteryLowFlag: false,
    };

    if (isUps) {
      ups = await queryUpsTelemetry(session, sysObjectId);
    }

    return {
      ok: true,
      timedOut: false,
      latencyMs,
      sysName,
      sysDescr,
      sysUptime,
      sysObjectId,
      upsBatteryCharge: ups.upsBatteryCharge,
      upsBatteryMinutes: ups.upsBatteryMinutes,
      upsBatteryVoltage: ups.upsBatteryVoltage,
      upsBatteryTemp: ups.upsBatteryTemp,
      upsOutputSource: ups.upsOutputSource,
      upsBatteryLowFlag: ups.upsBatteryLowFlag,
      error: null,
    };
  } finally {
    try {
      session.close();
    } catch {
      // ignore close errors
    }
  }
}

async function querySnmp(
  ip: string,
  community: string,
  version: string,
  port: number,
  isUps: boolean,
) {
  const primaryVersion = version === '1' ? snmp.Version1 : snmp.Version2c;
  const primary = await querySnmpWithVersion(ip, community, primaryVersion, port, isUps);
  if (primary.ok) {
    return primary;
  }

  // Many UPS SNMP cards (e.g. NetAgent/Megatec/older APC) only answer SNMPv1 even when v2c is selected.
  if (primary.timedOut && version !== '1') {
    const fallbackV1 = await querySnmpWithVersion(
      ip,
      community,
      snmp.Version1,
      port,
      isUps,
    );
    if (fallbackV1.ok) {
      return fallbackV1;
    }
  }

  return primary;
}

function checkTcpPort(ip: string, port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, ip);
  });
}

async function scanOpenPorts(ip: string): Promise<string[]> {
  const targets = [
    { port: 80, label: '80 (HTTP Web)' },
    { port: 443, label: '443 (HTTPS)' },
    { port: 22, label: '22 (SSH)' },
    { port: 23, label: '23 (Telnet)' },
    { port: 3493, label: '3493 (NUT UPS)' },
    { port: 3551, label: '3551 (apcupsd)' },
    { port: 502, label: '502 (Modbus)' },
  ];
  const results = await Promise.all(
    targets.map(async (t) => ((await checkTcpPort(ip, t.port, 1100)) ? t.label : null)),
  );
  return results.filter((x): x is string => x !== null);
}

async function queryNutUps(ip: string): Promise<UpsTelemetry | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let stage: 'list_ups' | 'list_var' = 'list_ups';
    let buffer = '';
    let upsName = '';

    const finish = (res: UpsTelemetry | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => finish(null), 2000);
    socket.setTimeout(1500);

    socket.once('connect', () => {
      socket.write('LIST UPS\n');
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (stage === 'list_ups' && buffer.includes('END LIST UPS')) {
        const m = /^UPS\s+([A-Za-z0-9_.-]+)/m.exec(buffer);
        if (!m) {
          finish(null);
          return;
        }
        upsName = m[1];
        stage = 'list_var';
        buffer = '';
        socket.write(`LIST VAR ${upsName}\n`);
        return;
      }

      if (stage === 'list_var' && buffer.includes('END LIST VAR')) {
        const vars = new Map<string, string>();
        const lineRegex = /^VAR\s+\S+\s+([A-Za-z0-9_.-]+)\s+"([^"]*)"/gm;
        let match: RegExpExecArray | null;
        while ((match = lineRegex.exec(buffer)) !== null) {
          vars.set(match[1], match[2]);
        }

        const chargeNum = parseSnmpNumber(vars.get('battery.charge'));
        const runtimeSec = parseSnmpNumber(vars.get('battery.runtime'));
        const voltNum = parseSnmpNumber(vars.get('battery.voltage'));
        const tempNum = parseSnmpNumber(vars.get('ups.temperature'));
        const statusStr = (vars.get('ups.status') ?? '').toUpperCase();

        let upsOutputSource: string | null = null;
        let upsBatteryLowFlag = false;
        if (statusStr.includes('OB')) upsOutputSource = 'Baterai';
        else if (statusStr.includes('OL')) upsOutputSource = 'Normal (PLN)';
        else if (statusStr.includes('BYPASS')) upsOutputSource = 'Bypass';
        if (statusStr.includes('LB')) upsBatteryLowFlag = true;

        const out: UpsTelemetry = {
          upsBatteryCharge:
            chargeNum !== null && chargeNum >= 0 && chargeNum <= 100
              ? Math.round(chargeNum)
              : null,
          upsBatteryMinutes:
            runtimeSec !== null && runtimeSec >= 0 ? Math.round(runtimeSec / 60) : null,
          upsBatteryVoltage: voltNum !== null ? `${voltNum.toFixed(1)} V` : null,
          upsBatteryTemp: tempNum !== null ? Math.round(tempNum) : null,
          upsOutputSource,
          upsBatteryLowFlag,
        };
        finish(hasUsableUpsData(out) ? out : null);
      }
    });

    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
    socket.connect(3493, ip);
  });
}

export async function walkDeviceSnmp(
  device: typeof devices.$inferSelect,
): Promise<{
  sysObjectId: string | null;
  usedVersion: string;
  entries: SnmpWalkEntry[];
  error: string | null;
}> {
  const tryWalk = async (verCode: number, verLabel: string, community: string) => {
    const session = snmp.createSession(device.ipAddress, community, {
      port: device.snmpPort || 161,
      retries: 1,
      timeout: 4000,
      version: verCode,
    });
    try {
      const mib2Basic = await getOidsResilient(session, [
        OID_SYS_DESCR,
        OID_SYS_OBJECT_ID,
        OID_SYS_UPTIME,
        OID_SYS_NAME,
      ]);
      const mib2Walk = await walkSubtree(session, '1.3.6.1.2.1.1', 15, 5000);
      const mib2 = new Map<string, unknown>([...mib2Basic.values, ...mib2Walk]);

      if (mib2.size === 0) {
        return null;
      }
      const sysObjectId = parseSnmpString(mib2.get(OID_SYS_OBJECT_ID));
      const rfcUps = await walkSubtree(session, '1.3.6.1.2.1.33.1', 60, 5000);
      const entMatch = sysObjectId ? /1\.3\.6\.1\.4\.1\.(\d+)/.exec(sysObjectId) : null;
      const enterpriseBase = entMatch
        ? `1.3.6.1.4.1.${entMatch[1]}`
        : '1.3.6.1.4.1';
      const entMap = await walkSubtree(session, enterpriseBase, 65, 5500);
      const extendMap =
        entMatch?.[1] === '8072'
          ? await walkSubtree(session, '1.3.6.1.4.1.8072.1.3.2', 40, 5000)
          : new Map<string, unknown>();

      const combined = new Map<string, unknown>([
        ...mib2,
        ...rfcUps,
        ...entMap,
        ...extendMap,
      ]);
      const entries: SnmpWalkEntry[] = [];
      for (const [oid, val] of combined.entries()) {
        const formatted = parseSnmpString(val) ?? String(val ?? '');
        entries.push({ oid, value: formatted.slice(0, 140) });
      }
      return { sysObjectId, usedVersion: verLabel, entries, error: null };
    } finally {
      try {
        session.close();
      } catch {
        // ignore
      }
    }
  };

  const configuredCommunity = device.snmpCommunity || 'public';
  const primaryVer = device.snmpVersion === '1' ? snmp.Version1 : snmp.Version2c;
  const primaryLabel = device.snmpVersion === '1' ? '1' : '2c';

  const res = await tryWalk(primaryVer, primaryLabel, configuredCommunity);
  if (res) return res;

  if (device.snmpVersion !== '1') {
    const v1Res = await tryWalk(snmp.Version1, '1', configuredCommunity);
    if (v1Res) return v1Res;
  }

  // Test 'public' community if configured community differed, to pinpoint community mismatch immediately
  if (configuredCommunity.toLowerCase() !== 'public') {
    const pubV2 = await tryWalk(snmp.Version2c, '2c', 'public');
    if (pubV2) {
      return {
        ...pubV2,
        error: `Community '${configuredCommunity}' tidak dijawab, tetapi community 'public' BERHASIL! Edit perangkat ini dan ganti SNMP Community menjadi 'public'.`,
      };
    }
    const pubV1 = await tryWalk(snmp.Version1, '1', 'public');
    if (pubV1) {
      return {
        ...pubV1,
        error: `Community '${configuredCommunity}' tidak dijawab, tetapi SNMP v1 community 'public' BERHASIL! Edit perangkat ini dan ubah ke v1 + 'public'.`,
      };
    }
  }

  const openPorts = await scanOpenPorts(device.ipAddress);
  const portHint =
    openPorts.length > 0
      ? `Port TCP terbuka: ${openPorts.join(', ')}.`
      : 'Tidak ada port manajemen TCP umum yang terbuka (hanya Ping ICMP).';

  return {
    sysObjectId: null,
    usedVersion: primaryLabel,
    entries: [],
    error: `Perangkat tidak merespons SNMP (v2c/v1 community '${configuredCommunity}') dari laptop ini. Kemungkinan SNMP belum diaktifkan di perangkat, diblokir firewall/ACL di perangkat untuk IP Anda, atau SNMP memakai v3. ${portHint}`,
  };
}

function probeDeviceSimulation(device: typeof devices.$inferSelect): ProbeResult {
  const seed = device.id * 17 + Math.floor(Date.now() / 60000);
  const jitter = seed % 9;

  if (device.simState === 'down') {
    return {
      status: 'down',
      latencyMs: null,
      sysName: device.sysName ?? device.name,
      sysDescr: device.sysDescr ?? 'SNMP Simulasi Lab',
      sysUptime: '0h 0j 0m',
      upsBatteryCharge: device.category === 'ups' ? 0 : null,
      upsBatteryMinutes: device.category === 'ups' ? 0 : null,
      upsBatteryVoltage: device.category === 'ups' ? '0.0 V' : null,
      upsBatteryTemp: device.category === 'ups' ? 29 : null,
      upsOutputSource: device.category === 'ups' ? 'Mati' : null,
      error: 'Request timed out (Simulasi Gangguan)',
      probeResults: [],
    };
  }

  if (device.category === 'ups') {
    const isLow = device.simState === 'low_battery';
    const charge = isLow ? 16 + (jitter % 5) : 92 + (jitter % 7);
    const mins = isLow ? 8 + (jitter % 4) : 54 + jitter;
    const voltage = isLow ? '46.8 V' : '54.2 V';
    const temp = isLow ? 36 : 27 + (jitter % 3);
    const source = isLow ? 'Baterai' : 'Normal (PLN)';
    const status =
      charge <= device.upsBatteryThreshold || isLow ? 'warning' : 'up';

    return {
      status,
      latencyMs: 3 + jitter,
      sysName: `${device.name.toUpperCase().replace(/\s+/g, '-')}`,
      sysDescr: 'Smart-UPS SNMPv2c Power Agent (Simulasi Lab)',
      sysUptime: `${12 + (device.id % 40)}h ${4 + (jitter % 15)}j ${seed % 55}m`,
      upsBatteryCharge: charge,
      upsBatteryMinutes: mins,
      upsBatteryVoltage: voltage,
      upsBatteryTemp: temp,
      upsOutputSource: source,
      error:
        status === 'warning'
          ? `Baterai UPS rendah (${charge}% ≤ batas ${device.upsBatteryThreshold}%)`
          : null,
      probeResults: [],
    };
  }

  const switchVendorMap: Record<string, string> = {
    access: 'Manageable L2 Gigabit Access Switch (SNMPv2c)',
    distri: 'Distribution Switch Rack Gedung (SNMPv2c)',
    core: 'Core L3 Fiber Switch Ruang Server (SNMPv2c)',
  };

  const vendorMap: Record<string, string> = {
    router: 'MikroTik / Cisco IOS Core Router (SNMPv2c)',
    switch:
      switchVendorMap[device.switchType ?? ''] ??
      'Manageable L2/L3 Gigabit Switch (SNMPv2c)',
    distri: switchVendorMap.distri,
    ap: 'Enterprise Dual-Band Access Point (SNMPv2c)',
  };

  const labelPrefix =
    device.category === 'switch' && device.switchType
      ? `SW-${device.switchType.toUpperCase()}`
      : device.category.toUpperCase();

  return {
    status: 'up',
    latencyMs: 2 + jitter,
    sysName: `${labelPrefix}-${device.ipAddress.replace(/\./g, '-')}`,
    sysDescr: vendorMap[device.category] ?? 'Network Device (SNMPv2c)',
    sysUptime: `${18 + (device.id % 60)}h ${(device.id * 3) % 24}j ${seed % 59}m`,
    upsBatteryCharge: null,
    upsBatteryMinutes: null,
    upsBatteryVoltage: null,
    upsBatteryTemp: null,
    upsOutputSource: null,
    error: null,
    probeResults: [],
  };
}

async function saveProbeResults(
  deviceId: number,
  results: ProbeStepResult[],
): Promise<void> {
  try {
    await db.delete(probeResults).where(eq(probeResults.deviceId, deviceId));
    if (results.length > 0) {
      await db.insert(probeResults).values(
        results.map((result) => ({
          deviceId,
          probeType: result.probeType,
          status: result.status,
          latencyMs: result.latencyMs,
          target: result.target,
          errorDetail: result.errorDetail,
          checkedAt: new Date(),
        })),
      );
    }
  } catch (error) {
    const cause =
      typeof error === 'object' && error !== null && 'cause' in error
        ? error.cause
        : null;
    const code =
      typeof cause === 'object' && cause !== null && 'code' in cause
        ? cause.code
        : null;
    if (code === '23503') {
      return;
    }
    throw error;
  }
}

export async function probeSingleDevice(
  device: typeof devices.$inferSelect,
): Promise<ProbeResult> {
  if (device.probeMode === 'simulation') {
    return probeDeviceSimulation(device);
  }

  const isUps = device.category === 'ups';
  const profile =
    device.probeMode === 'ip-only'
      ? 'ip-only'
      : device.monitorProfile || 'snmp';
  const runSnmp = profile === 'snmp';
  const runInternet = profile === 'internet';

  const [icmpResult, tcpResult, snmpResult, dnsResult, httpResult] =
    await Promise.all([
      probeIcmp(device.ipAddress),
      probeTcp(device.ipAddress),
      runSnmp
        ? querySnmp(
            device.ipAddress,
            device.snmpCommunity,
            device.snmpVersion,
            device.snmpPort,
            isUps,
          )
        : Promise.resolve(null),
      runInternet ? probeDns(device.dnsTarget) : Promise.resolve(null),
      runInternet ? probeHttp(device.internetUrl) : Promise.resolve(null),
    ]);

  const ipReachable =
    icmpResult.status === 'ok' || tcpResult.status === 'ok';
  const snmpStep: ProbeStepResult = snmpResult
    ? {
        probeType: 'snmp',
        status: snmpResult.ok ? 'ok' : 'failed',
        latencyMs: snmpResult.latencyMs,
        target: `${device.ipAddress}:${device.snmpPort}`,
        errorDetail: snmpResult.ok ? null : snmpResult.error,
      }
    : {
        probeType: 'snmp',
        status: 'skipped',
        latencyMs: null,
        target: `${device.ipAddress}:${device.snmpPort}`,
        errorDetail: 'SNMP dinonaktifkan oleh profil monitoring',
      };
  const probeResultsForRun = [
    icmpResult,
    tcpResult,
    snmpStep,
    ...(dnsResult ? [dnsResult] : []),
    ...(httpResult ? [httpResult] : []),
  ];
  await saveProbeResults(device.id, probeResultsForRun);

  const routerControlPlaneFailed =
    device.category === 'router' &&
    profile === 'snmp' &&
    icmpResult.status === 'failed' &&
    snmpStep.status === 'failed';

  if (routerControlPlaneFailed) {
    return {
      status: 'down',
      latencyMs: null,
      sysName: device.sysName,
      sysDescr: device.sysDescr,
      sysUptime: device.sysUptime,
      upsBatteryCharge: device.upsBatteryCharge,
      upsBatteryMinutes: device.upsBatteryMinutes,
      upsBatteryVoltage: device.upsBatteryVoltage,
      upsBatteryTemp: device.upsBatteryTemp,
      upsOutputSource: device.upsOutputSource,
      error:
        'Router mati / tidak terjangkau: ICMP dan SNMP gagal. Port TCP terbuka tidak cukup untuk menyatakan router aktif.',
      probeResults: probeResultsForRun,
    };
  }

  if (snmpResult?.ok) {
    const snmpRes = snmpResult;
    let upsCharge = snmpRes.upsBatteryCharge;
    let upsMins = snmpRes.upsBatteryMinutes;
    let upsVolt = snmpRes.upsBatteryVoltage;
    let upsTemp = snmpRes.upsBatteryTemp;
    let upsSrc = snmpRes.upsOutputSource;
    let upsLow = snmpRes.upsBatteryLowFlag;

    if (isUps && upsCharge === null && upsSrc === null) {
      const nut = await queryNutUps(device.ipAddress);
      if (nut) {
        upsCharge = nut.upsBatteryCharge;
        upsMins = nut.upsBatteryMinutes;
        upsVolt = nut.upsBatteryVoltage;
        upsTemp = nut.upsBatteryTemp;
        upsSrc = nut.upsOutputSource;
        upsLow = nut.upsBatteryLowFlag;
      }
    }

    let status: 'up' | 'warning' | 'degraded' | 'down' = 'up';
    let errMsg: string | null = null;
    if (
      isUps &&
      (upsLow ||
        (upsCharge !== null && upsCharge <= device.upsBatteryThreshold) ||
        upsSrc === 'Baterai')
    ) {
      status = 'warning';
      errMsg =
        upsSrc === 'Baterai'
          ? `UPS sedang mode Backup Baterai (${upsCharge ?? '-'}%)`
          : `Peringatan baterai UPS lemah (${upsCharge ?? '-'}%)`;
    } else if (isUps && upsCharge === null && upsSrc === null) {
      errMsg =
        'SNMP MIB-2 aktif, namun OID baterai UPS belum terbaca. Klik tombol SNMP lalu "Scan OID Perangkat" untuk melihat OID bawaan UPS ini.';
    }

    return {
      status,
      latencyMs: snmpRes.latencyMs,
      sysName: snmpRes.sysName,
      sysDescr: snmpRes.sysDescr,
      sysUptime: snmpRes.sysUptime,
      upsBatteryCharge: upsCharge,
      upsBatteryMinutes: upsMins,
      upsBatteryVoltage: upsVolt,
      upsBatteryTemp: upsTemp,
      upsOutputSource: upsSrc,
      error: errMsg,
      probeResults: probeResultsForRun,
    };
  }

  if (ipReachable) {
    const fallbackLatency =
      icmpResult.status === 'ok'
        ? icmpResult.latencyMs
        : tcpResult.latencyMs;

    if (runInternet && (dnsResult?.status !== 'ok' || httpResult?.status !== 'ok')) {
      return {
        status: 'degraded',
        latencyMs: fallbackLatency,
        sysName: device.sysName,
        sysDescr: device.sysDescr,
        sysUptime: device.sysUptime,
        upsBatteryCharge: device.upsBatteryCharge,
        upsBatteryMinutes: device.upsBatteryMinutes,
        upsBatteryVoltage: device.upsBatteryVoltage,
        upsBatteryTemp: device.upsBatteryTemp,
        upsOutputSource: device.upsOutputSource,
        error: 'Gateway terjangkau, tetapi Internet/DNS tidak tersedia',
        probeResults: probeResultsForRun,
      };
    }

    if (isUps) {
      const nut = await queryNutUps(device.ipAddress);
      if (nut) {
        const isWarn =
          nut.upsBatteryLowFlag ||
          (nut.upsBatteryCharge !== null &&
            nut.upsBatteryCharge <= device.upsBatteryThreshold) ||
          nut.upsOutputSource === 'Baterai';
        return {
          status: isWarn ? 'warning' : 'up',
          latencyMs: fallbackLatency,
          sysName: device.sysName ?? 'NUT-UPS',
          sysDescr: device.sysDescr ?? 'Network UPS Tools (Port 3493)',
          sysUptime: device.sysUptime,
          upsBatteryCharge: nut.upsBatteryCharge,
          upsBatteryMinutes: nut.upsBatteryMinutes,
          upsBatteryVoltage: nut.upsBatteryVoltage,
          upsBatteryTemp: nut.upsBatteryTemp,
          upsOutputSource: nut.upsOutputSource,
          error: isWarn
            ? `UPS mode ${nut.upsOutputSource ?? 'Baterai'} (${nut.upsBatteryCharge ?? '-'}%)`
            : null,
          probeResults: probeResultsForRun,
        };
      }
    }
    return {
      status: 'up',
      latencyMs: fallbackLatency,
      sysName: device.sysName,
      sysDescr: device.sysDescr,
      sysUptime: device.sysUptime,
      upsBatteryCharge: device.upsBatteryCharge,
      upsBatteryMinutes: device.upsBatteryMinutes,
      upsBatteryVoltage: device.upsBatteryVoltage,
      upsBatteryTemp: device.upsBatteryTemp,
      upsOutputSource: device.upsOutputSource,
      error:
        profile === 'ip-only'
          ? 'IP terjangkau — SNMP dinonaktifkan'
          : profile === 'internet'
            ? 'Gateway dan Internet terjangkau'
            : `IP terjangkau — SNMP tidak tersedia: ${snmpResult?.error ?? 'timeout'}`,
      probeResults: probeResultsForRun,
    };
  }

  const isPrivateIp =
    /^10\./.test(device.ipAddress) ||
    /^192\.168\./.test(device.ipAddress) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(device.ipAddress);
  const isCloudPreview = Boolean(
    process.env['K_SERVICE'] || (process.env['APP_URL'] ?? '').includes('run.app'),
  );

  return {
    status: 'down',
    latencyMs: null,
    sysName: device.sysName,
    sysDescr: device.sysDescr,
    sysUptime: device.sysUptime,
    upsBatteryCharge: device.upsBatteryCharge,
    upsBatteryMinutes: device.upsBatteryMinutes,
    upsBatteryVoltage: device.upsBatteryVoltage,
    upsBatteryTemp: device.upsBatteryTemp,
    upsOutputSource: device.upsOutputSource,
    error:
      isPrivateIp && isCloudPreview
        ? 'IP lokal kantor tidak dapat dijangkau dari server preview cloud. Jalankan aplikasi di server/laptop jaringan kantor atau gunakan Mode Simulasi Lab.'
        : 'Tidak dapat dijangkau via Ping/TCP',
    probeResults: probeResultsForRun,
  };
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;

  async function next() {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current]);
    }
  }

  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () =>
    next(),
  );
  await Promise.all(runners);
  return results;
}

export async function getOrCreateTelegramSettings() {
  const rows = await db.select().from(telegramSettings).limit(1);
  if (rows.length > 0) return rows[0];
  const created = await db
    .insert(telegramSettings)
    .values({
      chatId: '',
      enabled: true,
      alertOnDown: true,
      alertOnRecovery: true,
      alertOnUpsLow: true,
      upsThresholdDefault: 25,
      pollIntervalSec: 60,
    })
    .returning();
  return created[0];
}

export async function sendTelegramNotification(
  message: string,
  severity: 'critical' | 'warning' | 'info',
): Promise<{ delivered: boolean; errorDetail?: string }> {
  const settings = await getOrCreateTelegramSettings();
  const botToken = process.env['TELEGRAM_BOT_TOKEN']?.trim();
  const chatId = settings.chatId.trim();

  if (!settings.enabled) {
    await db.insert(alertLogs).values({
      channel: 'telegram',
      severity,
      message,
      delivered: false,
      errorDetail: 'Notifikasi Telegram sedang dinonaktifkan di Pengaturan.',
    });
    return { delivered: false, errorDetail: 'Notifikasi Telegram nonaktif.' };
  }

  if (!botToken || !chatId) {
    const reason = !botToken
      ? 'TELEGRAM_BOT_TOKEN belum diatur pada environment server.'
      : 'Chat ID Telegram belum diisi di halaman Pengaturan.';
    await db.insert(alertLogs).values({
      channel: 'telegram',
      severity,
      message,
      delivered: false,
      errorDetail: reason,
    });
    return { delivered: false, errorDetail: reason };
  }

  try {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
      }),
    });

    if (!resp.ok) {
      const errBody = await resp.text();
      const detail = `Telegram API HTTP ${resp.status}: ${errBody.slice(0, 180)}`;
      await db.insert(alertLogs).values({
        channel: 'telegram',
        severity,
        message,
        delivered: false,
        errorDetail: detail,
      });
      return { delivered: false, errorDetail: detail };
    }

    await db.insert(alertLogs).values({
      channel: 'telegram',
      severity,
      message,
      delivered: true,
      errorDetail: null,
    });
    return { delivered: true };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Gagal menghubungi Telegram API';
    await db.insert(alertLogs).values({
      channel: 'telegram',
      severity,
      message,
      delivered: false,
      errorDetail: detail,
    });
    return { delivered: false, errorDetail: detail };
  }
}

export async function runFullPollCycle(): Promise<{
  checked: number;
  durationMs: number;
  transitions: number;
}> {
  if (runtimeState.isPolling) {
    return { checked: 0, durationMs: 0, transitions: 0 };
  }

  runtimeState.isPolling = true;
  const startedAt = new Date();
  runtimeState.lastPollStartedAt = startedAt.toISOString();

  try {
    const allDevices = await db.select().from(devices);
    const settings = await getOrCreateTelegramSettings();

    const downAlerts: string[] = [];
    const degradedAlerts: string[] = [];
    const upsAlerts: string[] = [];
    const recoveryAlerts: string[] = [];
    let transitions = 0;

    await runWithConcurrency(allDevices, 25, async (device) => {
      const result = await probeSingleDevice(device);
      const prevStatus = device.lastStatus;
      const isTransition = prevStatus !== 'unknown' && prevStatus !== result.status;

      await db
        .update(devices)
        .set({
          lastStatus: result.status,
          lastLatencyMs: result.latencyMs,
          sysName: result.sysName,
          sysDescr: result.sysDescr,
          sysUptime: result.sysUptime,
          upsBatteryCharge: result.upsBatteryCharge,
          upsBatteryMinutes: result.upsBatteryMinutes,
          upsBatteryVoltage: result.upsBatteryVoltage,
          upsBatteryTemp: result.upsBatteryTemp,
          upsOutputSource: result.upsOutputSource,
          lastError: result.error,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(devices.id, device.id));

      if (isTransition || prevStatus === 'unknown') {
        await db.insert(deviceLogs).values({
          deviceId: device.id,
          status: result.status,
          latencyMs: result.latencyMs,
          upsBatteryCharge: result.upsBatteryCharge,
          message:
            result.error ??
            (result.status === 'up'
              ? `Probe berhasil (${result.latencyMs ?? '-'} ms)`
              : `Status berubah menjadi ${result.status}`),
          isTransition,
        });
      }

      if (isTransition) {
        transitions++;
        if (result.status === 'degraded' && settings.alertOnDown) {
          degradedAlerts.push(
            `- ${device.name} (${device.ipAddress}) · Gateway terjangkau, Internet/DNS tidak tersedia`,
          );
        } else if (result.status === 'down' && settings.alertOnDown) {
          const catTag =
            device.category === 'switch' && device.switchType
              ? `SWITCH · ${device.switchType.toUpperCase()}`
              : device.category.toUpperCase();
          downAlerts.push(
            `- ${device.name} (${device.ipAddress}) [${catTag}]${device.location ? ` · ${device.location}` : ''}`,
          );
        } else if (result.status === 'warning' && settings.alertOnUpsLow) {
          upsAlerts.push(
            `- ${device.name} (${device.ipAddress}): Baterai ${result.upsBatteryCharge ?? '-'}% · ${result.upsOutputSource ?? 'Baterai'}`,
          );
        } else if (
          result.status === 'up' &&
          (prevStatus === 'down' ||
            prevStatus === 'warning' ||
            prevStatus === 'degraded') &&
          settings.alertOnRecovery
        ) {
          recoveryAlerts.push(
            `- ${device.name} (${device.ipAddress}) pulih (${result.latencyMs ?? '-'} ms)`,
          );
        }
      }
    });

    const timestampLabel = new Date().toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour12: false,
    });

    if (downAlerts.length > 0) {
      const previewList = downAlerts.slice(0, 15).join('\n');
      const extra =
        downAlerts.length > 15
          ? `\n...dan ${downAlerts.length - 15} perangkat lainnya.`
          : '';
      await sendTelegramNotification(
        `[ALERT GANGGUAN JARINGAN]\nWaktu: ${timestampLabel}\nTotal Perangkat Down: ${downAlerts.length}\n\n${previewList}${extra}\n\nSegera tindak lanjuti dan buat tiket di NetGov Monitor.`,
        'critical',
      );
    }

    if (upsAlerts.length > 0) {
      await sendTelegramNotification(
        `[PERINGATAN BATERAI UPS]\nWaktu: ${timestampLabel}\n\n${upsAlerts.slice(0, 15).join('\n')}`,
        'warning',
      );
    }

    if (degradedAlerts.length > 0) {
      await sendTelegramNotification(
        `[PERINGATAN INTERNET]\nWaktu: ${timestampLabel}\nGateway terjangkau, tetapi Internet/DNS terganggu:\n\n${degradedAlerts.slice(0, 15).join('\n')}`,
        'warning',
      );
    }

    if (recoveryAlerts.length > 0) {
      await sendTelegramNotification(
        `[PEMULIHAN JARINGAN]\nWaktu: ${timestampLabel}\nProbe berhasil kembali:\n\n${recoveryAlerts.slice(0, 15).join('\n')}`,
        'info',
      );
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    runtimeState.lastPollFinishedAt = finishedAt.toISOString();
    runtimeState.lastPollDurationMs = durationMs;
    runtimeState.lastCycleCount = allDevices.length;
    runtimeState.nextPollAt = new Date(
      finishedAt.getTime() + runtimeState.pollIntervalSec * 1000,
    ).toISOString();

    return { checked: allDevices.length, durationMs, transitions };
  } finally {
    runtimeState.isPolling = false;
  }
}

export function startMonitorScheduler() {
  if (pollTimer) return;
  const now = Date.now();
  runtimeState.nextPollAt = new Date(now + 60_000).toISOString();

  // Initial cycle shortly after boot so devices have fresh status without blocking startup
  setTimeout(() => {
    runFullPollCycle().catch((err) => {
      console.error('Initial monitor poll failed:', err);
    });
  }, 5000);

  pollTimer = setInterval(() => {
    runFullPollCycle().catch((err) => {
      console.error('Scheduled 60s monitor poll failed:', err);
    });
  }, 60_000);
}
