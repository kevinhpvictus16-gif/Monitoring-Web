import { execFile } from 'node:child_process';
import { lookup as dnsLookup, resolve4 } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { promisify } from 'node:util';
import { and, asc, desc, eq, ilike, inArray } from 'drizzle-orm';
import snmp from 'net-snmp';
import { db } from '../db/index.ts';
import {
  alertLogs,
  deviceLogs,
  devices,
  probeResults,
  telegramSettings,
  updownEvents,
} from '../db/schema.ts';
import { decryptSecret } from '../lib/crypto.ts';
import {
  formatDurationId,
  isReachableStatus,
  isUnreachableStatus,
  type DeviceStatus,
  type SnmpStatus,
} from '../types/monitoring.ts';
import {
  collectSingleUpsTelemetry,
  getSimUpsSnapshot,
  parseVoltageNumber,
  pruneOldUpsTelemetrySamples,
} from './upsTelemetryEngine.ts';

const execFileAsync = promisify(execFile);

const OID_SYS_UPTIME = '1.3.6.1.2.1.1.3.0';
const OID_SYS_NAME = '1.3.6.1.2.1.1.5.0';
const OID_SYS_OBJECT_ID = '1.3.6.1.2.1.1.2.0';

export interface ProbeStepResult {
  probeType: 'icmp' | 'tcp' | 'dns' | 'http' | 'snmp';
  status: 'ok' | 'failed' | 'skipped';
  latencyMs: number | null;
  target: string;
  errorDetail: string | null;
}

export interface EvaluatedDeviceOutcome {
  nextStatus: DeviceStatus;
  latencyMs: number | null;
  identityVerified: boolean;
  consecutiveFailures: number;
  downSince: Date | null;
  snmpStatus: SnmpStatus;
  snmpError: string | null;
  sysUptime: string | null;
  sysUptimeSeconds: number | null;
  sysName: string | null;
  upsOutputSource?: string | null;
  upsBatteryVoltage?: string | null;
  upsBatteryVoltageV?: number | null;
  upsInputVoltageV?: number | null;
  upsOutputVoltageV?: number | null;
  upsBackupMinutes?: number | null;
  upsTelemetryMissing?: string[];
  routerRestarted: boolean;
  prevUptimeLabel: string | null;
  error: string | null;
  probeResults: ProbeStepResult[];
}

export interface MonitorRuntimeState {
  isPolling: boolean;
  pollIntervalSec: number;
  lastPollStartedAt: string | null;
  lastPollFinishedAt: string | null;
  lastPollDurationMs: number | null;
  nextPollAt: string | null;
  lastCycleCount: number;
  monitorDisconnected: boolean;
  monitorDisconnectReason: string | null;
}

const runtimeState: MonitorRuntimeState = {
  isPolling: false,
  pollIntervalSec: 60,
  lastPollStartedAt: null,
  lastPollFinishedAt: null,
  lastPollDurationMs: null,
  nextPollAt: null,
  lastCycleCount: 0,
  monitorDisconnected: false,
  monitorDisconnectReason: null,
};

let pollTimer: NodeJS.Timeout | null = null;

export function getMonitorRuntimeState(): MonitorRuntimeState {
  return { ...runtimeState };
}

export function formatWibTime(date: Date = new Date()): string {
  return (
    date.toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }) + ' WIB'
  );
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
      reason:
        'Alamat IP loopback (127.x), link-local (169.254.x), atau multicast tidak diizinkan.',
    };
  }
  return { valid: true };
}

export function isPrivateOrInternalIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const lower = cleaned.toLowerCase();

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (lower.startsWith('::ffff:')) {
    return isPrivateOrInternalIp(lower.slice('::ffff:'.length));
  }

  if (net.isIPv4(cleaned)) {
    const [a, b] = cleaned.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    if (
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb')
    ) {
      return true; // Link-local fe80::/10
    }
    if (lower.startsWith('ff')) return true; // Multicast
    return false;
  }

  return true;
}

export function validatePublicInternetUrl(
  rawUrl: string,
): { valid: true; url: string } | { valid: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, url: 'https://www.google.com/generate_204' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Format URL uji internet tidak valid.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'URL uji internet wajib memakai protokol http atau https.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'URL uji internet tidak boleh menyertakan kredensial.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { valid: false, reason: 'Host lokal atau internal tidak diizinkan untuk uji internet.' };
  }
  const unwrapped = host.replace(/^\[|\]$/g, '');
  if (net.isIP(unwrapped) && isPrivateOrInternalIp(unwrapped)) {
    return {
      valid: false,
      reason: 'Alamat IP privat, loopback, atau metadata tidak diizinkan untuk uji internet.',
    };
  }
  return { valid: true, url: parsed.toString() };
}

function parseSnmpString(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const text = (Buffer.isBuffer(val) ? val.toString('utf8') : String(val))
    .replace(/\0/g, '')
    .trim();
  return text.length > 0 ? text : null;
}

interface IcmpOutcome {
  step: ProbeStepResult;
  packetLossPct: number;
  received: number;
}

/**
 * ICMP probe: 4 packets, 2 second timeout per packet.
 */
async function probeIcmp(ip: string): Promise<IcmpOutcome> {
  const started = Date.now();
  const isWin = process.platform === 'win32';
  const args = isWin ? ['-n', '4', '-w', '2000', ip] : ['-c', '4', '-W', '2', ip];

  try {
    const { stdout } = await execFileAsync('ping', args, { timeout: 12_000 });

    let received = 0;
    let packetLossPct = 100;

    if (isWin) {
      const rxMatch = /Received\s*=\s*(\d+)/i.exec(stdout);
      const lossMatch = /\((\d+)%\s*loss\)/i.exec(stdout);
      received = rxMatch ? Number(rxMatch[1]) : 0;
      packetLossPct = lossMatch ? Number(lossMatch[1]) : Math.round(((4 - received) / 4) * 100);
    } else {
      const txRxMatch = /(\d+)\s+packets?\s+transmitted,\s+(\d+)\s+(?:packets?\s+)?received/i.exec(
        stdout,
      );
      const lossMatch = /(\d+(?:\.\d+)?)%\s*packet\s*loss/i.exec(stdout);
      if (txRxMatch) {
        const tx = Math.max(1, Number(txRxMatch[1]));
        received = Number(txRxMatch[2]);
        packetLossPct = Math.round(((tx - received) / tx) * 100);
      } else if (lossMatch) {
        packetLossPct = Math.round(Number(lossMatch[1]));
        received = Math.round(4 * (1 - packetLossPct / 100));
      }
    }

    if (received <= 0) {
      return {
        step: {
          probeType: 'icmp',
          status: 'failed',
          latencyMs: null,
          target: `${ip} (4 paket)`,
          errorDetail: 'ICMP timeout atau diblokir (100% packet loss)',
        },
        packetLossPct: 100,
        received: 0,
      };
    }

    let avgMs: number | null = null;
    if (isWin) {
      const avgMatch = /Average\s*=\s*(\d+)\s*ms/i.exec(stdout);
      if (avgMatch) avgMs = Math.max(1, Number(avgMatch[1]));
    } else {
      const rttMatch = /rtt\s+min\/avg\/max\/[^=]*=\s*[\d.]+\/([\d.]+)\//i.exec(stdout);
      if (rttMatch) avgMs = Math.max(1, Math.round(Number(rttMatch[1])));
    }

    if (avgMs === null) {
      const times = [...stdout.matchAll(/time[=<]\s*([\d.]+)\s*ms/gi)].map((m) =>
        Number(m[1]),
      );
      if (times.length > 0) {
        avgMs = Math.max(1, Math.round(times.reduce((a, b) => a + b, 0) / times.length));
      } else {
        avgMs = Math.max(1, Math.round((Date.now() - started) / 4));
      }
    }

    return {
      step: {
        probeType: 'icmp',
        status: 'ok',
        latencyMs: avgMs,
        target: `${ip} (${received}/4 paket)`,
        errorDetail:
          packetLossPct > 0 ? `Packet loss ${packetLossPct}% (${received}/4 diterima)` : null,
      },
      packetLossPct,
      received,
    };
  } catch {
    return {
      step: {
        probeType: 'icmp',
        status: 'failed',
        latencyMs: null,
        target: `${ip} (4 paket)`,
        errorDetail: 'ICMP timeout atau diblokir (100% packet loss)',
      },
      packetLossPct: 100,
      received: 0,
    };
  }
}

interface TcpOutcome {
  step: ProbeStepResult;
  openPort: number | null;
}

/**
 * TCP probe: ports 80 and 443 only (timeout 2s).
 */
async function probeTcp(ip: string): Promise<TcpOutcome> {
  const ports = [80, 443];
  const sockets: net.Socket[] = [];
  let finished = false;

  const cleanupAll = (except?: net.Socket) => {
    for (const s of sockets) {
      if (s !== except && !s.destroyed) {
        s.destroy();
      }
    }
  };

  try {
    const winner = await new Promise<{ port: number; latencyMs: number } | null>((resolve) => {
      let remaining = ports.length;

      for (const port of ports) {
        const socket = new net.Socket();
        sockets.push(socket);
        const portStarted = Date.now();
        let settled = false;

        const failOne = () => {
          if (settled) return;
          settled = true;
          if (!socket.destroyed) socket.destroy();
          remaining -= 1;
          if (remaining === 0 && !finished) {
            finished = true;
            resolve(null);
          }
        };

        socket.setTimeout(2000);
        socket.once('connect', () => {
          if (settled || finished) {
            socket.destroy();
            return;
          }
          settled = true;
          finished = true;
          const latencyMs = Math.max(1, Date.now() - portStarted);
          socket.destroy();
          cleanupAll(socket);
          resolve({ port, latencyMs });
        });
        socket.once('timeout', failOne);
        socket.once('error', failOne);
        socket.connect(port, ip);
      }
    });

    if (winner) {
      return {
        step: {
          probeType: 'tcp',
          status: 'ok',
          latencyMs: winner.latencyMs,
          target: `${ip}:${winner.port}`,
          errorDetail: null,
        },
        openPort: winner.port,
      };
    }

    return {
      step: {
        probeType: 'tcp',
        status: 'failed',
        latencyMs: null,
        target: `${ip}:80/443`,
        errorDetail: 'Port TCP 80 dan 443 tidak merespons',
      },
      openPort: null,
    };
  } finally {
    cleanupAll();
  }
}

/**
 * Safely inspect HTTP/HTTPS <title> or Server banner strictly on the target device IP (no redirects).
 */
async function probeHttpDeviceBanner(ip: string, port: number): Promise<string | null> {
  const validation = validateTargetIpv4(ip);
  if (!validation.valid) return null;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), 1800);
    const requester = port === 443 ? https.request : http.request;

    try {
      const req = requester(
        {
          host: ip,
          port,
          path: '/',
          method: 'GET',
          timeout: 1600,
          rejectUnauthorized: false,
          headers: {
            'User-Agent': 'NetGov-Monitor/1.0',
            Accept: 'text/html,*/*',
          },
        },
        (res) => {
          const serverHeader =
            typeof res.headers.server === 'string' ? res.headers.server.trim() : '';
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (body.length < 16_384) {
              body += chunk;
            } else {
              res.destroy();
            }
          });
          res.on('end', () => {
            clearTimeout(timer);
            const titleMatch = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(body);
            const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
            const combined = [title, serverHeader].filter(Boolean).join(' · ');
            finish(combined || null);
          });
          res.on('error', () => {
            clearTimeout(timer);
            finish(serverHeader || null);
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        clearTimeout(timer);
        finish(null);
      });
      req.on('error', () => {
        clearTimeout(timer);
        finish(null);
      });
      req.end();
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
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

async function assertPublicHttpDestination(urlStr: string): Promise<URL> {
  const check = validatePublicInternetUrl(urlStr);
  if (!check.valid) {
    throw new Error(check.reason);
  }
  const parsed = new URL(check.url);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) {
    if (isPrivateOrInternalIp(hostname)) {
      throw new Error('Target IP internal tidak diizinkan.');
    }
    return parsed;
  }
  const resolved = await dnsLookup(hostname, { all: true });
  if (resolved.length === 0) {
    throw new Error('DNS host URL uji internet tidak ditemukan.');
  }
  for (const entry of resolved) {
    if (isPrivateOrInternalIp(entry.address)) {
      throw new Error('Host uji internet mengarah ke alamat internal yang diblokir.');
    }
  }
  return parsed;
}

async function probeHttp(url: string): Promise<ProbeStepResult> {
  const started = Date.now();
  try {
    let currentUrl = (await assertPublicHttpDestination(url)).toString();
    let response: globalThis.Response | null = null;

    for (let hop = 0; hop <= 3; hop++) {
      response = await fetch(currentUrl, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === 3) {
          throw new Error(`Redirect HTTP ${response.status} melebihi batas`);
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = (await assertPublicHttpDestination(nextUrl)).toString();
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      throw new Error(`HTTP ${response?.status ?? 'gagal'}`);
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

interface RouterSnmpResult {
  ok: boolean;
  snmpStatus: SnmpStatus;
  latencyMs: number | null;
  sysUptime: string | null;
  sysUptimeSeconds: number | null;
  sysNameInternal: string | null;
  error: string | null;
  upsOutputSource?: string | null;
  upsBatteryVoltage?: string | null;
  upsBatteryVoltageV?: number | null;
  upsInputVoltageV?: number | null;
  upsOutputVoltageV?: number | null;
  upsBackupMinutes?: number | null;
  upsTelemetryMissing?: string[];
}

function classifySnmpFailure(
  err: Error | null,
  varbinds?: snmp.Varbind[],
): { snmpStatus: SnmpStatus; error: string } {
  if (err) {
    const msg = err.message || '';
    if (/timed?\s*out/i.test(msg) || err.name === 'RequestTimedOutError') {
      return {
        snmpStatus: 'timeout',
        error: 'Timeout — perangkat tidak merespons SNMP UDP (periksa firewall/ACL atau SNMP aktif)',
      };
    }
    if (/authorization|community|badcommunity|authentication/i.test(msg)) {
      return {
        snmpStatus: 'auth_error',
        error: 'Community salah atau akses SNMP ditolak perangkat',
      };
    }
    if (/nosuchname|nosuchobject|nosuchinstance/i.test(msg)) {
      return {
        snmpStatus: 'oid_missing',
        error: 'OID sysUpTime (1.3.6.1.2.1.1.3.0) tidak ditemukan pada perangkat',
      };
    }
    return {
      snmpStatus: 'timeout',
      error: 'Gagal query SNMP',
    };
  }

  if (!varbinds || varbinds.length === 0) {
    return {
      snmpStatus: 'oid_missing',
      error: 'OID sysUpTime tidak dikembalikan oleh agen SNMP',
    };
  }

  return {
    snmpStatus: 'oid_missing',
    error: 'OID sysUpTime (1.3.6.1.2.1.1.3.0) tidak tersedia',
  };
}

function createMonitoredSnmpSession(
  ip: string,
  community: string,
  version: number,
  port: number,
): snmp.Session {
  const session = snmp.createSession(ip, community, {
    port: port || 161,
    retries: 1,
    timeout: 3000,
    version,
  });
  let errorLogged = false;
  session.on('error', (error) => {
    if (errorLogged) return;
    errorLogged = true;
    const errorType = error instanceof Error ? error.name : 'UnknownError';
    console.error(`SNMP response processing failed for ${ip}:${port} (${errorType}).`);
  });
  return session;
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

async function getRouterOidsResilient(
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
      if (varbinds) {
        for (const vb of varbinds) {
          if (!snmp.isVarbindError(vb)) {
            map.set(vb.oid, vb.value);
          }
        }
      }
      resolve({
        ok: !err,
        values: map,
        error: err?.message ?? null,
      });
    });
  });

  const missingOids = oids.filter((oid) => !batchResult.values.has(oid));
  if (batchResult.ok && missingOids.length === 0) {
    return { values: batchResult.values, error: null };
  }

  const isTimeout = /timed?\s*out/i.test(batchResult.error ?? '');
  if (!isTimeout && missingOids.length > 0) {
    const singles = await Promise.all(missingOids.map((oid) => getSingleOid(session, oid)));
    singles.forEach((res, idx) => {
      if (res.ok) batchResult.values.set(missingOids[idx], res.value);
    });
    if (batchResult.values.size > 0) {
      return { values: batchResult.values, error: null };
    }
  }

  return {
    values: batchResult.values,
    error: batchResult.error,
  };
}

interface UpsOidProfile {
  enterpriseIds: string[];
  backupOids: string[];
  voltageOids: string[];
  sourceOids: string[];
  onBatteryOids?: string[];
  inputVoltageOids?: string[];
  outputVoltageOids?: string[];
  inputVoltageBatteryThreshold?: number;
  runtimeFormat: 'minutes' | 'seconds' | 'hundredths' | 'mixed' | 'huawei';
  voltageFormat: 'tenths' | 'whole';
  acVoltageFormat?: 'mixed_vac' | 'tenths';
  sourceFormat: 'standard' | 'apc' | 'huawei';
}

const UPS_OID_PROFILES: UpsOidProfile[] = [
  {
    enterpriseIds: [],
    backupOids: ['1.3.6.1.2.1.33.1.2.3'],
    voltageOids: ['1.3.6.1.2.1.33.1.2.5'],
    sourceOids: ['1.3.6.1.2.1.33.1.4.1'],
    onBatteryOids: ['1.3.6.1.2.1.33.1.2.2'],
    inputVoltageOids: ['1.3.6.1.2.1.33.1.3.3.1.3'],
    outputVoltageOids: ['1.3.6.1.2.1.33.1.4.4.1.2'],
    inputVoltageBatteryThreshold: 0,
    runtimeFormat: 'minutes',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'standard',
  },
  {
    enterpriseIds: ['935'],
    backupOids: ['1.3.6.1.4.1.935.1.1.1.2.2.4'],
    voltageOids: ['1.3.6.1.4.1.935.1.1.1.2.2.2'],
    sourceOids: ['1.3.6.1.4.1.935.1.1.1.4.1.1'],
    onBatteryOids: ['1.3.6.1.4.1.935.1.1.1.2.1.2'],
    inputVoltageOids: ['1.3.6.1.4.1.935.1.1.1.3.2.1'],
    outputVoltageOids: ['1.3.6.1.4.1.935.1.1.1.4.2.1'],
    inputVoltageBatteryThreshold: 50,
    runtimeFormat: 'mixed',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'apc',
  },
  {
    enterpriseIds: ['318'],
    backupOids: ['1.3.6.1.4.1.318.1.1.1.2.2.3'],
    voltageOids: [
      '1.3.6.1.4.1.318.1.1.1.2.2.8',
      '1.3.6.1.4.1.318.1.1.1.2.3.4',
    ],
    sourceOids: ['1.3.6.1.4.1.318.1.1.1.4.1.1'],
    onBatteryOids: ['1.3.6.1.4.1.318.1.1.1.2.1.2'],
    inputVoltageOids: [
      '1.3.6.1.4.1.318.1.1.1.3.2.1',
      '1.3.6.1.4.1.318.1.1.1.3.3.1',
    ],
    outputVoltageOids: [
      '1.3.6.1.4.1.318.1.1.1.4.2.1',
      '1.3.6.1.4.1.318.1.1.1.4.3.1',
    ],
    runtimeFormat: 'hundredths',
    voltageFormat: 'whole',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'apc',
  },
  {
    enterpriseIds: ['4555'],
    backupOids: ['1.3.6.1.4.1.4555.1.1.1.1.2.3'],
    voltageOids: ['1.3.6.1.4.1.4555.1.1.1.1.2.5'],
    sourceOids: ['1.3.6.1.4.1.4555.1.1.1.1.4.1'],
    onBatteryOids: ['1.3.6.1.4.1.4555.1.1.1.1.2.2'],
    inputVoltageOids: ['1.3.6.1.4.1.4555.1.1.1.1.3.3.1.2'],
    outputVoltageOids: ['1.3.6.1.4.1.4555.1.1.1.1.4.4.1.2'],
    runtimeFormat: 'minutes',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'standard',
  },
  {
    enterpriseIds: ['534'],
    backupOids: ['1.3.6.1.4.1.534.1.2.1'],
    voltageOids: ['1.3.6.1.4.1.534.1.2.2'],
    sourceOids: ['1.3.6.1.4.1.534.1.4.5'],
    inputVoltageOids: ['1.3.6.1.4.1.534.1.3.4.1.2'],
    outputVoltageOids: ['1.3.6.1.4.1.534.1.4.4.1.2'],
    runtimeFormat: 'seconds',
    voltageFormat: 'whole',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'standard',
  },
  {
    enterpriseIds: ['3808'],
    backupOids: ['1.3.6.1.4.1.3808.1.1.1.2.2.4'],
    voltageOids: ['1.3.6.1.4.1.3808.1.1.1.2.2.2'],
    sourceOids: ['1.3.6.1.4.1.3808.1.1.1.4.1.1'],
    onBatteryOids: ['1.3.6.1.4.1.3808.1.1.1.2.1.2'],
    inputVoltageOids: ['1.3.6.1.4.1.3808.1.1.1.3.2.1'],
    outputVoltageOids: ['1.3.6.1.4.1.3808.1.1.1.4.2.1'],
    runtimeFormat: 'hundredths',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'apc',
  },
  {
    enterpriseIds: ['5491'],
    backupOids: [
      '1.3.6.1.4.1.5491.10.1.3.1.3',
      '1.3.6.1.4.1.5491.1.3.1.3',
    ],
    voltageOids: [
      '1.3.6.1.4.1.5491.10.1.3.1.4',
      '1.3.6.1.4.1.5491.1.3.1.4',
    ],
    sourceOids: [
      '1.3.6.1.4.1.5491.10.1.5.1.1',
      '1.3.6.1.4.1.5491.1.5.1.1',
    ],
    runtimeFormat: 'minutes',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'standard',
  },
  {
    enterpriseIds: ['476'],
    backupOids: ['1.3.6.1.4.1.476.1.42.3.5.1.19'],
    voltageOids: ['1.3.6.1.4.1.476.1.42.3.5.1.20'],
    sourceOids: ['1.3.6.1.4.1.476.1.42.3.5.2.1'],
    inputVoltageOids: ['1.3.6.1.4.1.476.1.42.3.5.2.2.1.6'],
    outputVoltageOids: ['1.3.6.1.4.1.476.1.42.3.5.2.3.1.6'],
    runtimeFormat: 'minutes',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'standard',
  },
  {
    enterpriseIds: ['2011'],
    backupOids: ['1.3.6.1.4.1.2011.6.174.1.6.2'],
    voltageOids: ['1.3.6.1.4.1.2011.6.174.1.6.3'],
    sourceOids: ['1.3.6.1.4.1.2011.6.174.1.2.102.1.1'],
    inputVoltageOids: ['1.3.6.1.4.1.2011.6.174.1.3.101.1.1'],
    outputVoltageOids: ['1.3.6.1.4.1.2011.6.174.1.4.101.1.1'],
    runtimeFormat: 'huawei',
    voltageFormat: 'tenths',
    acVoltageFormat: 'tenths',
    sourceFormat: 'huawei',
  },
  {
    enterpriseIds: ['2254'],
    backupOids: ['1.3.6.1.4.1.2254.2.4.7.7'],
    voltageOids: ['1.3.6.1.4.1.2254.2.4.7.3'],
    sourceOids: ['1.3.6.1.4.1.2254.2.4.5.1'],
    runtimeFormat: 'minutes',
    voltageFormat: 'tenths',
    acVoltageFormat: 'mixed_vac',
    sourceFormat: 'standard',
  },
];

interface UpsTelemetry {
  upsOutputSource: string | null;
  upsBatteryVoltage: string | null;
  upsBatteryVoltageV: number | null;
  upsInputVoltageV: number | null;
  upsOutputVoltageV: number | null;
  upsBackupMinutes: number | null;
}

async function readKnownUpsOidValues(
  session: snmp.Session,
  prefixes: string[],
): Promise<Map<string, unknown>> {
  const values = new Map<string, unknown>();
  await Promise.all(
    prefixes.map(
      (prefix) =>
        new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, 6500);

          try {
            session.subtree(
              prefix,
              1,
              (varbinds) => {
                for (const varbind of varbinds) {
                  if (
                    !snmp.isVarbindError(varbind) &&
                    varbind.oid.startsWith(`${prefix}.`)
                  ) {
                    values.set(prefix, varbind.value);
                    finish();
                    return true;
                  }
                }
                return false;
              },
              () => finish(),
            );
          } catch {
            finish();
          }
        }),
    ),
  );
  return values;
}

function parseUpsNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    const asNum = Number(value);
    return Number.isFinite(asNum) ? asNum : null;
  }
  const text = parseSnmpString(value);
  if (text === null) return null;
  const direct = Number(text);
  if (Number.isFinite(direct)) return direct;
  const match = /-?\d+(?:\.\d+)?/.exec(text);
  if (!match) return null;
  const extracted = Number(match[0]);
  return Number.isFinite(extracted) ? extracted : null;
}

function convertUpsMinutes(value: number, format: UpsOidProfile['runtimeFormat']): number {
  if (format === 'seconds') return Math.round(value / 60);
  if (format === 'hundredths') return Math.round(value / 6000);
  if (format === 'mixed') {
    if (value > 100_000) return Math.round(value / 6000);
    if (value > 300) return Math.round(value / 60);
  }
  if (format === 'huawei' && value > 300) return Math.round(value / 60);
  return Math.round(value);
}

function formatUpsVoltage(value: number, format: UpsOidProfile['voltageFormat']): string {
  const volts = format === 'tenths' ? value / 10 : value;
  return `${volts.toFixed(1)} V`;
}

function mapUpsSource(value: number, format: UpsOidProfile['sourceFormat']): string {
  if (format === 'huawei') {
    if (value === 4) return 'Baterai';
    if (value === 3 || value === 5) return 'Normal (PLN)';
    if (value === 2) return 'Bypass';
    if (value === 1) return 'Output nonaktif';
    return 'Lainnya';
  }
  if (format === 'apc') {
    if (value === 2) return 'Normal (PLN)';
    if (value === 3) return 'Baterai';
    if (value === 4 || value === 12) return value === 4 ? 'Booster' : 'Reducer';
    if ([6, 9, 10].includes(value)) return 'Bypass';
    if ([5, 7, 11].includes(value)) return 'Output nonaktif';
    return 'Lainnya';
  }
  switch (value) {
    case 2:
      return 'Output nonaktif';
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

function normalizeAcVoltage(
  value: number,
  format: UpsOidProfile['acVoltageFormat'] = 'mixed_vac',
): number {
  const volts = format === 'tenths' || (format === 'mixed_vac' && value >= 1000)
    ? value / 10
    : value;
  return Math.round(volts * 10) / 10;
}

async function queryUpsProfile(
  session: snmp.Session,
  profile: UpsOidProfile,
): Promise<UpsTelemetry> {
  const prefixes = [
    ...new Set([
      ...profile.backupOids,
      ...profile.voltageOids,
      ...profile.sourceOids,
      ...(profile.onBatteryOids ?? []),
      ...(profile.inputVoltageOids ?? []),
      ...(profile.outputVoltageOids ?? []),
    ]),
  ];
  const values = await readKnownUpsOidValues(session, prefixes);
  const firstMatchedValue = (oids: string[]): { oid: string; value: number } | null => {
    for (const oid of oids) {
      const value = parseUpsNumber(values.get(oid));
      if (value !== null && value >= 0) return { oid, value };
    }
    return null;
  };
  const firstValue = (oids: string[]) => firstMatchedValue(oids)?.value ?? null;
  const backup = firstValue(profile.backupOids);
  const voltageMatch = firstMatchedValue(profile.voltageOids);
  const voltage = voltageMatch?.value ?? null;
  const effectiveVoltageFormat: UpsOidProfile['voltageFormat'] =
    voltageMatch?.oid === '1.3.6.1.4.1.318.1.1.1.2.3.4'
      ? 'tenths'
      : profile.voltageFormat;
  const source = firstValue(profile.sourceOids);
  const onBattery = firstValue(profile.onBatteryOids ?? []);
  const inputVoltage = firstValue(profile.inputVoltageOids ?? []);
  const outputVoltage = firstValue(profile.outputVoltageOids ?? []);
  let upsOutputSource = source === null ? null : mapUpsSource(source, profile.sourceFormat);
  const acInputDropped =
    inputVoltage !== null &&
    profile.inputVoltageBatteryThreshold !== undefined &&
    inputVoltage <= profile.inputVoltageBatteryThreshold &&
    upsOutputSource !== 'Bypass' &&
    upsOutputSource !== 'Output nonaktif';
  const batteryDetected = (onBattery !== null && onBattery > 0) || acInputDropped;
  if (batteryDetected && upsOutputSource !== 'Output nonaktif') {
    upsOutputSource = 'Baterai';
  }
  const upsBatteryVoltageV =
    voltage === null
      ? null
      : Math.round((effectiveVoltageFormat === 'tenths' ? voltage / 10 : voltage) * 10) / 10;
  return {
    upsBackupMinutes: backup === null ? null : convertUpsMinutes(backup, profile.runtimeFormat),
    upsBatteryVoltage:
      voltage === null ? null : formatUpsVoltage(voltage, effectiveVoltageFormat),
    upsBatteryVoltageV,
    upsInputVoltageV:
      inputVoltage === null
        ? null
        : normalizeAcVoltage(inputVoltage, profile.acVoltageFormat),
    upsOutputVoltageV:
      outputVoltage === null
        ? null
        : normalizeAcVoltage(outputVoltage, profile.acVoltageFormat),
    upsOutputSource,
  };
}

function mergeUpsTelemetry(base: UpsTelemetry, next: UpsTelemetry): UpsTelemetry {
  return {
    upsOutputSource:
      next.upsOutputSource === 'Baterai'
        ? 'Baterai'
        : base.upsOutputSource ?? next.upsOutputSource,
    upsBatteryVoltage: base.upsBatteryVoltage ?? next.upsBatteryVoltage,
    upsBatteryVoltageV: base.upsBatteryVoltageV ?? next.upsBatteryVoltageV,
    upsInputVoltageV: base.upsInputVoltageV ?? next.upsInputVoltageV,
    upsOutputVoltageV: base.upsOutputVoltageV ?? next.upsOutputVoltageV,
    upsBackupMinutes: base.upsBackupMinutes ?? next.upsBackupMinutes,
  };
}

function hasUpsTelemetry(telemetry: UpsTelemetry): boolean {
  return Boolean(
    telemetry.upsOutputSource ||
      telemetry.upsBatteryVoltage ||
      telemetry.upsInputVoltageV !== null ||
      telemetry.upsOutputVoltageV !== null ||
      telemetry.upsBackupMinutes !== null,
  );
}

/**
 * Router SNMP query: ONLY sysUpTime (1.3.6.1.2.1.1.3.0) + internal sysName (1.3.6.1.2.1.1.5.0).
 * Timeout 3000 ms, retry 1x. Never exposes community string in logs/errors.
 */
async function queryRouterSnmp(
  ip: string,
  configuredCommunity: string,
  version: string,
  port: number,
): Promise<RouterSnmpResult> {
  const community = configuredCommunity.trim();
  if (!community) {
    return {
      ok: false,
      snmpStatus: 'auth_error',
      latencyMs: null,
      sysUptime: null,
      sysUptimeSeconds: null,
      sysNameInternal: null,
      error: 'Community SNMP belum diatur pada perangkat ini',
    };
  }

  const started = Date.now();
  const verCode = version === '1' ? snmp.Version1 : snmp.Version2c;
  let session: snmp.Session | undefined;

  try {
    session = createMonitoredSnmpSession(ip, community, verCode, port);
    const { values, error } = await getRouterOidsResilient(session, [
      OID_SYS_UPTIME,
      OID_SYS_NAME,
    ]);

    if (values.size === 0) {
      const classified = classifySnmpFailure(error ? new Error(error) : null, undefined);
      return {
        ok: false,
        snmpStatus: classified.snmpStatus,
        latencyMs: null,
        sysUptime: null,
        sysUptimeSeconds: null,
        sysNameInternal: null,
        error: classified.error,
      };
    }

    const latencyMs = Math.max(1, Date.now() - started);
    const rawUptime = values.get(OID_SYS_UPTIME);
    const sysNameInternal = parseSnmpString(values.get(OID_SYS_NAME));

    if (typeof rawUptime !== 'number' || !Number.isFinite(rawUptime)) {
      return {
        ok: false,
        snmpStatus: 'oid_missing',
        latencyMs,
        sysUptime: null,
        sysUptimeSeconds: null,
        sysNameInternal,
        error: 'OID sysUpTime (1.3.6.1.2.1.1.3.0) tidak ditemukan atau tidak valid',
      };
    }

    const uptimeSeconds = Math.floor(Math.max(0, rawUptime) / 100);
    return {
      ok: true,
      snmpStatus: 'ok',
      latencyMs,
      sysUptime: formatDurationId(uptimeSeconds),
      sysUptimeSeconds: uptimeSeconds,
      sysNameInternal,
      error: null,
    };
  } catch (error) {
    const classified = classifySnmpFailure(
      error instanceof Error ? error : new Error('SNMP query failed'),
    );
    return {
      ok: false,
      snmpStatus: classified.snmpStatus,
      latencyMs: null,
      sysUptime: null,
      sysUptimeSeconds: null,
      sysNameInternal: null,
      error: classified.error,
    };
  } finally {
    try {
      session?.close();
    } catch {
      // ignore close error
    }
  }
}

type UpsSnmpResult = RouterSnmpResult & UpsTelemetry;

function getUpsSnmpError(status: SnmpStatus, ip: string, port: number): string {
  if (status === 'timeout') {
    return `Tidak ada jawaban dari ${ip}:${port}. Periksa port, community, dan apakah SNMP aktif.`;
  }
  if (status === 'auth_error') {
    return `Community SNMP ditolak pada ${ip}:${port}. Periksa community yang diatur.`;
  }
  if (status === 'oid_missing') {
    return `Agen SNMP ${ip}:${port} merespons, tetapi OID yang diperlukan tidak tersedia.`;
  }
  return `Gagal query SNMP pada ${ip}:${port}.`;
}

async function queryUpsSnmp(
  ip: string,
  configuredCommunity: string,
  version: string,
  port: number,
): Promise<UpsSnmpResult> {
  const community = configuredCommunity.trim();
  const emptyTelemetry: UpsTelemetry = {
    upsOutputSource: null,
    upsBatteryVoltage: null,
    upsBatteryVoltageV: null,
    upsInputVoltageV: null,
    upsOutputVoltageV: null,
    upsBackupMinutes: null,
  };
  if (!community) {
    return {
      ok: false,
      snmpStatus: 'auth_error',
      latencyMs: null,
      sysUptime: null,
      sysUptimeSeconds: null,
      sysNameInternal: null,
      error: 'Community SNMP belum diatur pada perangkat ini.',
      ...emptyTelemetry,
    };
  }

  const started = Date.now();
  const verCode = version === '1' ? snmp.Version1 : snmp.Version2c;
  let session: snmp.Session | undefined;

  try {
    const activeSession = createMonitoredSnmpSession(ip, community, verCode, port);
    session = activeSession;

    const mibResult = await getRouterOidsResilient(activeSession, [
      OID_SYS_UPTIME,
      OID_SYS_NAME,
      OID_SYS_OBJECT_ID,
    ]);
    const sysObjectId = parseSnmpString(mibResult.values.get(OID_SYS_OBJECT_ID));
    let telemetry = await queryUpsProfile(activeSession, UPS_OID_PROFILES[0]);
    const enterpriseMatch = sysObjectId
      ? /1\.3\.6\.1\.4\.1\.(\d+)/.exec(sysObjectId)
      : null;
    const vendorProfiles = enterpriseMatch
      ? UPS_OID_PROFILES.slice(1).filter((profile) =>
          profile.enterpriseIds.includes(enterpriseMatch[1]),
        )
      : [];

    if (
      !hasUpsTelemetry(telemetry) ||
      !telemetry.upsOutputSource ||
      !telemetry.upsBatteryVoltage ||
      telemetry.upsInputVoltageV === null ||
      telemetry.upsOutputVoltageV === null ||
      telemetry.upsBackupMinutes === null
    ) {
      const vendorResults = await Promise.all(
        vendorProfiles.map((profile) => queryUpsProfile(activeSession, profile)),
      );
      for (const result of vendorResults) {
        telemetry = mergeUpsTelemetry(telemetry, result);
      }
    }

    const rawUptime = mibResult.values.get(OID_SYS_UPTIME);
    const uptimeNumber =
      typeof rawUptime === 'number' && Number.isFinite(rawUptime) ? rawUptime : null;
    const sysUptimeSeconds =
      uptimeNumber === null ? null : Math.floor(Math.max(0, uptimeNumber) / 100);
    const sysNameInternal = parseSnmpString(mibResult.values.get(OID_SYS_NAME));
    const ok = mibResult.values.size > 0 || hasUpsTelemetry(telemetry);

    if (!ok) {
      const classified = classifySnmpFailure(
        mibResult.error ? new Error(mibResult.error) : null,
      );
      return {
        ok: false,
        snmpStatus: classified.snmpStatus,
        latencyMs: null,
        sysUptime: null,
        sysUptimeSeconds: null,
        sysNameInternal: null,
        error: getUpsSnmpError(classified.snmpStatus, ip, port),
        ...telemetry,
      };
    }

    const vendorProfileUnconfirmed =
      vendorProfiles.length === 0 &&
      (!telemetry.upsBatteryVoltage ||
        !telemetry.upsOutputSource ||
        telemetry.upsBackupMinutes === null);
    const upsTelemetryMissing = [
      !sysNameInternal ? 'sysName' : null,
      sysUptimeSeconds === null ? 'sysUpTime' : null,
      !telemetry.upsBatteryVoltage ? 'upsBatteryVoltage' : null,
      !telemetry.upsOutputSource ? 'upsOutputSource' : null,
      telemetry.upsBackupMinutes === null ? 'upsBackupMinutes' : null,
      vendorProfileUnconfirmed ? 'vendorProfile' : null,
    ].filter((field): field is string => field !== null);

    return {
      ok: true,
      snmpStatus: 'ok',
      latencyMs: Math.max(1, Date.now() - started),
      sysUptime:
        sysUptimeSeconds === null ? null : formatDurationId(sysUptimeSeconds),
      sysUptimeSeconds,
      sysNameInternal,
      error: null,
      upsTelemetryMissing,
      ...telemetry,
    };
  } catch (error) {
    const classified = classifySnmpFailure(
      error instanceof Error ? error : new Error('SNMP query failed'),
    );
    return {
      ok: false,
      snmpStatus: classified.snmpStatus,
      latencyMs: null,
      sysUptime: null,
      sysUptimeSeconds: null,
      sysNameInternal: null,
      error: getUpsSnmpError(classified.snmpStatus, ip, port),
      ...emptyTelemetry,
    };
  } finally {
    try {
      session?.close();
    } catch {
      // ignore close error
    }
  }
}

function matchesExpectedIdentity(
  actual: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  const exp = (expected ?? '').trim().toLowerCase();
  const act = (actual ?? '').trim().toLowerCase();
  if (!exp || !act) return false;
  // One-directional: the reported sysName may carry a domain/suffix, but a
  // short actual name must never "verify" a longer expected identity.
  return act === exp || act.includes(exp);
}

function evaluateSimulationDevice(
  device: typeof devices.$inferSelect,
): EvaluatedDeviceOutcome {
  const isRouter = device.category === 'router';
  const profile = isRouter ? device.monitorProfile : 'ip-only';
  const runSnmp = isRouter && profile === 'snmp';
  const seed = device.id * 17 + Math.floor(Date.now() / 60000);
  const jitter = seed % 9;
  const threshold = device.latencyThresholdMs || 100;

  if (device.simState === 'down') {
    const newFailures = (device.consecutiveFailures ?? 0) + 1;
    const isConfirmedDown = newFailures >= 3;
    const simProbes: ProbeStepResult[] = [
      {
        probeType: 'icmp',
        status: 'failed',
        latencyMs: null,
        target: `${device.ipAddress} (4 paket)`,
        errorDetail: 'ICMP timeout 100% packet loss (Simulasi)',
      },
      {
        probeType: 'tcp',
        status: 'failed',
        latencyMs: null,
        target: `${device.ipAddress}:80/443`,
        errorDetail: 'Port TCP 80 dan 443 tidak merespons (Simulasi)',
      },
    ];
    if (runSnmp) {
      simProbes.push({
        probeType: 'snmp',
        status: 'failed',
        latencyMs: null,
        target: `${device.ipAddress}:${device.snmpPort}`,
        errorDetail: 'Timeout — perangkat tidak merespons SNMP UDP (Simulasi)',
      });
    }

    const prevStatus = (device.lastStatus as DeviceStatus) || 'unknown';
    const nextStatus: DeviceStatus = isConfirmedDown
      ? 'unreachable'
      : prevStatus === 'unreachable' || prevStatus === 'location_down'
        ? 'unreachable'
        : prevStatus;

    return {
      nextStatus,
      latencyMs: null,
      identityVerified: false,
      consecutiveFailures: newFailures,
      downSince: isConfirmedDown ? device.downSince ?? new Date() : device.downSince,
      snmpStatus: runSnmp ? 'timeout' : 'disabled',
      snmpError: runSnmp ? 'Timeout — tidak ada respons SNMP (Simulasi)' : null,
      sysUptime: isRouter ? device.sysUptime : null,
      sysUptimeSeconds: isRouter ? device.sysUptimeSeconds : null,
      sysName: isRouter ? device.sysName : null,
      routerRestarted: false,
      prevUptimeLabel: null,
      error: isConfirmedDown
        ? 'Semua probe gagal 3 siklus berturut-turut (Simulasi)'
        : `Semua probe gagal (percobaan ${newFailures}/3 — menunggu konfirmasi)`,
      probeResults: simProbes,
    };
  }

  const isSlow = device.simState === 'slow';
  const isPingBlocked = device.simState === 'ping_blocked';
  const latencyMs = isSlow ? Math.max(threshold + 35, 135 + jitter) : 4 + jitter;

  const simProbes: ProbeStepResult[] = [
    isPingBlocked
      ? {
          probeType: 'icmp',
          status: 'failed',
          latencyMs: null,
          target: `${device.ipAddress} (4 paket)`,
          errorDetail: 'ICMP diblokir firewall (100% packet loss)',
        }
      : {
          probeType: 'icmp',
          status: 'ok',
          latencyMs,
          target: `${device.ipAddress} (${isSlow ? '3/4' : '4/4'} paket)`,
          errorDetail: isSlow ? 'Packet loss 25% (3/4 diterima)' : null,
        },
    {
      probeType: 'tcp',
      status: 'ok',
      latencyMs: latencyMs + 2,
      target: `${device.ipAddress}:443`,
      errorDetail: null,
    },
  ];

  let snmpStatus: SnmpStatus = 'disabled';
  let sysUptime: string | null = null;
  let sysUptimeSeconds: number | null = null;
  let sysName: string | null = null;

  if (runSnmp) {
    snmpStatus = 'ok';
    sysUptimeSeconds = 12 * 86400 + 4 * 3600 + ((seed % 50) + 10) * 60;
    sysUptime = formatDurationId(sysUptimeSeconds);
    sysName = `ROUTER-${device.ipAddress.replace(/\./g, '-')}`;
    simProbes.push({
      probeType: 'snmp',
      status: 'ok',
      latencyMs: latencyMs + 1,
      target: `${device.ipAddress}:${device.snmpPort}`,
      errorDetail: null,
    });
  }

  const simulatedIdentity = isRouter
    ? `ROUTER-${device.ipAddress.replace(/\./g, '-')}`
    : `${device.name} Management`;
  const hasExpected = Boolean(device.expectedIdentity?.trim());
  const identityVerified = hasExpected
    ? matchesExpectedIdentity(simulatedIdentity, device.expectedIdentity)
    : false;

  let nextStatus: DeviceStatus;
  if (isSlow) {
    nextStatus = 'slow';
  } else if (isPingBlocked) {
    nextStatus = 'ping_blocked';
  } else {
    nextStatus = 'up_verified';
  }

  return {
    nextStatus,
    latencyMs,
    identityVerified,
    consecutiveFailures: 0,
    downSince: null,
    snmpStatus,
    snmpError: null,
    sysUptime,
    sysUptimeSeconds,
    sysName,
    routerRestarted: false,
    prevUptimeLabel: null,
    error: isSlow
      ? `Latensi tinggi (${latencyMs} ms > ambang ${threshold} ms)`
      : isPingBlocked
        ? 'ICMP diblokir, layanan TCP/SNMP tetap terjangkau'
        : null,
    probeResults: simProbes,
  };
}

function sanitizeProbeResults(results: ProbeStepResult[]): ProbeStepResult[] {
  return results.map((result) => ({
    ...result,
    errorDetail:
      result.probeType === 'snmp' && result.errorDetail?.startsWith('Gagal query SNMP:')
        ? 'Gagal query SNMP'
        : result.errorDetail,
  }));
}

async function saveProbeResults(
  deviceId: number,
  results: ProbeStepResult[],
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await tx.delete(probeResults).where(eq(probeResults.deviceId, deviceId));
      if (results.length > 0) {
        await tx.insert(probeResults).values(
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
    });
  } catch (error) {
    const cause =
      typeof error === 'object' && error !== null && 'cause' in error ? error.cause : null;
    const code =
      typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : null;
    if (code === '23503' || code === '23505') {
      return;
    }
    throw error;
  }
}

/**
 * Evaluates a device using mentor-compliant category rules:
 * - Router: ICMP + TCP (80/443) + SNMP, or DNS/HTTP when profile === 'internet'
 * - UPS: ICMP + SNMP, with no TCP probes
 * - Switch / AP: ICMP + TCP (80/443)
 */
export async function probeSingleDevice(
  device: typeof devices.$inferSelect,
  sharedUpsIcmp?: Promise<IcmpOutcome>,
): Promise<EvaluatedDeviceOutcome> {
  if (device.probeMode === 'simulation') {
    const simOutcome = evaluateSimulationDevice(device);
    if (device.category === 'ups') {
      simOutcome.probeResults = simOutcome.probeResults.filter(
        (result) => result.probeType === 'icmp',
      );
      const simulatedSnmpOk = device.simState !== 'down';
      const simSeed = device.id * 17 + Math.floor(Date.now() / 60000);
      simOutcome.snmpStatus = simulatedSnmpOk ? 'ok' : 'timeout';
      simOutcome.snmpError = simulatedSnmpOk
        ? null
        : 'Timeout — tidak ada respons SNMP (Simulasi)';
      if (simulatedSnmpOk) {
        const snap = getSimUpsSnapshot(device.id, device.simState, Date.now());
        const upsSysName = `UPS-${device.ipAddress.replace(/\./g, '-')}`;
        const uptimeSec = 18 * 86400 + 6 * 3600 + ((simSeed % 50) + 10) * 60;
        simOutcome.sysUptimeSeconds = uptimeSec;
        simOutcome.sysUptime = formatDurationId(uptimeSec);
        simOutcome.sysName = upsSysName;
        simOutcome.identityVerified = device.expectedIdentity?.trim()
          ? matchesExpectedIdentity(upsSysName, device.expectedIdentity)
          : true;
        simOutcome.upsOutputSource = snap.outputSource;
        simOutcome.upsBatteryVoltageV = snap.batteryVoltageV;
        simOutcome.upsBatteryVoltage =
          snap.batteryVoltageV !== null ? `${snap.batteryVoltageV.toFixed(1)} V` : null;
        simOutcome.upsInputVoltageV = snap.inputVoltageV;
        simOutcome.upsOutputVoltageV = snap.outputVoltageV;
        simOutcome.upsBackupMinutes = snap.backupMinutes;
        simOutcome.upsTelemetryMissing = [];
      } else {
        simOutcome.sysUptime = device.sysUptime;
        simOutcome.sysUptimeSeconds = device.sysUptimeSeconds;
        simOutcome.sysName = device.sysName;
        simOutcome.upsOutputSource = null;
        simOutcome.upsBatteryVoltage = null;
        simOutcome.upsBatteryVoltageV = null;
        simOutcome.upsInputVoltageV = null;
        simOutcome.upsOutputVoltageV = null;
        simOutcome.upsBackupMinutes = null;
        simOutcome.upsTelemetryMissing = [];
      }
      simOutcome.probeResults.push({
        probeType: 'snmp',
        status: simulatedSnmpOk ? 'ok' : 'failed',
        latencyMs: simulatedSnmpOk ? simOutcome.latencyMs : null,
        target: `${device.ipAddress}:${device.snmpPort}`,
        errorDetail: simOutcome.snmpError,
      });
    }
    const probeResults = sanitizeProbeResults(simOutcome.probeResults);
    await saveProbeResults(device.id, probeResults);
    return { ...simOutcome, probeResults };
  }

  const isRouter = device.category === 'router';
  const isUps = device.category === 'ups';
  const profile = isRouter ? device.monitorProfile : isUps ? 'snmp' : 'ip-only';
  const runSnmp = (isRouter || isUps) && profile === 'snmp';
  const runInternet = isRouter && profile === 'internet';

  const isPrivateIp =
    /^10\./.test(device.ipAddress) ||
    /^192\.168\./.test(device.ipAddress) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(device.ipAddress);
  const isCloudPreview = Boolean(
    process.env['K_SERVICE'] || (process.env['APP_URL'] ?? '').includes('run.app'),
  );
  const community = runSnmp ? decryptSecret(device.snmpCommunity) : '';
  const icmpPromise = isUps && sharedUpsIcmp ? sharedUpsIcmp : probeIcmp(device.ipAddress);
  const tcpPromise = isUps ? Promise.resolve(null) : probeTcp(device.ipAddress);
  const snmpPromise = runSnmp
    ? isUps
      ? queryUpsSnmp(device.ipAddress, community, device.snmpVersion, device.snmpPort)
      : queryRouterSnmp(device.ipAddress, community, device.snmpVersion, device.snmpPort)
    : Promise.resolve(null);

  const [icmpOutcome, tcpOutcome, snmpResult, dnsResult, httpResult] = await Promise.all([
    icmpPromise,
    tcpPromise,
    snmpPromise,
    runInternet ? probeDns(device.dnsTarget) : Promise.resolve(null),
    runInternet ? probeHttp(device.internetUrl) : Promise.resolve(null),
  ]);

  const probeResultsForRun: ProbeStepResult[] = [icmpOutcome.step];
  if (tcpOutcome) probeResultsForRun.push(tcpOutcome.step);
  if (runSnmp) {
    probeResultsForRun.push(
      snmpResult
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
            errorDetail: 'SNMP dinonaktifkan',
          },
    );
  }
  if (dnsResult) probeResultsForRun.push(dnsResult);
  if (httpResult) probeResultsForRun.push(httpResult);

  const safeProbeResults = sanitizeProbeResults(probeResultsForRun);
  await saveProbeResults(device.id, safeProbeResults);

  // Separate Router SNMP status & uptime / restart detection
  let snmpStatus: SnmpStatus = 'disabled';
  let snmpError: string | null = null;
  let sysUptime: string | null = isRouter || isUps ? device.sysUptime : null;
  let sysUptimeSeconds: number | null =
    isRouter || isUps ? device.sysUptimeSeconds : null;
  let sysName: string | null = isRouter || isUps ? device.sysName : null;
  let upsOutputSource: string | null = isUps ? device.upsOutputSource : null;
  let upsBatteryVoltage: string | null = isUps ? device.upsBatteryVoltage : null;
  let upsBatteryVoltageV: number | null = isUps
    ? parseVoltageNumber(device.upsBatteryVoltage)
    : null;
  let upsInputVoltageV: number | null = null;
  let upsOutputVoltageV: number | null = null;
  let upsBackupMinutes: number | null = isUps ? device.upsBackupMinutes : null;
  let upsTelemetryMissing: string[] = isUps
    ? (device.upsTelemetryMissing ?? '').split(',').filter(Boolean)
    : [];
  let routerRestarted = false;
  let prevUptimeLabel: string | null = null;

  if (runSnmp && snmpResult) {
    snmpStatus = snmpResult.snmpStatus;
    snmpError = snmpResult.error;
    if (snmpResult.ok) {
      if (
        isRouter &&
        snmpResult.sysUptimeSeconds !== null &&
        device.sysUptimeSeconds !== null &&
        device.sysUptimeSeconds !== undefined &&
        snmpResult.sysUptimeSeconds < device.sysUptimeSeconds
      ) {
        routerRestarted = true;
        prevUptimeLabel = device.sysUptime ?? formatDurationId(device.sysUptimeSeconds);
      }
      sysUptime = snmpResult.sysUptime ?? (isUps ? sysUptime : null);
      sysUptimeSeconds = snmpResult.sysUptimeSeconds ?? (isUps ? sysUptimeSeconds : null);
      sysName = snmpResult.sysNameInternal ?? (isUps ? sysName : null);
      if (isUps) {
        upsOutputSource = snmpResult.upsOutputSource ?? upsOutputSource;
        upsBatteryVoltage = snmpResult.upsBatteryVoltage ?? upsBatteryVoltage;
        upsBatteryVoltageV = snmpResult.upsBatteryVoltageV ?? upsBatteryVoltageV;
        upsInputVoltageV = snmpResult.upsInputVoltageV ?? null;
        upsOutputVoltageV = snmpResult.upsOutputVoltageV ?? null;
        upsBackupMinutes = snmpResult.upsBackupMinutes ?? upsBackupMinutes;
        upsTelemetryMissing = snmpResult.upsTelemetryMissing ?? [];
      }
    }
  } else if (isRouter && profile === 'internet') {
    snmpStatus = 'disabled';
    snmpError = null;
    sysUptime = null;
    sysUptimeSeconds = null;
    sysName = null;
  } else if (!isRouter && !isUps) {
    snmpStatus = 'disabled';
    snmpError = null;
    sysUptime = null;
    sysUptimeSeconds = null;
    sysName = null;
  }

  // Check reachability (separate from SNMP status, except SNMP response itself proves device is reachable)
  const icmpOk = icmpOutcome.step.status === 'ok';
  const tcpOk = tcpOutcome?.step.status === 'ok';
  const snmpOk = Boolean(runSnmp && snmpResult?.ok);
  const wanOk = Boolean(runInternet && dnsResult?.status === 'ok' && httpResult?.status === 'ok');
  const anyProbeSucceeded = icmpOk || tcpOk || snmpOk;

  if (!anyProbeSucceeded) {
    const newFailures = (device.consecutiveFailures ?? 0) + 1;
    const confirmedUnreachable = newFailures >= 3;
    const prevStatus = (device.lastStatus as DeviceStatus) || 'unknown';
    const nextStatus: DeviceStatus = confirmedUnreachable
      ? 'unreachable'
      : prevStatus === 'unreachable' || prevStatus === 'location_down'
        ? 'unreachable'
        : prevStatus;

    const failReason =
      isPrivateIp && isCloudPreview
        ? 'IP lokal kantor tidak terjangkau dari preview cloud. Jalankan aplikasi di server lokal jaringan kantor.'
        : confirmedUnreachable
          ? isUps
            ? 'Probe ICMP dan SNMP gagal 3 siklus berturut-turut'
            : 'Semua probe (ICMP/TCP) gagal 3 siklus berturut-turut'
          : `Semua probe gagal (percobaan ${newFailures}/3 — menunggu konfirmasi)`;

    return {
      nextStatus,
      latencyMs: null,
      identityVerified: false,
      consecutiveFailures: newFailures,
      downSince: confirmedUnreachable ? device.downSince ?? new Date() : device.downSince,
      snmpStatus,
      snmpError,
      sysUptime,
      sysUptimeSeconds,
      sysName,
      upsOutputSource,
      upsBatteryVoltage,
      upsBackupMinutes,
      upsTelemetryMissing,
      routerRestarted,
      prevUptimeLabel,
      error: failReason,
      probeResults: safeProbeResults,
    };
  }

  // Reachable: choose best measured latency
  const latencyMs = isUps
    ? snmpResult?.latencyMs ?? icmpOutcome.step.latencyMs
    : icmpOk && icmpOutcome.step.latencyMs !== null
      ? icmpOutcome.step.latencyMs
    : tcpOk && tcpOutcome && tcpOutcome.step.latencyMs !== null
        ? tcpOutcome.step.latencyMs
        : snmpResult?.latencyMs ?? null;

  const thresholdMs = Math.max(10, device.latencyThresholdMs || 100);
  const hasPartialLoss =
    !isUps &&
    icmpOk &&
    icmpOutcome.packetLossPct > 0 &&
    icmpOutcome.packetLossPct < 100;
  const icmpLatencyMs = icmpOk ? icmpOutcome.step.latencyMs : null;
  const highLatency = isUps
    ? icmpLatencyMs !== null && icmpLatencyMs > thresholdMs
    : latencyMs !== null && latencyMs > thresholdMs;
  const internetDegraded = runInternet && !wanOk;

  // Identity verification (sysName for router, HTTP <title>/Server banner for devices with port 80/443)
  let identityVerified = false;
  if (device.expectedIdentity?.trim()) {
    if ((isRouter || isUps) && snmpResult?.sysNameInternal) {
      identityVerified = matchesExpectedIdentity(
        snmpResult.sysNameInternal,
        device.expectedIdentity,
      );
    } else if (tcpOutcome?.openPort) {
      const banner = await probeHttpDeviceBanner(device.ipAddress, tcpOutcome.openPort);
      if (banner) {
        identityVerified = matchesExpectedIdentity(banner, device.expectedIdentity);
      }
    }
  } else if ((isRouter || isUps) && snmpResult?.sysNameInternal) {
    identityVerified = matchesExpectedIdentity(snmpResult.sysNameInternal, device.name);
  }

  let nextStatus: DeviceStatus;
  let errDetail: string | null = null;

  if (isUps && !icmpOk && snmpOk) {
    nextStatus = 'ping_blocked';
    errDetail = 'ICMP gagal / ping diblokir, SNMP tetap terjangkau';
  } else if (isUps && icmpOk && !snmpOk) {
    nextStatus = 'up_unverified';
    errDetail = `SNMP UPS tidak menjawab: ${snmpError ?? 'respons tidak tersedia'}`;
  } else if (internetDegraded) {
    nextStatus = 'slow';
    errDetail = 'Perangkat terjangkau, namun konektivitas DNS/HTTP Internet bermasalah';
  } else if (highLatency || hasPartialLoss) {
    nextStatus = 'slow';
    const reasons: string[] = [];
    if (highLatency && (isUps ? icmpLatencyMs : latencyMs) !== null) {
      reasons.push(
        `latensi ${isUps ? icmpLatencyMs : latencyMs} ms > ambang ${thresholdMs} ms`,
      );
    }
    if (hasPartialLoss) {
      reasons.push(`packet loss ${icmpOutcome.packetLossPct}%`);
    }
    errDetail = `Lambat (${reasons.join(', ')})`;
  } else if (!icmpOk && (tcpOk || snmpOk)) {
    nextStatus = 'ping_blocked';
    errDetail = isUps
      ? 'ICMP gagal / ping diblokir, SNMP tetap terjangkau'
      : 'ICMP gagal / ping diblokir, layanan TCP/SNMP tetap terjangkau';
  } else {
    nextStatus = 'up_verified';
    errDetail = null;
  }

  return {
    nextStatus,
    latencyMs,
    identityVerified,
    consecutiveFailures: 0,
    downSince: null,
    snmpStatus,
    snmpError,
    sysUptime,
    sysUptimeSeconds,
    sysName,
    upsOutputSource,
    upsBatteryVoltage,
    upsBatteryVoltageV,
    upsInputVoltageV,
    upsOutputVoltageV,
    upsBackupMinutes,
    upsTelemetryMissing,
    routerRestarted,
    prevUptimeLabel,
    error: errDetail,
    probeResults: safeProbeResults,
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

export function resolveTelegramCredentials(): {
  botToken: string;
  chatId: string;
  chatIdSource: 'env' | 'db' | 'none';
} {
  const botToken = process.env['TELEGRAM_BOT_TOKEN']?.trim() ?? '';
  const envChatId = process.env['TELEGRAM_CHAT_ID']?.trim() ?? '';
  return {
    botToken,
    chatId: envChatId,
    chatIdSource: envChatId ? 'env' : 'none',
  };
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
      alertOnRestart: true,
      alertOnSnmp: true,
      referenceIp1: '',
      referenceIp2: '',
      pollIntervalSec: 60,
    })
    .returning();
  return created[0];
}

export function getEffectiveTelegramChatId(settings: { chatId: string }): {
  chatId: string;
  source: 'env' | 'db' | 'none';
} {
  const envChat = process.env['TELEGRAM_CHAT_ID']?.trim();
  if (envChat) return { chatId: envChat, source: 'env' };
  const dbChat = decryptSecret(settings.chatId);
  if (dbChat) return { chatId: dbChat, source: 'db' };
  return { chatId: '', source: 'none' };
}

export async function sendTelegramNotification(
  message: string,
  severity: 'critical' | 'warning' | 'info',
): Promise<{ delivered: boolean; errorDetail?: string }> {
  const settings = await getOrCreateTelegramSettings();
  const botToken = process.env['TELEGRAM_BOT_TOKEN']?.trim() ?? '';
  const { chatId } = getEffectiveTelegramChatId(settings);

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
      ? 'TELEGRAM_BOT_TOKEN belum diatur pada file .env server.'
      : 'TELEGRAM_CHAT_ID belum diatur di .env atau Pengaturan.';
    await db.insert(alertLogs).values({
      channel: 'telegram',
      severity,
      message,
      delivered: false,
      errorDetail: reason,
    });
    return { delivered: false, errorDetail: reason };
  }

  // Retry transient network/Telegram failures so a momentary hiccup at the
  // exact transition moment does not silently lose the alert. Only the
  // final outcome is written to alertLogs.
  let lastDetail = 'Gagal menghubungi Telegram API';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (resp.ok) {
        await db.insert(alertLogs).values({
          channel: 'telegram',
          severity,
          message,
          delivered: true,
          errorDetail: null,
        });
        return { delivered: true };
      }

      const errBody = await resp.text();
      lastDetail = `Telegram API HTTP ${resp.status}: ${errBody.slice(0, 180)}`;
      if (resp.status !== 429 && resp.status < 500) break;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Gagal menghubungi Telegram API';
      lastDetail = botToken ? rawMsg.split(botToken).join('[REDACTED]') : rawMsg;
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }

  await db.insert(alertLogs).values({
    channel: 'telegram',
    severity,
    message,
    delivered: false,
    errorDetail: lastDetail,
  });
  return { delivered: false, errorDetail: lastDetail };
}

export function buildTelegramAlertMessage(params: {
  title: string;
  name: string;
  ip: string;
  location: string;
  statusLabel: string;
  causeEstimate: 'Perangkat' | 'Lokasi' | 'Monitor';
  extraLines?: string[];
}): string {
  const lines = [
    `[${params.title}]`,
    `Nama: ${params.name}`,
    `IP: ${params.ip}`,
    `Lokasi: ${params.location || '-'}`,
    `Status: ${params.statusLabel}`,
    `Perkiraan Penyebab: ${params.causeEstimate}`,
    ...(params.extraLines ?? []),
    `Waktu: ${formatWibTime()}`,
  ];
  return lines.join('\n');
}

function getConfiguredReferenceIps(settings: {
  referenceIp1: string;
  referenceIp2: string;
}): string[] {
  const fromEnv = (process.env['MONITOR_REF_IPS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const candidates = [
    settings.referenceIp1?.trim(),
    settings.referenceIp2?.trim(),
    ...fromEnv,
  ].filter((ip): ip is string => Boolean(ip));

  const validUnique: string[] = [];
  for (const ip of candidates) {
    if (!validUnique.includes(ip) && validateTargetIpv4(ip).valid) {
      validUnique.push(ip);
    }
    if (validUnique.length >= 2) break;
  }
  return validUnique;
}

/**
 * Checks 1-2 reference IPs before changing device statuses.
 * Returns true if ALL configured reference IPs fail (meaning monitor itself is disconnected).
 */
async function isMonitorDisconnected(settings: {
  referenceIp1: string;
  referenceIp2: string;
}): Promise<{ disconnected: boolean; reason: string | null }> {
  const refIps = getConfiguredReferenceIps(settings);
  if (refIps.length === 0) {
    return { disconnected: false, reason: null };
  }

  const checks = await Promise.all(
    refIps.map(async (ip) => {
      const [icmp, tcp] = await Promise.all([probeIcmp(ip), probeTcp(ip)]);
      return icmp.step.status === 'ok' || tcp.step.status === 'ok';
    }),
  );

  const anyRefReachable = checks.some(Boolean);
  if (!anyRefReachable) {
    return {
      disconnected: true,
      reason: `IP referensi (${refIps.join(', ')}) tidak merespons — status perangkat tidak diubah dan alert Telegram ditahan.`,
    };
  }
  return { disconnected: false, reason: null };
}

function getUpsTelemetryUpdate(
  prevDevice: typeof devices.$inferSelect,
  outcome: EvaluatedDeviceOutcome,
): Partial<typeof devices.$inferInsert> {
  if (prevDevice.category !== 'ups') return {};

  const source = outcome.upsOutputSource ?? prevDevice.upsOutputSource;
  const batterySince =
    source === 'Baterai'
      ? prevDevice.upsOutputSource === 'Baterai'
        ? prevDevice.upsBatterySince ?? new Date()
        : new Date()
      : source === 'Normal (PLN)'
        ? null
        : prevDevice.upsBatterySince;

  return {
    upsOutputSource: source,
    upsBatteryVoltage: outcome.upsBatteryVoltage ?? prevDevice.upsBatteryVoltage,
    upsBackupMinutes: outcome.upsBackupMinutes ?? prevDevice.upsBackupMinutes,
    upsTelemetryMissing:
      outcome.snmpStatus === 'ok'
        ? (outcome.upsTelemetryMissing ?? []).join(',')
        : prevDevice.upsTelemetryMissing ?? '',
    upsBatterySince: batterySince,
  };
}

async function notifyUpsPowerTransition(
  prevDevice: typeof devices.$inferSelect,
  updated: typeof devices.$inferSelect,
): Promise<void> {
  const wasOnBattery = prevDevice.upsOutputSource === 'Baterai';
  const isOnBattery = updated.upsOutputSource === 'Baterai';
  const common = {
    name: updated.name,
    ip: `${updated.ipAddress}:${updated.snmpPort}`,
    location: updated.location,
    causeEstimate: 'Perangkat' as const,
  };
  const telemetryLines = [
    `Tegangan: ${updated.upsBatteryVoltage ?? '-'}`,
    `Estimasi backup: ${
      updated.upsBackupMinutes === null
        ? '-'
        : `${updated.upsBackupMinutes} menit`
    }`,
  ];

  if (!wasOnBattery && isOnBattery) {
    await sendTelegramNotification(
      buildTelegramAlertMessage({
        ...common,
        title: 'UPS MENGGUNAKAN BATERAI',
        statusLabel: 'Sumber daya beralih ke baterai',
        extraLines: telemetryLines,
      }),
      'warning',
    );
  } else if (wasOnBattery && updated.upsOutputSource === 'Normal (PLN)') {
    const durationSeconds = prevDevice.upsBatterySince
      ? Math.max(
          0,
          Math.floor((Date.now() - new Date(prevDevice.upsBatterySince).getTime()) / 1000),
        )
      : 0;
    await sendTelegramNotification(
      buildTelegramAlertMessage({
        ...common,
        title: 'DAYA PLN KEMBALI',
        statusLabel: 'Sumber daya kembali ke PLN',
        extraLines: [
          `Durasi menggunakan baterai: ${formatDurationId(durationSeconds)}`,
          ...telemetryLines,
        ],
      }),
      'info',
    );
  }
}

export async function persistAndNotifySingleProbe(
  prevDevice: typeof devices.$inferSelect,
  outcome: EvaluatedDeviceOutcome,
): Promise<typeof devices.$inferSelect> {
  const settings = await getOrCreateTelegramSettings();
  if (prevDevice.category === 'ups') {
    const refGuard = await isMonitorDisconnected(settings);
    runtimeState.monitorDisconnected = refGuard.disconnected;
    runtimeState.monitorDisconnectReason = refGuard.reason;
    if (refGuard.disconnected) return prevDevice;
  }

  const [updated] = await db
    .update(devices)
    .set({
      lastStatus: outcome.nextStatus,
      lastLatencyMs: outcome.latencyMs,
      identityVerified: outcome.identityVerified,
      consecutiveFailures: outcome.consecutiveFailures,
      downSince: outcome.downSince,
      snmpStatus: outcome.snmpStatus,
      snmpError: outcome.snmpError,
      sysUptime: outcome.sysUptime,
      sysUptimeSeconds: outcome.sysUptimeSeconds,
      sysName: outcome.sysName,
      ...getUpsTelemetryUpdate(prevDevice, outcome),
      lastError: outcome.error,
      lastCheckedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(devices.id, prevDevice.id))
    .returning();

  if (!updated) {
    // Device was deleted while this probe was running; nothing to persist.
    return prevDevice;
  }

  const isTransition =
    prevDevice.lastStatus !== 'unknown' && prevDevice.lastStatus !== updated.lastStatus;

  const statusMessage =
    outcome.error ??
    `Status: ${updated.lastStatus}${updated.lastLatencyMs !== null ? ` (${updated.lastLatencyMs} ms)` : ''}`;

  if (isTransition || prevDevice.lastStatus === 'unknown') {
    await db.insert(deviceLogs).values({
      deviceId: updated.id,
      status: updated.lastStatus,
      latencyMs: updated.lastLatencyMs,
      message: statusMessage,
      isTransition,
    });
  }

  await recordUpDownTransitionIfNeeded(
    prevDevice,
    updated,
    statusMessage,
    updated.lastCheckedAt ?? new Date(),
  );

  await recordSnmpTransitionIfNeeded(
    updated,
    outcome,
    updated.lastCheckedAt ?? new Date(),
  );
  await retryUndeliveredSnmpNotificationIfNeeded(updated, settings);

  if (prevDevice.category === 'router' && outcome.snmpError && prevDevice.snmpError !== outcome.snmpError) {
    await db.insert(deviceLogs).values({
      deviceId: updated.id,
      status: updated.lastStatus,
      latencyMs: updated.lastLatencyMs,
      message: `SNMP Router Error (${outcome.snmpStatus}): ${outcome.snmpError}`,
      isTransition: false,
    });
  }

  if (prevDevice.category === 'ups' && prevDevice.snmpError !== outcome.snmpError && outcome.snmpError) {
    await db.insert(deviceLogs).values({
      deviceId: updated.id,
      status: updated.lastStatus,
      latencyMs: updated.lastLatencyMs,
      message: `SNMP UPS Error (${outcome.snmpStatus}): ${outcome.snmpError}`,
      isTransition: false,
    });
  }

  if (prevDevice.category === 'ups') {
    if (prevDevice.upsOutputSource !== updated.upsOutputSource) {
      await db.insert(deviceLogs).values({
        deviceId: updated.id,
        status: updated.lastStatus,
        latencyMs: updated.lastLatencyMs,
        message: `Sumber daya UPS: ${updated.upsOutputSource ?? 'Tidak diketahui'}`,
        isTransition: true,
      });
    }
    await notifyUpsPowerTransition(prevDevice, updated);
  }

  if (outcome.routerRestarted) {
    await db.insert(deviceLogs).values({
      deviceId: updated.id,
      status: updated.lastStatus,
      latencyMs: updated.lastLatencyMs,
      message: `Router restart — sysUpTime turun dari ${outcome.prevUptimeLabel ?? '-'} menjadi ${outcome.sysUptime ?? '-'}`,
      isTransition: true,
    });
    if (settings.alertOnRestart) {
      await sendTelegramNotification(
        buildTelegramAlertMessage({
          title: 'ROUTER RESTART',
          name: updated.name,
          ip: updated.ipAddress,
          location: updated.location,
          statusLabel: 'Router restart',
          causeEstimate: 'Perangkat',
          extraLines: [
            `Uptime Sebelumnya: ${outcome.prevUptimeLabel ?? '-'}`,
            `Uptime Sekarang: ${outcome.sysUptime ?? '-'}`,
          ],
        }),
        'warning',
      );
    }
  }

  if (isTransition && prevDevice.category !== 'ups') {
    if (updated.lastStatus === 'unreachable' && settings.alertOnDown) {
      await sendTelegramNotification(
        buildTelegramAlertMessage({
          title: 'ALERT KETERJANGKAUAN',
          name: updated.name,
          ip: updated.ipAddress,
          location: updated.location,
          statusLabel: 'Tidak terjangkau',
          causeEstimate: 'Perangkat',
        }),
        'critical',
      );
    } else if (
      isReachableStatus(updated.lastStatus) &&
      isUnreachableStatus(prevDevice.lastStatus) &&
      settings.alertOnRecovery
    ) {
      const downDurationSec = prevDevice.downSince
        ? Math.max(0, Math.floor((Date.now() - new Date(prevDevice.downSince).getTime()) / 1000))
        : 0;
      await sendTelegramNotification(
        buildTelegramAlertMessage({
          title: 'PEMULIHAN JARINGAN',
          name: updated.name,
          ip: updated.ipAddress,
          location: updated.location,
          statusLabel: 'Terjangkau kembali',
          causeEstimate: 'Perangkat',
          extraLines: [
            `Lama Terputus: ${formatDurationId(downDurationSec)}`,
            `Latensi: ${updated.lastLatencyMs ?? '-'} ms`,
          ],
        }),
        'info',
      );
    }
  }

  if (updated.category === 'ups') {
    try {
      await collectSingleUpsTelemetry(updated, outcome);
    } catch (err) {
      console.error(`UPS telemetry collection error for UPS ${updated.id}:`, err);
    }
  }

  return updated;
}

export async function runFullPollCycle(): Promise<{
  checked: number;
  durationMs: number;
  transitions: number;
  monitorDisconnected: boolean;
}> {
  if (runtimeState.isPolling) {
    return {
      checked: 0,
      durationMs: 0,
      transitions: 0,
      monitorDisconnected: runtimeState.monitorDisconnected,
    };
  }

  runtimeState.isPolling = true;
  const startedAt = new Date();
  runtimeState.lastPollStartedAt = startedAt.toISOString();

  try {
    const settings = await getOrCreateTelegramSettings();
    const refGuard = await isMonitorDisconnected(settings);
    if (refGuard.disconnected) {
      runtimeState.monitorDisconnected = true;
      runtimeState.monitorDisconnectReason = refGuard.reason;
      const finishedAt = new Date();
      runtimeState.lastPollFinishedAt = finishedAt.toISOString();
      runtimeState.lastPollDurationMs = finishedAt.getTime() - startedAt.getTime();
      runtimeState.nextPollAt = new Date(
        finishedAt.getTime() + runtimeState.pollIntervalSec * 1000,
      ).toISOString();
      return {
        checked: 0,
        durationMs: runtimeState.lastPollDurationMs,
        transitions: 0,
        monitorDisconnected: true,
      };
    }

    runtimeState.monitorDisconnected = false;
    runtimeState.monitorDisconnectReason = null;

    const allDevices = await db.select().from(devices);
    const sharedUpsIcmp = new Map<string, Promise<IcmpOutcome>>();
    for (const device of allDevices) {
      if (
        device.category === 'ups' &&
        device.probeMode !== 'simulation' &&
        !sharedUpsIcmp.has(device.ipAddress)
      ) {
        sharedUpsIcmp.set(device.ipAddress, probeIcmp(device.ipAddress));
      }
    }

    const evalResults = await runWithConcurrency(allDevices, 25, async (device) => {
      const outcome = await probeSingleDevice(
        device,
        device.category === 'ups' ? sharedUpsIcmp.get(device.ipAddress) : undefined,
      );
      return { prev: device, outcome };
    });

    // Detect location_down: minimal 2 devices OR all (>=2) devices in the same non-empty location unreachable together
    const byLocation = new Map<string, Array<{ prev: typeof devices.$inferSelect; outcome: EvaluatedDeviceOutcome }>>();
    for (const item of evalResults) {
      if (item.prev.category === 'ups') continue;
      const locKey = item.prev.location.trim().toLowerCase();
      if (!locKey) continue;
      const group = byLocation.get(locKey) ?? [];
      group.push(item);
      byLocation.set(locKey, group);
    }

    const downLocationKeys = new Set<string>();
    for (const [locKey, items] of byLocation.entries()) {
      const unreachableItems = items.filter((i) => i.outcome.nextStatus === 'unreachable');
      if (unreachableItems.length >= 2 || (items.length >= 2 && unreachableItems.length === items.length)) {
        downLocationKeys.add(locKey);
        for (const item of unreachableItems) {
          item.outcome.nextStatus = 'location_down';
          item.outcome.error = `Lokasi terputus (${unreachableItems.length}/${items.length} perangkat gagal bersamaan)`;
        }
      }
    }

    let transitions = 0;
    const locationAlertMap = new Map<
      string,
      { displayLocation: string; totalInLoc: number; newlyDown: Array<typeof devices.$inferSelect> }
    >();

    for (const { prev, outcome } of evalResults) {
      const [updated] = await db
        .update(devices)
        .set({
          lastStatus: outcome.nextStatus,
          lastLatencyMs: outcome.latencyMs,
          identityVerified: outcome.identityVerified,
          consecutiveFailures: outcome.consecutiveFailures,
          downSince: outcome.downSince,
          snmpStatus: outcome.snmpStatus,
          snmpError: outcome.snmpError,
          sysUptime: outcome.sysUptime,
          sysUptimeSeconds: outcome.sysUptimeSeconds,
          sysName: outcome.sysName,
          ...getUpsTelemetryUpdate(prev, outcome),
          lastError: outcome.error,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(devices.id, prev.id))
        .returning();

      if (!updated) {
        // Device was deleted during this poll cycle; skip the remaining work.
        continue;
      }

      const isTransition = prev.lastStatus !== 'unknown' && prev.lastStatus !== updated.lastStatus;

      const cycleStatusMessage =
        outcome.error ??
        `Status: ${updated.lastStatus}${updated.lastLatencyMs !== null ? ` (${updated.lastLatencyMs} ms)` : ''}`;

      if (isTransition || prev.lastStatus === 'unknown') {
        await db.insert(deviceLogs).values({
          deviceId: updated.id,
          status: updated.lastStatus,
          latencyMs: updated.lastLatencyMs,
          message: cycleStatusMessage,
          isTransition,
        });
      }

      await recordUpDownTransitionIfNeeded(
        prev,
        updated,
        cycleStatusMessage,
        updated.lastCheckedAt ?? new Date(),
      );

      await recordSnmpTransitionIfNeeded(
        updated,
        outcome,
        updated.lastCheckedAt ?? new Date(),
      );
      await retryUndeliveredSnmpNotificationIfNeeded(updated, settings);

      if (
        prev.category === 'router' &&
        outcome.snmpError &&
        prev.snmpError !== outcome.snmpError
      ) {
        await db.insert(deviceLogs).values({
          deviceId: updated.id,
          status: updated.lastStatus,
          latencyMs: updated.lastLatencyMs,
          message: `SNMP Router Error (${outcome.snmpStatus}): ${outcome.snmpError}`,
          isTransition: false,
        });
      }

      if (
        prev.category === 'ups' &&
        outcome.snmpError &&
        prev.snmpError !== outcome.snmpError
      ) {
        await db.insert(deviceLogs).values({
          deviceId: updated.id,
          status: updated.lastStatus,
          latencyMs: updated.lastLatencyMs,
          message: `SNMP UPS Error (${outcome.snmpStatus}): ${outcome.snmpError}`,
          isTransition: false,
        });
      }

      if (prev.category === 'ups' && prev.upsOutputSource !== updated.upsOutputSource) {
        await db.insert(deviceLogs).values({
          deviceId: updated.id,
          status: updated.lastStatus,
          latencyMs: updated.lastLatencyMs,
          message: `Sumber daya UPS: ${updated.upsOutputSource ?? 'Tidak diketahui'}`,
          isTransition: true,
        });
      }

      if (outcome.routerRestarted) {
        await db.insert(deviceLogs).values({
          deviceId: updated.id,
          status: updated.lastStatus,
          latencyMs: updated.lastLatencyMs,
          message: `Router restart — sysUpTime turun dari ${outcome.prevUptimeLabel ?? '-'} menjadi ${outcome.sysUptime ?? '-'}`,
          isTransition: true,
        });
        if (settings.alertOnRestart) {
          await sendTelegramNotification(
            buildTelegramAlertMessage({
              title: 'ROUTER RESTART',
              name: updated.name,
              ip: updated.ipAddress,
              location: updated.location,
              statusLabel: 'Router restart',
              causeEstimate: 'Perangkat',
              extraLines: [
                `Uptime Sebelumnya: ${outcome.prevUptimeLabel ?? '-'}`,
                `Uptime Sekarang: ${outcome.sysUptime ?? '-'}`,
              ],
            }),
            'warning',
          );
        }
      }

      if (prev.category === 'ups') {
        await notifyUpsPowerTransition(prev, updated);
        if (isTransition) transitions++;
        continue;
      }

      if (!isTransition) continue;
      transitions++;

      if (updated.lastStatus === 'location_down') {
        const locKey = updated.location.trim().toLowerCase();
        const existingGroup = locationAlertMap.get(locKey) ?? {
          displayLocation: updated.location.trim(),
          totalInLoc: byLocation.get(locKey)?.length ?? 0,
          newlyDown: [],
        };
        if (!isUnreachableStatus(prev.lastStatus)) {
          existingGroup.newlyDown.push(updated);
        }
        locationAlertMap.set(locKey, existingGroup);
      } else if (updated.lastStatus === 'unreachable' && settings.alertOnDown) {
        await sendTelegramNotification(
          buildTelegramAlertMessage({
            title: 'ALERT KETERJANGKAUAN',
            name: updated.name,
            ip: updated.ipAddress,
            location: updated.location,
            statusLabel: 'Tidak terjangkau',
            causeEstimate: 'Perangkat',
          }),
          'critical',
        );
      } else if (
        isReachableStatus(updated.lastStatus) &&
        isUnreachableStatus(prev.lastStatus) &&
        settings.alertOnRecovery
      ) {
        const downSec = prev.downSince
          ? Math.max(0, Math.floor((Date.now() - new Date(prev.downSince).getTime()) / 1000))
          : 0;
        await sendTelegramNotification(
          buildTelegramAlertMessage({
            title: 'PEMULIHAN JARINGAN',
            name: updated.name,
            ip: updated.ipAddress,
            location: updated.location,
            statusLabel: 'Terjangkau kembali',
            causeEstimate: 'Perangkat',
            extraLines: [
              `Lama Terputus: ${formatDurationId(downSec)}`,
              `Latensi: ${updated.lastLatencyMs ?? '-'} ms`,
            ],
          }),
          'info',
        );
      }
    }

    // Send one concise summary Telegram alert per newly down location
    if (settings.alertOnDown) {
      for (const [, locInfo] of locationAlertMap.entries()) {
        if (locInfo.newlyDown.length === 0) continue;
        const preview = locInfo.newlyDown
          .slice(0, 6)
          .map((d) => `- ${d.name} (${d.ipAddress})`)
          .join('\n');
        await sendTelegramNotification(
          [
            `[LOKASI TERPUTUS]`,
            `Nama: ${locInfo.newlyDown.length} Perangkat di ${locInfo.displayLocation}`,
            `IP: ${locInfo.newlyDown[0]?.ipAddress ?? '-'} (+${Math.max(0, locInfo.newlyDown.length - 1)} lainnya)`,
            `Lokasi: ${locInfo.displayLocation}`,
            `Status: Lokasi terputus`,
            `Perkiraan Penyebab: Lokasi`,
            `Daftar terdampak (${locInfo.newlyDown.length}/${locInfo.totalInLoc}):`,
            preview,
            `Waktu: ${formatWibTime()}`,
          ].join('\n'),
          'critical',
        );
      }
    }

    const upsItems = evalResults
      .filter(({ prev }) => prev.category === 'ups')
      .map(({ prev, outcome }) => ({
        device: {
          ...prev,
          lastStatus: outcome.nextStatus,
          snmpStatus: outcome.snmpStatus,
        },
        outcome,
      }));

    if (upsItems.length > 0) {
      await runWithConcurrency(upsItems, 10, async ({ device, outcome }) => {
        await collectSingleUpsTelemetry(device, outcome);
      }).catch((err) => {
        console.error('UPS telemetry cycle warning:', err);
      });
      await pruneOldUpsTelemetrySamples().catch((err) => {
        console.error('UPS telemetry pruning warning:', err);
      });
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    runtimeState.lastPollFinishedAt = finishedAt.toISOString();
    runtimeState.lastPollDurationMs = durationMs;
    runtimeState.lastCycleCount = allDevices.length;
    runtimeState.nextPollAt = new Date(
      finishedAt.getTime() + runtimeState.pollIntervalSec * 1000,
    ).toISOString();

    return {
      checked: allDevices.length,
      durationMs,
      transitions,
      monitorDisconnected: false,
    };
  } finally {
    runtimeState.isPolling = false;
  }
}

export function startMonitorScheduler() {
  if (pollTimer) return;
  const now = Date.now();
  runtimeState.nextPollAt = new Date(now + 60_000).toISOString();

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

export function classifyUpDownEvent(status: string): 'UP' | 'DOWN' | null {
  if (isUnreachableStatus(status)) return 'DOWN';
  if (isReachableStatus(status)) return 'UP';
  return null;
}

export async function recordUpDownTransitionIfNeeded(
  prevDevice: typeof devices.$inferSelect,
  updatedDevice: typeof devices.$inferSelect,
  message: string,
  occurredAt: Date = new Date(),
): Promise<void> {
  const nextKind = classifyUpDownEvent(updatedDevice.lastStatus);
  if (!nextKind) return;

  const prevKind = classifyUpDownEvent(prevDevice.lastStatus);
  if (prevKind === nextKind) return;

  try {
    const latestRows = await db
      .select()
      .from(updownEvents)
      .where(
        and(
          eq(updownEvents.deviceId, updatedDevice.id),
          inArray(updownEvents.eventType, ['UP', 'DOWN']),
        ),
      )
      .orderBy(desc(updownEvents.occurredAt), desc(updownEvents.id))
      .limit(1);

    const latest = latestRows[0];
    if (latest && latest.eventType === nextKind) {
      return;
    }

    let durationSeconds: number | null = null;
    if (nextKind === 'UP' && latest?.eventType === 'DOWN') {
      const downStartMs = prevDevice.downSince
        ? Math.min(new Date(prevDevice.downSince).getTime(), new Date(latest.occurredAt).getTime())
        : new Date(latest.occurredAt).getTime();
      durationSeconds = Math.max(0, Math.floor((occurredAt.getTime() - downStartMs) / 1000));
    } else if (nextKind === 'DOWN' && latest?.eventType === 'UP') {
      durationSeconds = Math.max(
        0,
        Math.floor((occurredAt.getTime() - new Date(latest.occurredAt).getTime()) / 1000),
      );
    }

    await db.insert(updownEvents).values({
      deviceId: updatedDevice.id,
      host: updatedDevice.ipAddress,
      deviceName: updatedDevice.name,
      location: updatedDevice.location ?? '',
      eventType: nextKind,
      rawStatus: updatedDevice.lastStatus,
      durationSeconds,
      message: message.slice(0, 500),
      occurredAt,
    });
  } catch (err) {
    console.error(`Failed to record UP/DOWN event for device ${updatedDevice.id}:`, err);
  }
}

export function classifySnmpEvent(
  snmpStatus: string,
): 'SNMP_UP' | 'SNMP_DOWN' | null {
  if (snmpStatus === 'timeout') return 'SNMP_DOWN';
  if (snmpStatus === 'ok') return 'SNMP_UP';
  return null;
}

export interface SnmpTransitionRecorded {
  eventType: 'SNMP_UP' | 'SNMP_DOWN';
  durationSeconds: number | null;
  snmpStatus: SnmpStatus;
  snmpError: string | null;
}

// SNMP is tracked as a separate signal from device reachability. An
// SNMP_DOWN is only recorded while the device itself is still reachable;
// when the whole device is unreachable, the reachability DOWN event
// already covers the outage and a second SNMP event would be noise.
export async function recordSnmpTransitionIfNeeded(
  updatedDevice: typeof devices.$inferSelect,
  outcome: { snmpStatus: SnmpStatus; snmpError: string | null },
  occurredAt: Date = new Date(),
): Promise<SnmpTransitionRecorded | null> {
  const nextKind = classifySnmpEvent(outcome.snmpStatus);
  if (!nextKind) return null;
  if (nextKind === 'SNMP_DOWN' && !isReachableStatus(updatedDevice.lastStatus)) {
    return null;
  }

  try {
    const latestRows = await db
      .select()
      .from(updownEvents)
      .where(
        and(
          eq(updownEvents.deviceId, updatedDevice.id),
          inArray(updownEvents.eventType, ['SNMP_UP', 'SNMP_DOWN']),
        ),
      )
      .orderBy(desc(updownEvents.occurredAt), desc(updownEvents.id))
      .limit(1);

    const latest = latestRows[0];
    if (latest?.eventType === nextKind) return null;
    // Recovery is only meaningful after a recorded SNMP_DOWN.
    if (nextKind === 'SNMP_UP' && latest?.eventType !== 'SNMP_DOWN') return null;

    const durationSeconds = latest
      ? Math.max(0, Math.floor((occurredAt.getTime() - new Date(latest.occurredAt).getTime()) / 1000))
      : null;

    await db.insert(updownEvents).values({
      deviceId: updatedDevice.id,
      host: updatedDevice.ipAddress,
      deviceName: updatedDevice.name,
      location: updatedDevice.location ?? '',
      eventType: nextKind,
      rawStatus: outcome.snmpStatus,
      durationSeconds,
      message:
        nextKind === 'SNMP_DOWN'
          ? `SNMP timeout — perangkat tidak merespons SNMP UDP: ${outcome.snmpError ?? 'tidak ada respons SNMP'}`
          : 'SNMP pulih — perangkat kembali merespons SNMP',
      occurredAt,
    });

    return {
      eventType: nextKind,
      durationSeconds,
      snmpStatus: outcome.snmpStatus,
      snmpError: outcome.snmpError,
    };
  } catch (err) {
    console.error(`Failed to record SNMP UP/DOWN event for device ${updatedDevice.id}:`, err);
    return null;
  }
}

async function notifySnmpTransitionIfNeeded(
  updatedDevice: typeof devices.$inferSelect,
  transition: SnmpTransitionRecorded | null,
  settings: typeof telegramSettings.$inferSelect,
): Promise<void> {
  if (!transition) return;
  // Legacy rows created before alertOnSnmp existed read as undefined here;
  // treat anything except an explicit false as enabled.
  if (settings.alertOnSnmp === false) return;

  if (transition.eventType === 'SNMP_DOWN') {
    await sendTelegramNotification(
      buildTelegramAlertMessage({
        title: 'SNMP DOWN / TIMEOUT',
        name: updatedDevice.name,
        // Include the SNMP port: several devices may share one IP (e.g. UPS
        // units on different ports), and the IP line is used to correlate
        // retries with their event.
        ip: `${updatedDevice.ipAddress}:${updatedDevice.snmpPort}`,
        location: updatedDevice.location,
        statusLabel: 'SNMP timeout (perangkat terjangkau, SNMP tidak merespons)',
        causeEstimate: 'Perangkat',
        extraLines: [
          `Detail SNMP: ${transition.snmpError ?? 'Timeout — perangkat tidak merespons SNMP UDP'}`,
          `Status Perangkat: ${updatedDevice.lastStatus}`,
        ],
      }),
      'warning',
    );
    return;
  }

  await sendTelegramNotification(
    buildTelegramAlertMessage({
      title: 'SNMP PULIH',
      name: updatedDevice.name,
      ip: `${updatedDevice.ipAddress}:${updatedDevice.snmpPort}`,
      location: updatedDevice.location,
      statusLabel: 'SNMP kembali merespons',
      causeEstimate: 'Perangkat',
      extraLines: [
        `Lama SNMP Down: ${formatDurationId(transition.durationSeconds ?? 0)}`,
        `Status Perangkat: ${updatedDevice.lastStatus}`,
      ],
    }),
    'info',
  );
}

const SNMP_ALERT_RETRY_MIN_MS = 5 * 60_000;

// A transition alert is attempted once when the SNMP event is recorded. If
// that delivery fails (e.g. a transient network error), retry on later
// polls until a delivered alert exists for the latest SNMP event — at most
// once every five minutes, and never while Telegram is not configured.
async function retryUndeliveredSnmpNotificationIfNeeded(
  updatedDevice: typeof devices.$inferSelect,
  settings: typeof telegramSettings.$inferSelect,
): Promise<void> {
  if (settings.alertOnSnmp === false) return;

  const kind = classifySnmpEvent(updatedDevice.snmpStatus);
  if (!kind) return;
  if (kind === 'SNMP_DOWN' && !isReachableStatus(updatedDevice.lastStatus)) return;

  try {
    const latestRows = await db
      .select()
      .from(updownEvents)
      .where(
        and(
          eq(updownEvents.deviceId, updatedDevice.id),
          inArray(updownEvents.eventType, ['SNMP_UP', 'SNMP_DOWN']),
        ),
      )
      .orderBy(desc(updownEvents.occurredAt), desc(updownEvents.id))
      .limit(1);
    const latestEvent = latestRows[0];
    if (!latestEvent || latestEvent.eventType !== kind) return;

    const title = kind === 'SNMP_DOWN' ? '[SNMP DOWN / TIMEOUT]' : '[SNMP PULIH]';
    const attempts = await db
      .select()
      .from(alertLogs)
      .where(
        and(
          eq(alertLogs.channel, 'telegram'),
          ilike(alertLogs.message, `%${title}%`),
          // Anchor to the whole IP:port line: a plain "%IP: 10.0.0.1%" pattern
          // would also match 10.0.0.15, and the port keeps devices that share
          // one IP (multiple UPS) apart.
          ilike(alertLogs.message, `%IP: ${updatedDevice.ipAddress}:${updatedDevice.snmpPort}\n%`),
        ),
      )
      .orderBy(desc(alertLogs.createdAt), desc(alertLogs.id))
      .limit(1);
    const latestAttempt = attempts[0];
    const eventMs = new Date(latestEvent.occurredAt).getTime();
    const attemptMs = latestAttempt ? new Date(latestAttempt.createdAt).getTime() : null;
    const attemptForThisEvent = latestAttempt != null && attemptMs !== null && attemptMs >= eventMs;

    if (attemptForThisEvent && latestAttempt.delivered) return;
    if (attemptForThisEvent) {
      const configReady =
        settings.enabled &&
        Boolean(process.env['TELEGRAM_BOT_TOKEN']?.trim()) &&
        Boolean(getEffectiveTelegramChatId(settings).chatId);
      if (!configReady) return;
      if (attemptMs !== null && Date.now() - attemptMs < SNMP_ALERT_RETRY_MIN_MS) return;
    }

    await notifySnmpTransitionIfNeeded(
      updatedDevice,
      {
        eventType: kind,
        durationSeconds: latestEvent.durationSeconds ?? null,
        snmpStatus: updatedDevice.snmpStatus as SnmpStatus,
        snmpError: updatedDevice.snmpError,
      },
      settings,
    );
  } catch (err) {
    console.error(
      `Failed to retry SNMP notification for device ${updatedDevice.id}:`,
      err,
    );
  }
}

export async function backfillUpDownEventsIfEmpty(): Promise<void> {
  const existing = await db.select({ id: updownEvents.id }).from(updownEvents).limit(1);
  if (existing.length > 0) return;

  const allDevs = await db.select().from(devices);
  if (allDevs.length === 0) return;
  const devMap = new Map(allDevs.map((d) => [d.id, d]));

  const logs = await db
    .select()
    .from(deviceLogs)
    .orderBy(asc(deviceLogs.checkedAt), asc(deviceLogs.id));

  const lastByDevice = new Map<
    number,
    { eventType: 'UP' | 'DOWN'; occurredAt: Date }
  >();
  const rowsToInsert: Array<typeof updownEvents.$inferInsert> = [];

  for (const log of logs) {
    const dev = devMap.get(log.deviceId);
    if (!dev) continue;
    const kind = classifyUpDownEvent(log.status);
    if (!kind) continue;

    const prev = lastByDevice.get(log.deviceId);
    if (prev && prev.eventType === kind) continue;

    const occurredAt = new Date(log.checkedAt);
    const durationSeconds = prev
      ? Math.max(0, Math.floor((occurredAt.getTime() - prev.occurredAt.getTime()) / 1000))
      : null;

    rowsToInsert.push({
      deviceId: dev.id,
      host: dev.ipAddress,
      deviceName: dev.name,
      location: dev.location ?? '',
      eventType: kind,
      rawStatus: log.status,
      durationSeconds,
      message: log.message ?? '',
      occurredAt,
    });

    lastByDevice.set(log.deviceId, { eventType: kind, occurredAt });
  }

  for (const dev of allDevs) {
    const occurredAt = dev.lastCheckedAt ? new Date(dev.lastCheckedAt) : new Date();

    if (
      classifySnmpEvent(dev.snmpStatus) === 'SNMP_DOWN' &&
      isReachableStatus(dev.lastStatus)
    ) {
      rowsToInsert.push({
        deviceId: dev.id,
        host: dev.ipAddress,
        deviceName: dev.name,
        location: dev.location ?? '',
        eventType: 'SNMP_DOWN',
        rawStatus: dev.snmpStatus,
        durationSeconds: null,
        message: `SNMP timeout — perangkat tidak merespons SNMP UDP: ${dev.snmpError ?? 'tidak ada respons SNMP'}`,
        occurredAt,
      });
    }

    const currentKind = classifyUpDownEvent(dev.lastStatus);
    if (!currentKind) continue;
    const prev = lastByDevice.get(dev.id);
    if (prev && prev.eventType === currentKind) continue;
    const durationSeconds = prev
      ? Math.max(0, Math.floor((occurredAt.getTime() - prev.occurredAt.getTime()) / 1000))
      : null;
    rowsToInsert.push({
      deviceId: dev.id,
      host: dev.ipAddress,
      deviceName: dev.name,
      location: dev.location ?? '',
      eventType: currentKind,
      rawStatus: dev.lastStatus,
      durationSeconds,
      message: dev.lastError ?? `Status: ${dev.lastStatus}`,
      occurredAt,
    });
  }

  if (rowsToInsert.length > 0) {
    for (let i = 0; i < rowsToInsert.length; i += 200) {
      await db.insert(updownEvents).values(rowsToInsert.slice(i, i + 200));
    }
  }
}

