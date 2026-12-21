import { and, asc, eq, gte, lt, lte } from 'drizzle-orm';
import snmp from 'net-snmp';
import { db } from '../db/index.ts';
import { devices, routerInterfaces, routerTrafficSamples } from '../db/schema.ts';
import { decryptSecret } from '../lib/crypto.ts';
import {
  formatIfDisplayLabel,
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
const GAP_THRESHOLD_MS = 150_000; // 2.5x 60s poll interval
const MAX_IF_WALK = 256;
const MAX_SERIES_POINTS = 1200;

let lastPrunedAt = 0;
const simRouterSeedLocks = new Map<number, Promise<RouterInterface[]>>();

function getSimInterfaceSeed(deviceId: number, ifIndex: number): number {
  return ifIndex === 1 ? deviceId * 17 + 3 : deviceId * 29 + (ifIndex - 1) * 11;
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

function computeCounterDelta(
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
  // 6=ethernetCsmacd, 7=iso88023, 62=fastEther, 69=fastEtherFX, 117=gigabitEthernet, 161=ieee8023adLag
  return [6, 7, 56, 62, 69, 117, 161].includes(ifType);
}

function toPublicRouterInterface(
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
    lastSampleIntervalSec: row.lastSampleIntervalSec ?? null,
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
): Promise<{ values: Map<string, unknown>; receivedAtByOid: Map<string, Date> }> {
  const out = new Map<string, unknown>();
  const receivedAtByOid = new Map<string, Date>();
  const chunkSize = 20;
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
          const receivedAt = new Date();
          for (const oid of chunk) {
            receivedAtByOid.set(oid, receivedAt);
          }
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
  return { values: out, receivedAtByOid };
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

  // Office / regional backbone traffic curve (quiet 00-05, active 08-17, moderate evening)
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
  // Mirror reference screenshot look: OUT (blue downward) often carries strong asymmetric flow too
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

    // Backfill 24 hours of 60-second baseline samples if none exist yet for this simulated router
    const existingSamples = await db
      .select({ id: routerTrafficSamples.id })
      .from(routerTrafficSamples)
      .where(eq(routerTrafficSamples.deviceId, device.id))
      .limit(1);

    if (existingSamples.length === 0) {
      const nowMs = Math.floor(Date.now() / 60_000) * 60_000;
      const totalMinutes = 24 * 60; // 1440 points (60s interval for 24h)
      const rowsToInsert: Array<typeof routerTrafficSamples.$inferInsert> = [];

      for (const simIf of simInterfaces) {
        let lastPoint: { inBps: number | null; outBps: number | null; ts: number } | null =
          null;
        for (let m = totalMinutes - 1; m >= 0; m--) {
          const ts = nowMs - m * 60_000;
          // Inject one brief 3-minute maintenance gap ~11 hours ago on WAN for realism if normal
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
            inOctets: null,
            outOctets: null,
            inCounterBits: null,
            outCounterBits: null,
            sampleIntervalSec: m === totalMinutes - 1 ? null : 60,
            inErrors: point.inErrors,
            outErrors: point.outErrors,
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
              lastSampledAt: new Date(lastPoint.ts),
              lastSampleIntervalSec: 60,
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

      // Batch insert in chunks so PostgreSQL param limits are respected cleanly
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

    // Fallback: if router has physical interfaces but none are currently 'up', monitor first 2 physical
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

export async function collectSingleRouterTraffic(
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
    const now = new Date();
    const isDown = device.simState === 'down' || options?.isReachable === false;

    for (const iface of ifaces) {
      const point = isDown
        ? { inBps: null, outBps: null, inErrors: 0, outErrors: 0 }
        : simWaveformBps(
            now.getTime(),
            getSimInterfaceSeed(device.id, iface.ifIndex),
            iface.ifIndex === 1 ? 12 : 8,
            iface.ifIndex === 1 ? 95 : 68,
            device.simState,
          );
      const sampleIntervalSec = iface.lastSampledAt
        ? (now.getTime() - new Date(iface.lastSampledAt).getTime()) / 1000
        : null;

      await db.insert(routerTrafficSamples).values({
        deviceId: device.id,
        ifIndex: iface.ifIndex,
        inBps: point.inBps,
        outBps: point.outBps,
        inOctets: null,
        outOctets: null,
        inCounterBits: null,
        outCounterBits: null,
        sampleIntervalSec,
        inErrors: point.inErrors,
        outErrors: point.outErrors,
        recordedAt: now,
      });

      await db
        .update(routerInterfaces)
        .set({
          operStatus: isDown ? 'down' : 'up',
          lastInBps: point.inBps,
          lastOutBps: point.outBps,
          lastSampledAt: now,
          lastSampleIntervalSec: sampleIntervalSec,
          updatedAt: now,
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

  const now = new Date();
  if (options?.isReachable === false) {
    for (const iface of monitoredIfaces) {
      await db.insert(routerTrafficSamples).values({
        deviceId: device.id,
        ifIndex: iface.ifIndex,
        inBps: null,
        outBps: null,
        inOctets: null,
        outOctets: null,
        inCounterBits: null,
        outCounterBits: null,
        sampleIntervalSec: null,
        inErrors: null,
        outErrors: null,
        recordedAt: now,
      });
      await db
        .update(routerInterfaces)
        .set({
          lastInBps: null,
          lastOutBps: null,
          updatedAt: now,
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
    const { values, receivedAtByOid } = await getOidsChunked(session, oids);
    const completedAt = new Date();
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

      const currIn = hcIn ?? c32In;
      const currOut = hcOut ?? c32Out;
      const used32BitIn = hcIn === null && c32In !== null;
      const used32BitOut = hcOut === null && c32Out !== null;

      const currInErr = parseSnmpCounterBigInt(values.get(`${OID_IF_IN_ERRORS}.${idx}`));
      const currOutErr = parseSnmpCounterBigInt(values.get(`${OID_IF_OUT_ERRORS}.${idx}`));
      const inCounterOid =
        hcIn !== null
          ? `${OID_IF_HC_IN_OCTETS}.${idx}`
          : `${OID_IF_IN_OCTETS}.${idx}`;
      const outCounterOid =
        hcOut !== null
          ? `${OID_IF_HC_OUT_OCTETS}.${idx}`
          : `${OID_IF_OUT_OCTETS}.${idx}`;
      const selectedReadTimes = [
        receivedAtByOid.get(inCounterOid),
        receivedAtByOid.get(outCounterOid),
      ].filter((value): value is Date => value !== undefined);
      const attemptedReadTimes =
        selectedReadTimes.length > 0
          ? selectedReadTimes
          : [
              receivedAtByOid.get(`${OID_IF_HC_IN_OCTETS}.${idx}`),
              receivedAtByOid.get(`${OID_IF_HC_OUT_OCTETS}.${idx}`),
              receivedAtByOid.get(`${OID_IF_IN_OCTETS}.${idx}`),
              receivedAtByOid.get(`${OID_IF_OUT_OCTETS}.${idx}`),
            ].filter((value): value is Date => value !== undefined);
      const readAt =
        attemptedReadTimes.length > 0
          ? new Date(Math.max(...attemptedReadTimes.map((value) => value.getTime())))
          : completedAt;
      const prevSampledAt = iface.lastSampledAt ? new Date(iface.lastSampledAt) : null;
      const dtSec = prevSampledAt
        ? (readAt.getTime() - prevSampledAt.getTime()) / 1000
        : 0;
      const sampleIntervalSec = prevSampledAt ? dtSec : null;
      const restarted =
        currentUptimeSec !== null &&
        iface.lastSysUptime !== null &&
        currentUptimeSec + 5 < iface.lastSysUptime;

      if (currIn === null || currOut === null) {
        // SNMP traffic counters unavailable on this cycle -> record honest gap & clear stale counter baseline
        await db.insert(routerTrafficSamples).values({
          deviceId: device.id,
          ifIndex: idx,
          inBps: null,
          outBps: null,
          inOctets: currIn?.toString() ?? null,
          outOctets: currOut?.toString() ?? null,
          inCounterBits: currIn === null ? null : hcIn !== null ? 64 : 32,
          outCounterBits: currOut === null ? null : hcOut !== null ? 64 : 32,
          sampleIntervalSec,
          inErrors: null,
          outErrors: null,
          recordedAt: readAt,
        });
        await db
          .update(routerInterfaces)
          .set({
            operStatus,
            lastInOctets: null,
            lastOutOctets: null,
            lastInBps: null,
            lastOutBps: null,
            lastSampledAt: readAt,
            lastSampleIntervalSec: sampleIntervalSec,
            updatedAt: now,
          })
          .where(eq(routerInterfaces.id, iface.id));
        continue;
      }

      let computedInBps: number | null = null;
      let computedOutBps: number | null = null;
      let computedInErr = 0;
      let computedOutErr = 0;

      if (
        prevSampledAt &&
        dtSec >= 5 &&
        dtSec <= 600 &&
        iface.lastInOctets &&
        iface.lastOutOctets
      ) {
        const prevIn = BigInt(iface.lastInOctets);
        const prevOut = BigInt(iface.lastOutOctets);

        const deltaIn = computeCounterDelta(prevIn, currIn, used32BitIn, restarted);
        const deltaOut = computeCounterDelta(prevOut, currOut, used32BitOut, restarted);

        const speedCapBps =
          iface.speedMbps && iface.speedMbps > 0
            ? Math.max(10_000_000, iface.speedMbps * 1_000_000 * 2)
            : 100_000_000_000;

        if (deltaIn !== null) {
          const bps = (Number(deltaIn) * 8) / dtSec;
          if (Number.isFinite(bps) && bps >= 0 && bps <= speedCapBps) {
            computedInBps = Math.round(bps * 100) / 100;
          }
        }
        if (deltaOut !== null) {
          const bps = (Number(deltaOut) * 8) / dtSec;
          if (Number.isFinite(bps) && bps >= 0 && bps <= speedCapBps) {
            computedOutBps = Math.round(bps * 100) / 100;
          }
        }

        if (currInErr !== null && iface.lastInErrors) {
          const dErr = computeCounterDelta(
            BigInt(iface.lastInErrors),
            currInErr,
            true,
            restarted,
          );
          if (dErr !== null) computedInErr = Number(dErr);
        }
        if (currOutErr !== null && iface.lastOutErrors) {
          const dErr = computeCounterDelta(
            BigInt(iface.lastOutErrors),
            currOutErr,
            true,
            restarted,
          );
          if (dErr !== null) computedOutErr = Number(dErr);
        }
      }

      await db.insert(routerTrafficSamples).values({
        deviceId: device.id,
        ifIndex: idx,
        inBps: computedInBps,
        outBps: computedOutBps,
        inOctets: currIn.toString(),
        outOctets: currOut.toString(),
        inCounterBits: hcIn !== null ? 64 : 32,
        outCounterBits: hcOut !== null ? 64 : 32,
        sampleIntervalSec,
        inErrors: computedInErr,
        outErrors: computedOutErr,
        recordedAt: readAt,
      });

      await db
        .update(routerInterfaces)
        .set({
          operStatus,
          lastInOctets: currIn.toString(),
          lastOutOctets: currOut.toString(),
          lastInErrors: currInErr !== null ? currInErr.toString() : iface.lastInErrors,
          lastOutErrors: currOutErr !== null ? currOutErr.toString() : iface.lastOutErrors,
          lastSampledAt: readAt,
          lastSampleIntervalSec: sampleIntervalSec,
          lastInBps: computedInBps,
          lastOutBps: computedOutBps,
          lastSysUptime: currentUptimeSec ?? iface.lastSysUptime,
          updatedAt: now,
        })
        .where(eq(routerInterfaces.id, iface.id));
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

export async function pruneOldTrafficSamples(): Promise<void> {
  const now = Date.now();
  if (now - lastPrunedAt < 60 * 60 * 1000) return;
  lastPrunedAt = now;
  const cutoff = new Date(now - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await db
    .delete(routerTrafficSamples)
    .where(lt(routerTrafficSamples.recordedAt, cutoff));
}

function insertGapMarkersAndComputeStats(
  rawRows: Array<typeof routerTrafficSamples.$inferSelect>,
  speedMbps: number | null,
): {
  pointsWithGaps: TrafficSamplePoint[];
  stats: TrafficInterfaceStats;
} {
  const pointsWithGaps: TrafficSamplePoint[] = [];
  let sumIn = 0;
  let countIn = 0;
  let sumOut = 0;
  let countOut = 0;
  let maxIn: number | null = null;
  let maxOut: number | null = null;
  let currentIn: number | null = null;
  let currentOut: number | null = null;
  let totalInErrors = 0;
  let totalOutErrors = 0;
  let gapCount = 0;
  let sampleCount = 0;
  let prevTimeMs: number | null = null;

  for (const row of rawRows) {
    const tMs = new Date(row.recordedAt).getTime();
    if (prevTimeMs !== null && tMs - prevTimeMs > GAP_THRESHOLD_MS) {
      gapCount++;
      pointsWithGaps.push({
        recordedAt: new Date(prevTimeMs + 60_000).toISOString(),
        inBps: null,
        outBps: null,
        inErrors: null,
        outErrors: null,
      });
    }
    prevTimeMs = tMs;

    const isBaselineOnly =
      row.inBps === null &&
      row.outBps === null &&
      (row.sampleIntervalSec === null || row.sampleIntervalSec === undefined) &&
      ((row.inOctets !== null && row.inOctets !== undefined) ||
        (row.outOctets !== null && row.outOctets !== undefined));
    if (isBaselineOnly) continue;

    sampleCount++;
    const inBps = row.inBps ?? null;
    const outBps = row.outBps ?? null;
    if (inBps === null && outBps === null) {
      gapCount++;
    }
    if (inBps !== null) {
      sumIn += inBps;
      countIn++;
      if (maxIn === null || inBps > maxIn) maxIn = inBps;
      currentIn = inBps;
    }
    if (outBps !== null) {
      sumOut += outBps;
      countOut++;
      if (maxOut === null || outBps > maxOut) maxOut = outBps;
      currentOut = outBps;
    }
    if (row.inErrors && row.inErrors > 0) totalInErrors += row.inErrors;
    if (row.outErrors && row.outErrors > 0) totalOutErrors += row.outErrors;

    pointsWithGaps.push({
      recordedAt: new Date(tMs).toISOString(),
      inBps,
      outBps,
      inErrors: row.inErrors ?? null,
      outErrors: row.outErrors ?? null,
    });
  }

  const avgIn = countIn > 0 ? Math.round((sumIn / countIn) * 100) / 100 : null;
  const avgOut = countOut > 0 ? Math.round((sumOut / countOut) * 100) / 100 : null;
  const capacityBps = speedMbps && speedMbps > 0 ? speedMbps * 1_000_000 : null;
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
      avgUtilInPct: pct(avgIn),
      avgUtilOutPct: pct(avgOut),
      peakUtilInPct: pct(maxIn),
      peakUtilOutPct: pct(maxOut),
      totalInErrors: Math.round(totalInErrors),
      totalOutErrors: Math.round(totalOutErrors),
      sampleCount,
      gapCount,
    },
  };
}

function downsampleSeries(points: TrafficSamplePoint[]): TrafficSamplePoint[] {
  if (points.length <= MAX_SERIES_POINTS) return points;
  const bucketSize = Math.ceil(points.length / MAX_SERIES_POINTS);
  const out: TrafficSamplePoint[] = [];
  for (let i = 0; i < points.length; i += bucketSize) {
    const slice = points.slice(i, i + bucketSize);
    const hasNull = slice.some((p) => p.inBps === null && p.outBps === null);
    const validIn = slice.filter((p) => p.inBps !== null);
    const validOut = slice.filter((p) => p.outBps !== null);
    if (validIn.length === 0 && validOut.length === 0) {
      out.push(slice[0]);
      continue;
    }
    // Preserve peak per bucket while keeping honest null markers if the bucket was mainly offline
    if (hasNull && validIn.length === 0) {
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
    const mid = slice[Math.floor(slice.length / 2)];
    out.push({
      recordedAt: mid.recordedAt,
      inBps: maxIn,
      outBps: maxOut,
      inErrors: slice.reduce((acc, p) => acc + (p.inErrors ?? 0), 0),
      outErrors: slice.reduce((acc, p) => acc + (p.outErrors ?? 0), 0),
    });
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
      iface.speedMbps,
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
