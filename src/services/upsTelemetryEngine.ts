import { and, asc, eq, gte, lt, lte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { devices, upsTelemetrySamples } from '../db/schema.ts';
import {
  isReachableStatus,
  type UpsTelemetrySamplePoint,
  type UpsTelemetryStats,
  type VoltageMetricSummary,
} from '../types/monitoring.ts';

const RETENTION_DAYS = 30;
const GAP_THRESHOLD_MS = 150_000; // 2.5x 60s polling interval
const MAX_SERIES_POINTS = 1200;

let lastUpsPrunedAt = 0;
const simUpsSeedLocks = new Map<number, Promise<boolean>>();

export function parseVoltageNumber(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 10) / 10 : null;
  }
  const match = /-?\d+(?:\.\d+)?/.exec(String(raw));
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 10) / 10 : null;
}

function simUpsWaveform(
  timestampMs: number,
  seedOffset: number,
  simState: string,
  outageStartMs: number,
  outageEndMs: number,
): {
  batteryVoltageV: number | null;
  inputVoltageV: number | null;
  outputVoltageV: number | null;
  backupMinutes: number | null;
  outputSource: string | null;
} {
  if (simState === 'down') {
    return {
      batteryVoltageV: null,
      inputVoltageV: null,
      outputVoltageV: null,
      backupMinutes: null,
      outputSource: null,
    };
  }

  const tMin = Math.floor(timestampMs / 60_000);
  const waveA = Math.sin((tMin + seedOffset) * 0.09);
  const waveB = Math.cos((tMin * 1.3 + seedOffset) * 0.17);

  if (simState === 'slow') {
    return {
      batteryVoltageV: Math.round((51.4 + waveA * 0.4) * 10) / 10,
      inputVoltageV: Math.round((192.5 + waveB * 3.2) * 10) / 10,
      outputVoltageV: Math.round((220.2 + waveA * 0.5) * 10) / 10,
      backupMinutes: 39,
      outputSource: 'Baterai',
    };
  }

  // Simulated 10-minute PLN outage event in historical backfill to illustrate discharge + recharge
  if (timestampMs >= outageStartMs && timestampMs <= outageEndMs) {
    const progress =
      (timestampMs - outageStartMs) / Math.max(60_000, outageEndMs - outageStartMs);
    const batt = 54.0 - progress * 4.8 + waveA * 0.15;
    const backup = Math.max(12, Math.round(48 - progress * 11));
    return {
      batteryVoltageV: Math.round(batt * 10) / 10,
      inputVoltageV: 0,
      outputVoltageV: Math.round((220.1 + waveA * 0.4) * 10) / 10,
      backupMinutes: backup,
      outputSource: 'Baterai',
    };
  }

  // Post-outage battery recharge curve over 20 minutes
  const rechargeWindowMs = 20 * 60_000;
  let batteryFloat = 54.1 + waveA * 0.18;
  if (timestampMs > outageEndMs && timestampMs <= outageEndMs + rechargeWindowMs) {
    const recProgress = (timestampMs - outageEndMs) / rechargeWindowMs;
    batteryFloat = 49.4 + recProgress * 4.7;
  }

  const inputAc = 222.4 + waveA * 2.4 + waveB * 1.1;
  const outputAc = 220.3 + waveB * 0.6;

  return {
    batteryVoltageV: Math.round(batteryFloat * 10) / 10,
    inputVoltageV: Math.round(inputAc * 10) / 10,
    outputVoltageV: Math.round(outputAc * 10) / 10,
    backupMinutes: 48,
    outputSource: 'Normal (PLN)',
  };
}

export function getSimUpsSnapshot(
  deviceId: number,
  simState: string,
  timestampMs = Date.now(),
): {
  batteryVoltageV: number | null;
  inputVoltageV: number | null;
  outputVoltageV: number | null;
  backupMinutes: number | null;
  outputSource: string | null;
} {
  return simUpsWaveform(timestampMs, deviceId * 13 + 5, simState, -1, -1);
}

export async function ensureSimulatedUpsTelemetry(
  device: typeof devices.$inferSelect,
): Promise<boolean> {
  if (device.category !== 'ups' || device.probeMode !== 'simulation') return false;

  const inFlight = simUpsSeedLocks.get(device.id);
  if (inFlight) return inFlight;

  const task = (async (): Promise<boolean> => {
    const existing = await db
      .select({ id: upsTelemetrySamples.id })
      .from(upsTelemetrySamples)
      .where(eq(upsTelemetrySamples.deviceId, device.id))
      .limit(1);

    if (existing.length > 0) return false;

    const nowMs = Math.floor(Date.now() / 60_000) * 60_000;
    const totalMinutes = 24 * 60;
    const outageEndMs = nowMs - 300 * 60_000; // ~5 hours ago
    const outageStartMs = outageEndMs - 10 * 60_000; // 10-minute PLN transfer event
    const rows: Array<typeof upsTelemetrySamples.$inferInsert> = [];

    for (let m = totalMinutes - 1; m >= 0; m--) {
      const ts = nowMs - m * 60_000;
      const sample =
        device.simState === 'down' && m < 10
          ? {
              batteryVoltageV: null,
              inputVoltageV: null,
              outputVoltageV: null,
              backupMinutes: null,
              outputSource: null,
            }
          : simUpsWaveform(
              ts,
              device.id * 13 + 5,
              m < 10 ? device.simState : 'normal',
              outageStartMs,
              outageEndMs,
            );

      rows.push({
        deviceId: device.id,
        batteryVoltageV: sample.batteryVoltageV,
        inputVoltageV: sample.inputVoltageV,
        outputVoltageV: sample.outputVoltageV,
        backupMinutes: sample.backupMinutes,
        outputSource: sample.outputSource,
        recordedAt: new Date(ts),
      });
    }

    const chunkSize = 400;
    for (let i = 0; i < rows.length; i += chunkSize) {
      await db.insert(upsTelemetrySamples).values(rows.slice(i, i + chunkSize));
    }
    return true;
  })().finally(() => {
    simUpsSeedLocks.delete(device.id);
  });

  simUpsSeedLocks.set(device.id, task);
  return task;
}

export async function collectSingleUpsTelemetry(
  device: typeof devices.$inferSelect,
  telemetry: {
    nextStatus: string;
    snmpStatus: string;
    upsOutputSource?: string | null;
    upsBatteryVoltage?: string | null;
    upsBatteryVoltageV?: number | null;
    upsInputVoltageV?: number | null;
    upsOutputVoltageV?: number | null;
    upsBackupMinutes?: number | null;
  },
): Promise<void> {
  if (device.category !== 'ups') return;
  const now = new Date();

  if (device.probeMode === 'simulation') {
    const justSeeded = await ensureSimulatedUpsTelemetry(device);
    if (justSeeded) return;
    const point = getSimUpsSnapshot(device.id, device.simState, now.getTime());
    await db.insert(upsTelemetrySamples).values({
      deviceId: device.id,
      batteryVoltageV: point.batteryVoltageV,
      inputVoltageV: point.inputVoltageV,
      outputVoltageV: point.outputVoltageV,
      backupMinutes: point.backupMinutes,
      outputSource: point.outputSource,
      recordedAt: now,
    });
    return;
  }

  const reachable =
    isReachableStatus(telemetry.nextStatus) && telemetry.snmpStatus === 'ok';
  if (!reachable) {
    // Honest gap marker when UPS SNMP is unreachable
    await db.insert(upsTelemetrySamples).values({
      deviceId: device.id,
      batteryVoltageV: null,
      inputVoltageV: null,
      outputVoltageV: null,
      backupMinutes: null,
      outputSource: null,
      recordedAt: now,
    });
    return;
  }

  const batteryV =
    telemetry.upsBatteryVoltageV ?? parseVoltageNumber(telemetry.upsBatteryVoltage);
  const inputV = telemetry.upsInputVoltageV ?? null;
  const outputV = telemetry.upsOutputVoltageV ?? null;

  await db.insert(upsTelemetrySamples).values({
    deviceId: device.id,
    batteryVoltageV: batteryV,
    inputVoltageV: inputV,
    outputVoltageV: outputV,
    backupMinutes: telemetry.upsBackupMinutes ?? null,
    outputSource: telemetry.upsOutputSource ?? null,
    recordedAt: now,
  });
}

export async function pruneOldUpsTelemetrySamples(): Promise<void> {
  const now = Date.now();
  if (now - lastUpsPrunedAt < 60 * 60 * 1000) return;
  lastUpsPrunedAt = now;
  const cutoff = new Date(now - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await db
    .delete(upsTelemetrySamples)
    .where(lt(upsTelemetrySamples.recordedAt, cutoff));
}

function summarizeVoltageMetric(values: Array<number | null>): VoltageMetricSummary {
  let min: number | null = null;
  let max: number | null = null;
  let current: number | null = null;
  let sum = 0;
  let count = 0;

  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (min === null || v < min) min = v;
    if (max === null || v > max) max = v;
    sum += v;
    count++;
    current = v;
  }

  return {
    current,
    min,
    avg: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
    max,
  };
}

function insertGapsAndComputeUpsStats(
  rawRows: Array<typeof upsTelemetrySamples.$inferSelect>,
): {
  pointsWithGaps: UpsTelemetrySamplePoint[];
  stats: UpsTelemetryStats;
} {
  const pointsWithGaps: UpsTelemetrySamplePoint[] = [];
  let prevTimeMs: number | null = null;
  let gapCount = 0;
  let batteryEventsCount = 0;
  let latestSource: string | null = null;
  let latestBackupMinutes: number | null = null;

  const batteryVals: Array<number | null> = [];
  const inputVals: Array<number | null> = [];
  const outputVals: Array<number | null> = [];

  for (const row of rawRows) {
    const tMs = new Date(row.recordedAt).getTime();
    const hasTimeGap = prevTimeMs !== null && tMs - prevTimeMs > GAP_THRESHOLD_MS;
    if (hasTimeGap) {
      gapCount++;
      pointsWithGaps.push({
        recordedAt: new Date(prevTimeMs! + 60_000).toISOString(),
        batteryVoltageV: null,
        inputVoltageV: null,
        outputVoltageV: null,
        backupMinutes: null,
        outputSource: null,
      });
    }
    prevTimeMs = tMs;

    const bv = row.batteryVoltageV ?? null;
    const iv = row.inputVoltageV ?? null;
    const ov = row.outputVoltageV ?? null;

    // Count an empty row as a gap only when it is not already part of the
    // time gap counted above (avoids double counting the same outage).
    if (!hasTimeGap && bv === null && iv === null && ov === null) {
      gapCount++;
    }
    if (row.outputSource === 'Baterai') {
      batteryEventsCount++;
    }
    if (row.outputSource) {
      latestSource = row.outputSource;
    }
    if (row.backupMinutes !== null && row.backupMinutes !== undefined) {
      latestBackupMinutes = row.backupMinutes;
    }

    batteryVals.push(bv);
    inputVals.push(iv);
    outputVals.push(ov);

    pointsWithGaps.push({
      recordedAt: new Date(tMs).toISOString(),
      batteryVoltageV: bv,
      inputVoltageV: iv,
      outputVoltageV: ov,
      backupMinutes: row.backupMinutes ?? null,
      outputSource: row.outputSource ?? null,
    });
  }

  const battery = summarizeVoltageMetric(batteryVals);
  const input = summarizeVoltageMetric(inputVals);
  const output = summarizeVoltageMetric(outputVals);

  return {
    pointsWithGaps,
    stats: {
      battery,
      input,
      output,
      latestSource,
      latestBackupMinutes,
      hasBatteryData: battery.current !== null,
      hasAcVoltageData: input.current !== null || output.current !== null,
      batteryEventsCount,
      sampleCount: rawRows.length,
      gapCount,
    },
  };
}

function downsampleUpsSeries(
  points: UpsTelemetrySamplePoint[],
): UpsTelemetrySamplePoint[] {
  if (points.length <= MAX_SERIES_POINTS) return points;
  const bucketSize = Math.ceil(points.length / MAX_SERIES_POINTS);
  const out: UpsTelemetrySamplePoint[] = [];

  const avgField = (vals: Array<number | null>): number | null => {
    const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
    if (valid.length === 0) return null;
    return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
  };

  for (let i = 0; i < points.length; i += bucketSize) {
    const slice = points.slice(i, i + bucketSize);
    const allNull = slice.every(
      (p) =>
        p.batteryVoltageV === null &&
        p.inputVoltageV === null &&
        p.outputVoltageV === null,
    );
    if (allNull) {
      out.push(slice[0]);
      continue;
    }
    const mid = slice[Math.floor(slice.length / 2)];
    const hasBattTransfer = slice.some((p) => p.outputSource === 'Baterai');
    const latestValidSource =
      [...slice].reverse().find((p) => Boolean(p.outputSource))?.outputSource ?? null;
    const latestBackup =
      [...slice].reverse().find((p) => p.backupMinutes !== null)?.backupMinutes ?? null;

    out.push({
      recordedAt: mid.recordedAt,
      batteryVoltageV: avgField(slice.map((p) => p.batteryVoltageV)),
      inputVoltageV: avgField(slice.map((p) => p.inputVoltageV)),
      outputVoltageV: avgField(slice.map((p) => p.outputVoltageV)),
      backupMinutes: latestBackup,
      outputSource: hasBattTransfer ? 'Baterai' : latestValidSource,
    });
  }
  return out;
}

export async function getUpsTelemetrySeries(params: {
  device: typeof devices.$inferSelect;
  from: Date;
  to: Date;
}): Promise<{
  samples: UpsTelemetrySamplePoint[];
  stats: UpsTelemetryStats;
}> {
  const { device, from, to } = params;
  if (device.probeMode === 'simulation') {
    await ensureSimulatedUpsTelemetry(device);
  }

  const rawRows = await db
    .select()
    .from(upsTelemetrySamples)
    .where(
      and(
        eq(upsTelemetrySamples.deviceId, device.id),
        gte(upsTelemetrySamples.recordedAt, from),
        lte(upsTelemetrySamples.recordedAt, to),
      ),
    )
    .orderBy(asc(upsTelemetrySamples.recordedAt));

  const { pointsWithGaps, stats } = insertGapsAndComputeUpsStats(rawRows);
  return {
    samples: downsampleUpsSeries(pointsWithGaps),
    stats,
  };
}
