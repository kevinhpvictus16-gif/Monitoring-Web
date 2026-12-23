import { and, asc, eq, gte, lt, lte } from 'drizzle-orm';
import snmp from 'net-snmp';
import { db } from '../db/index.ts';
import { devices, routerInterfaces, routerTrafficSamples } from '../db/schema.ts';
import { decryptSecret } from '../lib/crypto.ts';
import {
  computePercentile95,
  formatIfDisplayLabel,
  isReachableStatus,
  type CounterWidth,
  type RouterInterface,
  type TrafficInterfaceSeries,
  type TrafficInterfaceStats,
  type TrafficSamplePoint,
} from '../types/monitoring.ts';
import { validateTargetIpv4 } from './monitorEngine.ts';

const OID_SYS_UPTIME = '1.3.6.1.2.1.1.3.0';
const OID_IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
const OID_IF_TYPE = '1.3.6.1.2.1.2.2.1.3';
const OID_IF_SPEED = '1.3.6.1.2.1.2.2.1.5';
const OID_IF_OPER_STATUS = '1.3.6.1.2.1.2.2.1.8';
const OID_IF_IN_OCTETS = '1.3.6.1.2.1.2.2.1.10';
const OID_IF_IN_ERRORS = '1.3.6.1.2.1.2.2.1.14';
const OID_IF_OUT_OCTETS = '1.3.6.1.2.1.2.2.1.16';
const OID_IF_OUT_ERRORS = '1.3.6.1.2.1.2.2.1.20';

const OID_IF_NAME = '1.3.6.1.2.1.31.1.1.1.1';
const OID_IF_HC_IN_OCTETS = '1.3.6.1.2.1.31.1.1.1.6';
const OID_IF_HC_OUT_OCTETS = '1.3.6.1.2.1.31.1.1.1.10';
const OID_IF_HIGH_SPEED = '1.3.6.1.2.1.31.1.1.1.15';
const OID_IF_ALIAS = '1.3.6.1.2.1.31.1.1.1.18';

const COUNTER32_MAX = 4294967296n;
const RETENTION_DAYS = 30;
export const TRAFFIC_MIN_INTERVAL_SEC = 5;
export const TRAFFIC_MAX_INTERVAL_SEC = 120;
const GAP_THRESHOLD_MS = TRAFFIC_MAX_INTERVAL_SEC * 1000; // > 120 seconds triggers a gap
const MAX_IF_WALK = 256;
const MAX_SERIES_POINTS = 1500;

let lastPrunedAt = 0;
let routerTrafficTimer: NodeJS.Timeout | null = null;
let isRouterTrafficPolling = false;
const simRouterSeedLocks = new Map<number, Promise<RouterInterface[]>>();

function getSimInterfaceSeed(deviceId: number, ifIndex: number): number {
  return ifIndex === 1 ? deviceId * 17 + 3 : deviceId * 29 + (ifIndex - 1) * 11;
}

function normalizeCounterWidth(value: string | null | undefined): CounterWidth | null {
  return value === '64bit' || value === '32bit' ? value : null;
}

export function getNextMinuteBoundaryMs(nowMs: number = Date.now(), minAheadMs = 0): number {
  let target = (Math.floor(nowMs / 60_000) + 1) * 60_000;
  if (minAheadMs > 0 && target - nowMs < minAheadMs) {
    target += 60_000;
  }
  return target;
}

function mapIfOperStatus(
  operRaw: number | null,
  fallback: string | null | undefined,
  allowFallbackWhenNull: boolean,
): 'up' | 'down' | 'unknown' {
  if (operRaw === 1) return 'up';
  if (operRaw === 2 || operRaw === 5 || operRaw === 6 || operRaw === 7) return 'down';
  if (operRaw === null && allowFallbackWhenNull) {
    return fallback === 'up' || fallback === 'down' ? fallback : 'unknown';
  }
  return 'unknown';
}

function parseSnmpString(val: unknown): string {
  if (val === undefined || val === null) return '';
  return (Buffer.isBuffer(val) ? val.toString('utf8') : String(val))
    .replace(/\0/g, '')
    .trim();
}

function parseSnmpNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'bigint') return Number(val);
  const text = parseSnmpString(val);
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseSnmpCounterBigInt(val: unknown): bigint | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'bigint') return val >= 0n ? val : null;
  if (Buffer.isBuffer(val)) {
    if (val.length === 0) return null;
    let acc = 0n;
    for (const byte of val) {
      acc = (acc << 8n) + BigInt(byte);
    }
    return acc;
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 0) return null;
    return BigInt(Math.trunc(val));
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d+$/.test(trimmed)) {
      return BigInt(trimmed);
    }
  }
  return null;
}

export function computeCounterDelta(
  prev: bigint,
  curr: bigint,
  is32BitFallback: boolean,
  restarted: boolean,
): bigint | null {
  if (restarted) return null;
  if (curr >= prev) return curr - prev;
  if (is32BitFallback && prev < COUNTER32_MAX && curr < COUNTER32_MAX) {
    const wrapped = COUNTER32_MAX - prev + curr;
    return wrapped < COUNTER32_MAX ? wrapped : null;
  }
  return null;
}

export interface CounterSampleCalcInput {
  prevSampledAtMs: number | null;
  readAtMs: number;
  prevInOctets: bigint | null;
  prevOutOctets: bigint | null;
  currInOctets: bigint | null;
  currOutOctets: bigint | null;
  used32BitIn: boolean;
  used32BitOut: boolean;
  prevCounterWidth: CounterWidth | null;
  counterWidth: CounterWidth;
  prevSysUptimeSec: number | null;
  currSysUptimeSec: number | null;
  speedMbps: number | null;
  prevInErrors: bigint | null;
  currInErrors: bigint | null;
  prevOutErrors: bigint | null;
  currOutErrors: bigint | null;
}

export interface CounterSampleCalcResult {
  kind:
    | 'missing_counters'
    | 'baseline'
    | 'too_short'
    | 'gap'
    | 'width_changed'
    | 'restarted'
    | 'valid';
  inBps: number | null;
  outBps: number | null;
  inBytes: number | null;
  outBytes: number | null;
  inErrors: number | null;
  outErrors: number | null;
  intervalSec: number | null;
  counterWidth: CounterWidth;
  shouldInsertSample: boolean;
  shouldResetBaselineOnly: boolean;
  skipBaselineUpdate: boolean;
}

export function calculateInterfaceTrafficSample(
  input: CounterSampleCalcInput,
): CounterSampleCalcResult {
  const {
    prevSampledAtMs,
    readAtMs,
    prevInOctets,
    prevOutOctets,
    currInOctets,
    currOutOctets,
    used32BitIn,
    used32BitOut,
    prevCounterWidth,
    counterWidth,
    prevSysUptimeSec,
    currSysUptimeSec,
    speedMbps,
    prevInErrors,
    currInErrors,
    prevOutErrors,
    currOutErrors,
  } = input;

  if (currInOctets === null || currOutOctets === null) {
    return {
      kind: 'missing_counters',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: null,
      counterWidth,
      shouldInsertSample: true,
      shouldResetBaselineOnly: true,
      skipBaselineUpdate: false,
    };
  }

  if (
    prevSampledAtMs === null ||
    prevInOctets === null ||
    prevOutOctets === null
  ) {
    return {
      kind: 'baseline',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: null,
      counterWidth,
      shouldInsertSample: false,
      shouldResetBaselineOnly: false,
      skipBaselineUpdate: false,
    };
  }

  const dtSec = (readAtMs - prevSampledAtMs) / 1000;
  const roundedIntervalSec =
    Number.isFinite(dtSec) && dtSec >= 0 ? Math.round(dtSec * 100) / 100 : null;

  if (!Number.isFinite(dtSec) || dtSec < TRAFFIC_MIN_INTERVAL_SEC) {
    return {
      kind: 'too_short',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: roundedIntervalSec,
      counterWidth,
      shouldInsertSample: false,
      shouldResetBaselineOnly: false,
      skipBaselineUpdate: true,
    };
  }

  if (dtSec > TRAFFIC_MAX_INTERVAL_SEC) {
    return {
      kind: 'gap',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: roundedIntervalSec,
      counterWidth,
      shouldInsertSample: true,
      shouldResetBaselineOnly: false,
      skipBaselineUpdate: false,
    };
  }

  if (prevCounterWidth !== null && prevCounterWidth !== counterWidth) {
    return {
      kind: 'width_changed',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: roundedIntervalSec,
      counterWidth,
      shouldInsertSample: true,
      shouldResetBaselineOnly: false,
      skipBaselineUpdate: false,
    };
  }

  const uptimeDropped =
    currSysUptimeSec !== null &&
    prevSysUptimeSec !== null &&
    currSysUptimeSec + 5 < prevSysUptimeSec;

  const deltaIn = computeCounterDelta(
    prevInOctets,
    currInOctets,
    used32BitIn,
    uptimeDropped,
  );
  const deltaOut = computeCounterDelta(
    prevOutOctets,
    currOutOctets,
    used32BitOut,
    uptimeDropped,
  );

  if (uptimeDropped || (deltaIn === null && deltaOut === null)) {
    return {
      kind: 'restarted',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: roundedIntervalSec,
      counterWidth,
      shouldInsertSample: true,
      shouldResetBaselineOnly: false,
      skipBaselineUpdate: false,
    };
  }

  const speedCapBps =
    speedMbps && speedMbps > 0
      ? Math.max(10_000_000, speedMbps * 1_000_000 * 2)
      : 100_000_000_000;

  let computedInBps: number | null = null;
  let computedOutBps: number | null = null;
  let computedInBytes: number | null = null;
  let computedOutBytes: number | null = null;

  if (deltaIn !== null) {
    const rawInBytes = Number(deltaIn);
    const bps = (rawInBytes * 8) / dtSec;
    if (Number.isFinite(bps) && bps >= 0 && bps <= speedCapBps) {
      computedInBps = Math.round(bps * 100) / 100;
      computedInBytes = rawInBytes;
    }
  }
  if (deltaOut !== null) {
    const rawOutBytes = Number(deltaOut);
    const bps = (rawOutBytes * 8) / dtSec;
    if (Number.isFinite(bps) && bps >= 0 && bps <= speedCapBps) {
      computedOutBps = Math.round(bps * 100) / 100;
      computedOutBytes = rawOutBytes;
    }
  }

  if (computedInBps === null && computedOutBps === null) {
    return {
      kind: 'restarted',
      inBps: null,
      outBps: null,
      inBytes: null,
      outBytes: null,
      inErrors: null,
      outErrors: null,
      intervalSec: roundedIntervalSec,
      counterWidth,
      shouldInsertSample: true,
      shouldResetBaselineOnly: false,
      skipBaselineUpdate: false,
    };
  }

  let computedInErr = 0;
  let computedOutErr = 0;
  if (currInErrors !== null && prevInErrors !== null) {
    const dErr = computeCounterDelta(prevInErrors, currInErrors, true, uptimeDropped);
    if (dErr !== null) computedInErr = Number(dErr);
  }
  if (currOutErrors !== null && prevOutErrors !== null) {
    const dErr = computeCounterDelta(prevOutErrors, currOutErrors, true, uptimeDropped);
    if (dErr !== null) computedOutErr = Number(dErr);
  }

  return {
    kind: 'valid',
    inBps: computedInBps,
    outBps: computedOutBps,
    inBytes: computedInBytes,
    outBytes: computedOutBytes,
    inErrors: computedInErr,
    outErrors: computedOutErr,
    intervalSec: roundedIntervalSec,
    counterWidth,
    shouldInsertSample: true,
    shouldResetBaselineOnly: false,
    skipBaselineUpdate: false,
  };
}

function isLikelyPhysicalInterface(
  ifType: number,
  ifName: string,
  ifDescr: string,
): boolean {
  const combined = `${ifName} ${ifDescr}`.toLowerCase();
  if (
    /\b(lo|loopback|null|tunnel|tun|tap|gre|sit|ovpn|veth|docker|virtual)\b/.test(
      combined,
    ) ||
    /^(lo|br-|docker|wg|l2tp|pptp|sstp|pppoe)/i.test(ifName || ifDescr)
  ) {
    return false;
  }
  // 6=ethernetCsmacd, 7=iso8023, 62=fastEther, 69=fastEtherFX, 117=gigabitEthernet, 161=ieee8023adLag
  return [6, 7, 56, 62, 69, 117, 161].includes(ifType);
}

export function toPublicRouterInterface(
  row: typeof routerInterfaces.$inferSelect,
): RouterInterface {
  const operStatus =
    row.operStatus === 'up' || row.operStatus === 'down' ? row.operStatus : 'unknown';
  return {
    id: row.id,
    deviceId: row.deviceId,
    ifIndex: row.ifIndex,
    ifName: row.ifName ?? '',
    ifDescr: row.ifDescr ?? '',
    ifAlias: row.ifAlias ?? '',
    ifType: row.ifType ?? 6,
    operStatus,
    speedMbps: row.speedMbps ?? null,
    monitored: Boolean(row.monitored),
    lastInBps: row.lastInBps ?? null,
    lastOutBps: row.lastOutBps ?? null,
    lastSampledAt: row.lastSampledAt ? new Date(row.lastSampledAt).toISOString() : null,
    lastIntervalSec: row.lastIntervalSec ?? null,
    lastCounterWidth: normalizeCounterWidth(row.lastCounterWidth),
    displayLabel: formatIfDisplayLabel(row),
  };
}

function createTrafficSnmpSession(
  ip: string,
  community: string,
  version: string,
  port: number,
): snmp.Session {
  const verCode = version === '1' ? snmp.Version1 : snmp.Version2c;
  const session = snmp.createSession(ip, community, {
    port: port || 161,
    retries: 1,
    timeout: 3500,
    version: verCode,
  });
  let logged = false;
  session.on('error', (err) => {
    if (logged) return;
    logged = true;
    const typeName = err instanceof Error ? err.name : 'UnknownError';
    console.error(`SNMP traffic session failed for ${ip}:${port} (${typeName}).`);
  });
  return session;
}

async function subtreeMapByIndex(
  session: snmp.Session,
  prefix: string,
): Promise<Map<number, unknown>> {
  const result = new Map<number, unknown>();
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 6000);

    try {
      session.subtree(
        prefix,
        20,
        (varbinds) => {
          for (const vb of varbinds) {
            if (snmp.isVarbindError(vb)) continue;
            if (!vb.oid.startsWith(`${prefix}.`)) continue;
            const suffix = vb.oid.slice(prefix.length + 1);
            const idx = Number(suffix);
            if (Number.isInteger(idx) && idx > 0) {
              result.set(idx, vb.value);
              if (result.size >= MAX_IF_WALK) {
                finish();
                return true;
              }
            }
          }
          return false;
        },
        () => finish(),
      );
    } catch {
      finish();
    }
  });
  return result;
}

async function getOidsChunked(
  session: snmp.Session,
  oids: string[],
): Promise<{ values: Map<string, unknown>; readAt: Date }> {
  const out = new Map<string, unknown>();
  const chunkSize = 32;
  let capturedReadAt: Date | null = null;

  for (let i = 0; i < oids.length; i += chunkSize) {
    const chunk = oids.slice(i, i + chunkSize);
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 4000);

      try {
        session.get(chunk, (err, varbinds) => {
          // Capture timestamp right when SNMP counter response arrives
          capturedReadAt = new Date();
          if (!err && varbinds) {
            for (const vb of varbinds) {
              if (!snmp.isVarbindError(vb)) {
                out.set(vb.oid, vb.value);
              }
            }
          }
          finish();
        });
      } catch {
        finish();
      }
    });
  }
  return { values: out, readAt: capturedReadAt ?? new Date() };
}

function simWaveformBps(
  timestampMs: number,
  seedOffset: number,
  baseMbps: number,
  peakMbps: number,
  simState: string,
): { inBps: number | null; outBps: number | null; inErrors: number; outErrors: number } {
  if (simState === 'down') {
    return { inBps: null, outBps: null, inErrors: 0, outErrors: 0 };
  }

  const d = new Date(timestampMs);
  const wibHour = (d.getUTCHours() + 7) % 24;
  const minuteFrac = d.getUTCMinutes() / 60;
  const hourOfDay = wibHour + minuteFrac;

  let diurnal = 0.22;
  if (hourOfDay >= 7 && hourOfDay < 12) {
    diurnal = 0.45 + 0.35 * Math.sin(((hourOfDay - 7) / 5) * Math.PI);
  } else if (hourOfDay >= 12 && hourOfDay < 18) {
    diurnal = 0.52 + 0.4 * Math.sin(((hourOfDay - 12) / 6) * Math.PI);
  } else if (hourOfDay >= 18 && hourOfDay < 22) {
    diurnal = 0.36;
  }

  const tMin = Math.floor(timestampMs / 60_000);
  const waveA = 0.5 + 0.5 * Math.sin((tMin + seedOffset) * 0.14);
  const waveB = 0.5 + 0.5 * Math.cos((tMin * 1.7 + seedOffset) * 0.37);
  const burstWindow = (tMin + seedOffset) % 97 < 4 ? 1.65 : 1.0;

  if (simState === 'slow') {
    const utilIn = 620 + waveA * 180 + waveB * 110;
    const utilOut = 480 + waveB * 190;
    return {
      inBps: Math.round(utilIn * 1_000_000),
      outBps: Math.round(utilOut * 1_000_000),
      inErrors: waveB > 0.85 ? 2 : 0,
      outErrors: waveA > 0.9 ? 1 : 0,
    };
  }

  const inMbps = Math.min(
    peakMbps * 1.15,
    (baseMbps * 0.45 + (peakMbps - baseMbps) * diurnal * (0.45 + 0.55 * waveA)) *
      (burstWindow > 1 ? 1.35 : 1.0),
  );
  const outMbps = Math.min(
    peakMbps * 1.25,
    (baseMbps * 0.75 + (peakMbps - baseMbps) * diurnal * (0.5 + 0.75 * waveB)) *
      burstWindow,
  );

  return {
    inBps: Math.round(Math.max(0.2, inMbps) * 1_000_000),
    outBps: Math.round(Math.max(0.4, outMbps) * 1_000_000),
    inErrors: 0,
    outErrors: 0,
  };
}

async function upsertRouterInterfaceRecord(
  deviceId: number,
  ifIndex: number,
  fields: {
    ifName: string;
    ifDescr: string;
    ifAlias: string;
    ifType: number;
    operStatus: 'up' | 'down' | 'unknown';
    speedMbps: number | null;
    defaultMonitored: boolean;
  },
) {
  const existing = await db
    .select()
    .from(routerInterfaces)
    .where(
      and(
        eq(routerInterfaces.deviceId, deviceId),
        eq(routerInterfaces.ifIndex, ifIndex),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    const [updated] = await db
      .update(routerInterfaces)
      .set({
        ifName: fields.ifName,
        ifDescr: fields.ifDescr,
        ifAlias: fields.ifAlias,
        ifType: fields.ifType,
        operStatus: fields.operStatus,
        speedMbps: fields.speedMbps,
        updatedAt: new Date(),
      })
      .where(eq(routerInterfaces.id, existing[0].id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(routerInterfaces)
    .values({
      deviceId,
      ifIndex,
      ifName: fields.ifName,
      ifDescr: fields.ifDescr,
      ifAlias: fields.ifAlias,
      ifType: fields.ifType,
      operStatus: fields.operStatus,
      speedMbps: fields.speedMbps,
      monitored: fields.defaultMonitored,
      updatedAt: new Date(),
    })
    .returning();
  return created;
}

export async function ensureSimulatedRouterTraffic(
  device: typeof devices.$inferSelect,
): Promise<RouterInterface[]> {
  if (device.category !== 'router' || device.probeMode !== 'simulation') {
    return [];
  }

  const inFlight = simRouterSeedLocks.get(device.id);
  if (inFlight) return inFlight;

  const task = (async (): Promise<RouterInterface[]> => {
    const simInterfaces = [
      {
        ifIndex: 1,
        ifName: 'ether1-WAN',
        ifDescr: 'ether1-WAN',
        ifAlias: 'Uplink ISP Utama',
        ifType: 6,
        operStatus: (device.simState === 'down' ? 'down' : 'up') as 'up' | 'down',
        speedMbps: 1000,
        baseMbps: 12,
        peakMbps: 95,
        seedOffset: getSimInterfaceSeed(device.id, 1),
      },
      {
        ifIndex: 2,
        ifName: 'ether2-LAN',
        ifDescr: 'ether2-LAN',
        ifAlias: 'Distribusi Gedung Utama',
        ifType: 6,
        operStatus: (device.simState === 'down' ? 'down' : 'up') as 'up' | 'down',
        speedMbps: 1000,
        baseMbps: 8,
        peakMbps: 68,
        seedOffset: getSimInterfaceSeed(device.id, 2),
      },
    ];

    for (const simIf of simInterfaces) {
      await upsertRouterInterfaceRecord(device.id, simIf.ifIndex, {
        ifName: simIf.ifName,
        ifDescr: simIf.ifDescr,
        ifAlias: simIf.ifAlias,
        ifType: simIf.ifType,
        operStatus: simIf.operStatus,
        speedMbps: simIf.speedMbps,
        defaultMonitored: true,
      });
    }

    const existingSamples = await db
      .select({ id: routerTrafficSamples.id })
      .from(routerTrafficSamples)
      .where(eq(routerTrafficSamples.deviceId, device.id))
      .limit(1);

    if (existingSamples.length === 0) {
      const nowMs = Math.floor(Date.now() / 60_000) * 60_000;
      const totalMinutes = 24 * 60;
      const rowsToInsert: Array<typeof routerTrafficSamples.$inferInsert> = [];

      for (const simIf of simInterfaces) {
        let lastPoint: { inBps: number | null; outBps: number | null; ts: number } | null =
          null;
        for (let m = totalMinutes - 1; m >= 0; m--) {
          const ts = nowMs - m * 60_000;
          const inGap =
            device.simState === 'down' && m < 10
              ? true
              : m >= 655 && m <= 657;
          const point = inGap
            ? { inBps: null, outBps: null, inErrors: 0, outErrors: 0 }
            : simWaveformBps(
                ts,
                simIf.seedOffset,
                simIf.baseMbps,
                simIf.peakMbps,
                'normal',
              );

          rowsToInsert.push({
            deviceId: device.id,
            ifIndex: simIf.ifIndex,
            inBps: point.inBps,
            outBps: point.outBps,
            inErrors: point.inErrors,
            outErrors: point.outErrors,
            intervalSec: 60,
            inBytes: point.inBps !== null ? Math.round((point.inBps * 60) / 8) : null,
            outBytes: point.outBps !== null ? Math.round((point.outBps * 60) / 8) : null,
            counterWidth: '64bit',
            recordedAt: new Date(ts),
          });
          lastPoint = { inBps: point.inBps, outBps: point.outBps, ts };
        }

        if (lastPoint) {
          await db
            .update(routerInterfaces)
            .set({
              lastInBps: lastPoint.inBps,
              lastOutBps: lastPoint.outBps,
              lastIntervalSec: 60,
              lastCounterWidth: '64bit',
              lastSampledAt: new Date(lastPoint.ts),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(routerInterfaces.deviceId, device.id),
                eq(routerInterfaces.ifIndex, simIf.ifIndex),
              ),
            );
        }
      }

      const chunkSize = 400;
      for (let i = 0; i < rowsToInsert.length; i += chunkSize) {
        await db.insert(routerTrafficSamples).values(rowsToInsert.slice(i, i + chunkSize));
      }
    }

    const freshRows = await db
      .select()
      .from(routerInterfaces)
      .where(eq(routerInterfaces.deviceId, device.id))
      .orderBy(asc(routerInterfaces.ifIndex));
    return freshRows.map(toPublicRouterInterface);
  })().finally(() => {
    simRouterSeedLocks.delete(device.id);
  });

  simRouterSeedLocks.set(device.id, task);
  return task;
}

export async function discoverRouterInterfaces(
  device: typeof devices.$inferSelect,
): Promise<{
  interfaces: RouterInterface[];
  error: string | null;
}> {
  if (device.category !== 'router') {
    return { interfaces: [], error: 'Monitoring interface traffic hanya berlaku untuk Router.' };
  }

  if (device.probeMode === 'simulation') {
    const interfaces = await ensureSimulatedRouterTraffic(device);
    return { interfaces, error: null };
  }

  if (device.monitorProfile !== 'snmp') {
    const existing = await db
      .select()
      .from(routerInterfaces)
      .where(eq(routerInterfaces.deviceId, device.id))
      .orderBy(asc(routerInterfaces.ifIndex));
    return {
      interfaces: existing.map(toPublicRouterInterface),
      error:
        'Router ini menggunakan profil Internet/WAN (SNMP nonaktif). Aktifkan profil SNMP Router untuk membaca interface.',
    };
  }

  const ipCheck = validateTargetIpv4(device.ipAddress);
  if (!ipCheck.valid) {
    return { interfaces: [], error: ipCheck.reason ?? 'IP Router tidak valid.' };
  }

  const community = decryptSecret(device.snmpCommunity).trim();
  if (!community) {
    return {
      interfaces: [],
      error: 'Community SNMP Router belum diatur pada perangkat ini.',
    };
  }

  let session: snmp.Session | undefined;
  try {
    session = createTrafficSnmpSession(
      device.ipAddress,
      community,
      device.snmpVersion,
      device.snmpPort,
    );

    const [descrMap, typeMap, speedMap, operMap, nameMap, highSpeedMap, aliasMap] =
      await Promise.all([
        subtreeMapByIndex(session, OID_IF_DESCR),
        subtreeMapByIndex(session, OID_IF_TYPE),
        subtreeMapByIndex(session, OID_IF_SPEED),
        subtreeMapByIndex(session, OID_IF_OPER_STATUS),
        subtreeMapByIndex(session, OID_IF_NAME),
        subtreeMapByIndex(session, OID_IF_HIGH_SPEED),
        subtreeMapByIndex(session, OID_IF_ALIAS),
      ]);

    const indexSet = new Set<number>([
      ...descrMap.keys(),
      ...nameMap.keys(),
    ]);

    if (indexSet.size === 0) {
      const existing = await db
        .select()
        .from(routerInterfaces)
        .where(eq(routerInterfaces.deviceId, device.id))
        .orderBy(asc(routerInterfaces.ifIndex));
      return {
        interfaces: existing.map(toPublicRouterInterface),
        error:
          'Tidak ada interface yang dikembalikan agen SNMP router (timeout, community salah, atau IF-MIB diblokir).',
      };
    }

    const existingRows = await db
      .select()
      .from(routerInterfaces)
      .where(eq(routerInterfaces.deviceId, device.id));
    const hadAnyExisting = existingRows.length > 0;

    const sortedIndices = [...indexSet].sort((a, b) => a - b);
    let autoSelectedCount = 0;

    const parsedCandidates = sortedIndices.map((ifIndex) => {
      const ifName = parseSnmpString(nameMap.get(ifIndex));
      const ifDescr = parseSnmpString(descrMap.get(ifIndex));
      const ifAlias = parseSnmpString(aliasMap.get(ifIndex));
      const ifType = parseSnmpNumber(typeMap.get(ifIndex)) ?? 6;
      const operRaw = parseSnmpNumber(operMap.get(ifIndex));
      const operStatus = mapIfOperStatus(operRaw, null, false);

      const highSpeed = parseSnmpNumber(highSpeedMap.get(ifIndex));
      const rawSpeed = parseSnmpNumber(speedMap.get(ifIndex));
      const speedMbps =
        highSpeed !== null && highSpeed > 0
          ? Math.round(highSpeed)
          : rawSpeed !== null && rawSpeed > 0
            ? Math.max(1, Math.round(rawSpeed / 1_000_000))
            : null;

      const physical = isLikelyPhysicalInterface(ifType, ifName, ifDescr);
      let defaultMonitored = false;
      if (!hadAnyExisting && physical && operStatus === 'up' && autoSelectedCount < 4) {
        defaultMonitored = true;
        autoSelectedCount++;
      }

      return {
        ifIndex,
        ifName,
        ifDescr,
        ifAlias,
        ifType,
        operStatus,
        speedMbps,
        physical,
        defaultMonitored,
      };
    });

    if (!hadAnyExisting && autoSelectedCount === 0) {
      let countFallback = 0;
      for (const c of parsedCandidates) {
        if (c.physical && countFallback < 2) {
          c.defaultMonitored = true;
          countFallback++;
        }
      }
      if (countFallback === 0 && parsedCandidates.length > 0) {
        parsedCandidates[0].defaultMonitored = true;
      }
    }

    for (const c of parsedCandidates) {
      await upsertRouterInterfaceRecord(device.id, c.ifIndex, {
        ifName: c.ifName,
        ifDescr: c.ifDescr,
        ifAlias: c.ifAlias,
        ifType: c.ifType,
        operStatus: c.operStatus,
        speedMbps: c.speedMbps,
        defaultMonitored: c.defaultMonitored,
      });
    }

    const updated = await db
      .select()
      .from(routerInterfaces)
      .where(eq(routerInterfaces.deviceId, device.id))
      .orderBy(asc(routerInterfaces.ifIndex));

    return {
      interfaces: updated.map(toPublicRouterInterface),
      error: null,
    };
  } catch (err) {
    console.error(`Interface discovery failed for router ${device.id}:`, err);
    const existing = await db
      .select()
      .from(routerInterfaces)
      .where(eq(routerInterfaces.deviceId, device.id))
      .orderBy(asc(routerInterfaces.ifIndex));
    return {
      interfaces: existing.map(toPublicRouterInterface),
      error: 'Gagal memindai interface SNMP router.',
    };
  } finally {
    try {
      session?.close();
    } catch {
      // ignore close error
    }
  }
}

const routerTrafficInFlight = new Set<number>();

export async function collectSingleRouterTraffic(
  device: typeof devices.$inferSelect,
  options?: { isReachable?: boolean },
): Promise<void> {
  // Manual API calls and the 60s scheduler can target the same router at the
  // same time; overlapping runs would read identical baselines and insert
  // duplicate samples while racing the baseline update.
  if (routerTrafficInFlight.has(device.id)) return;
  routerTrafficInFlight.add(device.id);
  try {
    await collectSingleRouterTrafficUnlocked(device, options);
  } finally {
    routerTrafficInFlight.delete(device.id);
  }
}

async function collectSingleRouterTrafficUnlocked(
  device: typeof devices.$inferSelect,
  options?: { isReachable?: boolean },
): Promise<void> {
  if (device.category !== 'router') return;

  if (device.probeMode === 'simulation') {
    await ensureSimulatedRouterTraffic(device);
    const ifaces = await db
      .select()
      .from(routerInterfaces)
      .where(
        and(
          eq(routerInterfaces.deviceId, device.id),
          eq(routerInterfaces.monitored, true),
        ),
      );
    const readAt = new Date();
    const isDown = device.simState === 'down' || options?.isReachable === false;

    for (const iface of ifaces) {
      const prevMs = iface.lastSampledAt ? new Date(iface.lastSampledAt).getTime() : null;
      const dtSec =
        prevMs !== null && Number.isFinite(prevMs)
          ? Math.max(0, Math.round(((readAt.getTime() - prevMs) / 1000) * 100) / 100)
          : 60;
      const isGapByInterval = prevMs !== null && dtSec > TRAFFIC_MAX_INTERVAL_SEC;

      const point =
        isDown || isGapByInterval
          ? { inBps: null, outBps: null, inErrors: null, outErrors: null }
          : simWaveformBps(
              readAt.getTime(),
              getSimInterfaceSeed(device.id, iface.ifIndex),
              iface.ifIndex === 1 ? 12 : 8,
              iface.ifIndex === 1 ? 95 : 68,
              device.simState,
            );

      await db.insert(routerTrafficSamples).values({
        deviceId: device.id,
        ifIndex: iface.ifIndex,
        inBps: point.inBps,
        outBps: point.outBps,
        inErrors: point.inErrors,
        outErrors: point.outErrors,
        intervalSec: dtSec,
        inBytes: point.inBps !== null ? Math.round((point.inBps * dtSec) / 8) : null,
        outBytes: point.outBps !== null ? Math.round((point.outBps * dtSec) / 8) : null,
        counterWidth: '64bit',
        recordedAt: readAt,
      });

      await db
        .update(routerInterfaces)
        .set({
          operStatus: isDown ? 'down' : 'up',
          lastInBps: point.inBps,
          lastOutBps: point.outBps,
          lastIntervalSec: dtSec,
          lastCounterWidth: '64bit',
          lastSampledAt: readAt,
          updatedAt: readAt,
        })
        .where(eq(routerInterfaces.id, iface.id));
    }
    return;
  }

  if (device.monitorProfile !== 'snmp') return;

  const ipCheck = validateTargetIpv4(device.ipAddress);
  if (!ipCheck.valid) return;

  let ifaces = await db
    .select()
    .from(routerInterfaces)
    .where(eq(routerInterfaces.deviceId, device.id));

  if (ifaces.length === 0 && options?.isReachable !== false) {
    await discoverRouterInterfaces(device);
    ifaces = await db
      .select()
      .from(routerInterfaces)
      .where(eq(routerInterfaces.deviceId, device.id));
  }

  const monitoredIfaces = ifaces.filter((i) => i.monitored);
  if (monitoredIfaces.length === 0) return;

  if (options?.isReachable === false) {
    const gapAt = new Date();
    for (const iface of monitoredIfaces) {
      const prevMs = iface.lastSampledAt ? new Date(iface.lastSampledAt).getTime() : null;
      const dtSec =
        prevMs !== null && Number.isFinite(prevMs)
          ? Math.round(((gapAt.getTime() - prevMs) / 1000) * 100) / 100
          : null;
      await db.insert(routerTrafficSamples).values({
        deviceId: device.id,
        ifIndex: iface.ifIndex,
        inBps: null,
        outBps: null,
        inErrors: null,
        outErrors: null,
        intervalSec: dtSec,
        inBytes: null,
        outBytes: null,
        counterWidth: normalizeCounterWidth(iface.lastCounterWidth),
        recordedAt: gapAt,
      });
      // Clear stale counter baseline so post-recovery read does not compute a false spike
      await db
        .update(routerInterfaces)
        .set({
          lastInOctets: null,
          lastOutOctets: null,
          lastInBps: null,
          lastOutBps: null,
          lastIntervalSec: null,
          lastSampledAt: gapAt,
          updatedAt: gapAt,
        })
        .where(eq(routerInterfaces.id, iface.id));
    }
    return;
  }

  const community = decryptSecret(device.snmpCommunity).trim();
  if (!community) return;

  const use32BitOnly = device.snmpVersion === '1';
  const oids: string[] = [OID_SYS_UPTIME];
  for (const iface of monitoredIfaces) {
    const idx = iface.ifIndex;
    oids.push(`${OID_IF_OPER_STATUS}.${idx}`);
    oids.push(`${OID_IF_IN_ERRORS}.${idx}`);
    oids.push(`${OID_IF_OUT_ERRORS}.${idx}`);
    if (!use32BitOnly) {
      oids.push(`${OID_IF_HC_IN_OCTETS}.${idx}`);
      oids.push(`${OID_IF_HC_OUT_OCTETS}.${idx}`);
    }
    oids.push(`${OID_IF_IN_OCTETS}.${idx}`);
    oids.push(`${OID_IF_OUT_OCTETS}.${idx}`);
  }

  let session: snmp.Session | undefined;
  try {
    session = createTrafficSnmpSession(
      device.ipAddress,
      community,
      device.snmpVersion,
      device.snmpPort,
    );
    const { values, readAt } = await getOidsChunked(session, oids);
    const rawSysUptime = parseSnmpNumber(values.get(OID_SYS_UPTIME));
    const currentUptimeSec =
      rawSysUptime !== null && rawSysUptime >= 0
        ? Math.floor(rawSysUptime / 100)
        : null;

    for (const iface of monitoredIfaces) {
      const idx = iface.ifIndex;
      const operRaw = parseSnmpNumber(values.get(`${OID_IF_OPER_STATUS}.${idx}`));
      const operStatus = mapIfOperStatus(operRaw, iface.operStatus, true);

      const hcIn = !use32BitOnly
        ? parseSnmpCounterBigInt(values.get(`${OID_IF_HC_IN_OCTETS}.${idx}`))
        : null;
      const hcOut = !use32BitOnly
        ? parseSnmpCounterBigInt(values.get(`${OID_IF_HC_OUT_OCTETS}.${idx}`))
        : null;
      const c32In = parseSnmpCounterBigInt(values.get(`${OID_IF_IN_OCTETS}.${idx}`));
      const c32Out = parseSnmpCounterBigInt(values.get(`${OID_IF_OUT_OCTETS}.${idx}`));

      // Prefer 64-bit; fall back to 32-bit ONLY when 64-bit is unavailable
      const currIn = hcIn ?? c32In;
      const currOut = hcOut ?? c32Out;
      const used32BitIn = hcIn === null && c32In !== null;
      const used32BitOut = hcOut === null && c32Out !== null;
      const counterWidth: CounterWidth =
        !used32BitIn && !used32BitOut && hcIn !== null && hcOut !== null
          ? '64bit'
          : '32bit';

      const currInErr = parseSnmpCounterBigInt(values.get(`${OID_IF_IN_ERRORS}.${idx}`));
      const currOutErr = parseSnmpCounterBigInt(values.get(`${OID_IF_OUT_ERRORS}.${idx}`));

      const prevSampledAtMs = iface.lastSampledAt
        ? new Date(iface.lastSampledAt).getTime()
        : null;
      const prevInOctets = iface.lastInOctets
        ? parseSnmpCounterBigInt(iface.lastInOctets)
        : null;
      const prevOutOctets = iface.lastOutOctets
        ? parseSnmpCounterBigInt(iface.lastOutOctets)
        : null;
      const prevInErrors = iface.lastInErrors
        ? parseSnmpCounterBigInt(iface.lastInErrors)
        : null;
      const prevOutErrors = iface.lastOutErrors
        ? parseSnmpCounterBigInt(iface.lastOutErrors)
        : null;

      const calc = calculateInterfaceTrafficSample({
        prevSampledAtMs,
        readAtMs: readAt.getTime(),
        prevInOctets,
        prevOutOctets,
        currInOctets: currIn,
        currOutOctets: currOut,
        used32BitIn,
        used32BitOut,
        prevCounterWidth: normalizeCounterWidth(iface.lastCounterWidth),
        counterWidth,
        prevSysUptimeSec: iface.lastSysUptime,
        currSysUptimeSec: currentUptimeSec,
        speedMbps: iface.speedMbps,
        prevInErrors,
        currInErrors: currInErr,
        prevOutErrors,
        currOutErrors: currOutErr,
      });

      if (calc.skipBaselineUpdate) {
        continue;
      }

      if (calc.shouldInsertSample) {
        await db.insert(routerTrafficSamples).values({
          deviceId: device.id,
          ifIndex: idx,
          inBps: calc.inBps,
          outBps: calc.outBps,
          inErrors: calc.inErrors,
          outErrors: calc.outErrors,
          intervalSec: calc.intervalSec,
          inBytes: calc.inBytes,
          outBytes: calc.outBytes,
          counterWidth: calc.kind === 'missing_counters' ? null : calc.counterWidth,
          recordedAt: readAt,
        });
      }

      if (calc.shouldResetBaselineOnly || currIn === null || currOut === null) {
        await db
          .update(routerInterfaces)
          .set({
            operStatus,
            lastInOctets: null,
            lastOutOctets: null,
            lastInBps: null,
            lastOutBps: null,
            lastIntervalSec: null,
            lastCounterWidth: null,
            lastSampledAt: readAt,
            updatedAt: readAt,
          })
          .where(eq(routerInterfaces.id, iface.id));
      } else {
        await db
          .update(routerInterfaces)
          .set({
            operStatus,
            lastInOctets: currIn.toString(),
            lastOutOctets: currOut.toString(),
            lastInErrors: currInErr !== null ? currInErr.toString() : iface.lastInErrors,
            lastOutErrors: currOutErr !== null ? currOutErr.toString() : iface.lastOutErrors,
            lastSampledAt: readAt,
            lastInBps: calc.inBps,
            lastOutBps: calc.outBps,
            lastIntervalSec: calc.intervalSec,
            lastCounterWidth: calc.counterWidth,
            lastSysUptime: currentUptimeSec ?? iface.lastSysUptime,
            updatedAt: readAt,
          })
          .where(eq(routerInterfaces.id, iface.id));
      }
    }
  } catch (err) {
    console.error(`Traffic sample collection failed for router ${device.id}:`, err);
  } finally {
    try {
      session?.close();
    } catch {
      // ignore close error
    }
  }
}

export async function runRouterTrafficPollCycle(): Promise<void> {
  if (isRouterTrafficPolling) return;
  isRouterTrafficPolling = true;
  try {
    const routers = await db
      .select()
      .from(devices)
      .where(eq(devices.category, 'router'));

    if (routers.length === 0) return;

    const concurrency = 10;
    let index = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, routers.length) },
      async () => {
        while (index < routers.length) {
          const dev = routers[index++];
          const isReachable =
            dev.lastStatus === 'unknown'
              ? undefined
              : isReachableStatus(dev.lastStatus);
          await collectSingleRouterTraffic(dev, { isReachable }).catch((err) => {
            console.error(`Router traffic poll warning for router ${dev.id}:`, err);
          });
        }
      },
    );
    await Promise.all(workers);
    await pruneOldTrafficSamples().catch((err) => {
      console.error('Traffic sample pruning warning:', err);
    });
  } finally {
    isRouterTrafficPolling = false;
  }
}

export function startRouterTrafficScheduler(): void {
  if (routerTrafficTimer) return;

  const scheduleTick = (targetMs: number) => {
    const delayMs = Math.max(0, targetMs - Date.now());
    routerTrafficTimer = setTimeout(() => {
      void (async () => {
        const earlyDiffMs = targetMs - Date.now();
        if (earlyDiffMs > 0 && earlyDiffMs <= 2000) {
          await new Promise((resolve) => setTimeout(resolve, earlyDiffMs));
        }

        // Schedule next exact :00 minute boundary immediately so clock drift never accumulates
        const nextTargetMs = getNextMinuteBoundaryMs(
          Math.max(Date.now(), targetMs + 1000),
          1000,
        );
        scheduleTick(nextTargetMs);

        await runRouterTrafficPollCycle().catch((err) => {
          console.error('Scheduled :00 router traffic poll failed:', err);
        });
      })();
    }, delayMs);
  };

  const initialTargetMs = getNextMinuteBoundaryMs(Date.now(), 500);
  scheduleTick(initialTargetMs);
}

export async function pruneOldTrafficSamples(): Promise<void> {
  const now = Date.now();
  if (now - lastPrunedAt < 60 * 60 * 1000) return;
  lastPrunedAt = now;
  const cutoff = new Date(now - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await db
    .delete(routerTrafficSamples)
    .where(lt(routerTrafficSamples.recordedAt, cutoff));
}

export function insertGapMarkersAndComputeStats(
  rawRows: Array<typeof routerTrafficSamples.$inferSelect>,
  iface: Pick<RouterInterface, 'speedMbps' | 'lastIntervalSec' | 'lastCounterWidth'>,
): {
  pointsWithGaps: TrafficSamplePoint[];
  stats: TrafficInterfaceStats;
} {
  const pointsWithGaps: TrafficSamplePoint[] = [];
  const inValues: number[] = [];
  const outValues: number[] = [];
  let sumIn = 0;
  let sumOut = 0;
  let maxIn: number | null = null;
  let maxOut: number | null = null;
  let currentIn: number | null = null;
  let currentOut: number | null = null;
  let totalInBytes = 0;
  let totalOutBytes = 0;
  let totalInErrors = 0;
  let totalOutErrors = 0;
  let gapCount = 0;
  let validSampleCount = 0;
  let prevTimeMs: number | null = null;
  let latestIntervalSec: number | null = iface.lastIntervalSec;
  let latestCounterWidth: CounterWidth | null = iface.lastCounterWidth;

  for (const row of rawRows) {
    const tMs = new Date(row.recordedAt).getTime();
    const inBps = row.inBps ?? null;
    const outBps = row.outBps ?? null;
    const isRowGap = inBps === null && outBps === null;

    if (prevTimeMs !== null && tMs - prevTimeMs > GAP_THRESHOLD_MS) {
      // Only increment gapCount for missing interval if current row itself isn't already recording the gap
      if (!isRowGap) {
        gapCount++;
      }
      pointsWithGaps.push({
        recordedAt: new Date(prevTimeMs + 60_000).toISOString(),
        inBps: null,
        outBps: null,
        inErrors: null,
        outErrors: null,
        intervalSec: null,
        inBytes: null,
        outBytes: null,
        counterWidth: null,
      });
    }
    prevTimeMs = tMs;

    const rowWidth = normalizeCounterWidth(row.counterWidth);
    if (rowWidth) latestCounterWidth = rowWidth;
    if (row.intervalSec !== null && row.intervalSec !== undefined && Number.isFinite(row.intervalSec)) {
      latestIntervalSec = row.intervalSec;
    }

    if (isRowGap) {
      gapCount++;
    } else {
      validSampleCount++;
    }

    const effectiveInterval =
      row.intervalSec !== null && row.intervalSec !== undefined && row.intervalSec > 0
        ? row.intervalSec
        : 60;

    if (inBps !== null) {
      sumIn += inBps;
      inValues.push(inBps);
      if (maxIn === null || inBps > maxIn) maxIn = inBps;
      currentIn = inBps;
      if (row.inBytes !== null && row.inBytes !== undefined && Number.isFinite(row.inBytes)) {
        totalInBytes += Math.max(0, row.inBytes);
      } else {
        totalInBytes += Math.max(0, Math.round((inBps * effectiveInterval) / 8));
      }
    }
    if (outBps !== null) {
      sumOut += outBps;
      outValues.push(outBps);
      if (maxOut === null || outBps > maxOut) maxOut = outBps;
      currentOut = outBps;
      if (row.outBytes !== null && row.outBytes !== undefined && Number.isFinite(row.outBytes)) {
        totalOutBytes += Math.max(0, row.outBytes);
      } else {
        totalOutBytes += Math.max(0, Math.round((outBps * effectiveInterval) / 8));
      }
    }
    if (row.inErrors && row.inErrors > 0) totalInErrors += row.inErrors;
    if (row.outErrors && row.outErrors > 0) totalOutErrors += row.outErrors;

    pointsWithGaps.push({
      recordedAt: new Date(tMs).toISOString(),
      inBps,
      outBps,
      inErrors: row.inErrors ?? null,
      outErrors: row.outErrors ?? null,
      intervalSec: row.intervalSec ?? null,
      inBytes: row.inBytes ?? null,
      outBytes: row.outBytes ?? null,
      counterWidth: rowWidth,
    });
  }

  const avgIn =
    inValues.length > 0 ? Math.round((sumIn / inValues.length) * 100) / 100 : null;
  const avgOut =
    outValues.length > 0 ? Math.round((sumOut / outValues.length) * 100) / 100 : null;
  const capacityBps =
    iface.speedMbps && iface.speedMbps > 0 ? iface.speedMbps * 1_000_000 : null;
  const pct = (bps: number | null) =>
    bps !== null && capacityBps
      ? Math.round((bps / capacityBps) * 10_000) / 100
      : null;

  return {
    pointsWithGaps,
    stats: {
      currentInBps: currentIn,
      currentOutBps: currentOut,
      avgInBps: avgIn,
      avgOutBps: avgOut,
      maxInBps: maxIn,
      maxOutBps: maxOut,
      p95InBps: computePercentile95(inValues),
      p95OutBps: computePercentile95(outValues),
      totalInBytes: Math.round(totalInBytes),
      totalOutBytes: Math.round(totalOutBytes),
      avgUtilInPct: pct(avgIn),
      avgUtilOutPct: pct(avgOut),
      peakUtilInPct: pct(maxIn),
      peakUtilOutPct: pct(maxOut),
      totalInErrors: Math.round(totalInErrors),
      totalOutErrors: Math.round(totalOutErrors),
      sampleCount: validSampleCount,
      gapCount,
      lastIntervalSec: latestIntervalSec,
      counterWidth: latestCounterWidth,
    },
  };
}

function downsampleSeries(points: TrafficSamplePoint[]): TrafficSamplePoint[] {
  if (points.length <= MAX_SERIES_POINTS) return points;
  const bucketSize = Math.ceil(points.length / MAX_SERIES_POINTS);
  const out: TrafficSamplePoint[] = [];
  for (let i = 0; i < points.length; i += bucketSize) {
    const slice = points.slice(i, i + bucketSize);
    const firstNull = slice.find((p) => p.inBps === null && p.outBps === null);
    const validIn = slice.filter((p) => p.inBps !== null);
    const validOut = slice.filter((p) => p.outBps !== null);
    if (validIn.length === 0 && validOut.length === 0) {
      out.push(slice[0]);
      continue;
    }

    const maxIn =
      validIn.length > 0
        ? Math.max(...validIn.map((p) => p.inBps as number))
        : null;
    const maxOut =
      validOut.length > 0
        ? Math.max(...validOut.map((p) => p.outBps as number))
        : null;
    const avgIn =
      validIn.length > 0
        ? Math.round(
            (validIn.reduce((acc, p) => acc + (p.inBps as number), 0) / validIn.length) *
              100,
          ) / 100
        : null;
    const avgOut =
      validOut.length > 0
        ? Math.round(
            (validOut.reduce((acc, p) => acc + (p.outBps as number), 0) / validOut.length) *
              100,
          ) / 100
        : null;
    const bucketSampleCount = slice.filter(
      (p) => p.inBps !== null || p.outBps !== null,
    ).length;
    const mid = slice[Math.floor(slice.length / 2)];
    const sumInBytes = slice.reduce(
      (acc, p) =>
        acc +
        (p.inBytes !== null && p.inBytes !== undefined
          ? p.inBytes
          : p.inBps !== null
            ? Math.round((p.inBps * (p.intervalSec ?? 60)) / 8)
            : 0),
      0,
    );
    const sumOutBytes = slice.reduce(
      (acc, p) =>
        acc +
        (p.outBytes !== null && p.outBytes !== undefined
          ? p.outBytes
          : p.outBps !== null
            ? Math.round((p.outBps * (p.intervalSec ?? 60)) / 8)
            : 0),
      0,
    );

    const summaryPoint: TrafficSamplePoint = {
      recordedAt: mid.recordedAt,
      inBps: maxIn,
      outBps: maxOut,
      inErrors: slice.reduce((acc, p) => acc + (p.inErrors ?? 0), 0),
      outErrors: slice.reduce((acc, p) => acc + (p.outErrors ?? 0), 0),
      intervalSec: mid.intervalSec ?? null,
      inBytes: sumInBytes,
      outBytes: sumOutBytes,
      counterWidth: mid.counterWidth ?? null,
      avgInBps: avgIn,
      avgOutBps: avgOut,
      sampleCount: bucketSampleCount,
    };

    if (firstNull) {
      const gapTs = new Date(firstNull.recordedAt).getTime();
      const midTs = new Date(mid.recordedAt).getTime();
      if (gapTs <= midTs) {
        out.push(firstNull);
        out.push(summaryPoint);
      } else {
        out.push(summaryPoint);
        out.push(firstNull);
      }
    } else {
      out.push(summaryPoint);
    }
  }
  return out;
}

export async function getRouterTrafficSeries(params: {
  device: typeof devices.$inferSelect;
  from: Date;
  to: Date;
  ifIndexFilter?: number | null;
}): Promise<{
  interfaces: RouterInterface[];
  series: TrafficInterfaceSeries[];
}> {
  const { device, from, to, ifIndexFilter } = params;
  if (device.probeMode === 'simulation') {
    await ensureSimulatedRouterTraffic(device);
  }

  const ifaceRows = await db
    .select()
    .from(routerInterfaces)
    .where(eq(routerInterfaces.deviceId, device.id))
    .orderBy(asc(routerInterfaces.ifIndex));

  const publicInterfaces = ifaceRows.map(toPublicRouterInterface);
  const targetIfaces = publicInterfaces.filter((iface) => {
    if (ifIndexFilter && ifIndexFilter > 0) return iface.ifIndex === ifIndexFilter;
    return iface.monitored;
  });

  const series: TrafficInterfaceSeries[] = [];
  for (const iface of targetIfaces) {
    const rawSamples = await db
      .select()
      .from(routerTrafficSamples)
      .where(
        and(
          eq(routerTrafficSamples.deviceId, device.id),
          eq(routerTrafficSamples.ifIndex, iface.ifIndex),
          gte(routerTrafficSamples.recordedAt, from),
          lte(routerTrafficSamples.recordedAt, to),
        ),
      )
      .orderBy(asc(routerTrafficSamples.recordedAt));

    const { pointsWithGaps, stats } = insertGapMarkersAndComputeStats(
      rawSamples,
      iface,
    );

    series.push({
      interface: iface,
      samples: downsampleSeries(pointsWithGaps),
      stats,
    });
  }

  return {
    interfaces: publicInterfaces,
    series,
  };
}
