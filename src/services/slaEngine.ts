import { and, asc, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  deviceLogs,
  devices,
  routerTrafficSamples,
  updownEvents,
  upsTelemetrySamples,
} from '../db/schema.ts';
import {
  isUnreachableStatus,
  type SlaCalculationMode,
  type SlaDeviceRow,
  type SlaLocationRow,
  type SlaReportResponse,
  type SlaStatus,
  type SwitchType,
} from '../types/monitoring.ts';

const ACTIVE_SESSION_GAP_MS = 180_000; // 3x 60s poll interval
const POLL_HALF_WINDOW_MS = 30_000;

export type TimeInterval = [number, number];

export function mergeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  const valid = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  if (valid.length === 0) return [];
  const merged: TimeInterval[] = [[valid[0][0], valid[0][1]]];
  for (let i = 1; i < valid.length; i++) {
    const [s, e] = valid[i];
    const last = merged[merged.length - 1];
    if (s <= last[1]) {
      if (e > last[1]) last[1] = e;
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

export function intersectIntervals(
  a: TimeInterval[],
  b: TimeInterval[],
): TimeInterval[] {
  const ma = mergeIntervals(a);
  const mb = mergeIntervals(b);
  const out: TimeInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < ma.length && j < mb.length) {
    const start = Math.max(ma[i][0], mb[j][0]);
    const end = Math.min(ma[i][1], mb[j][1]);
    if (end > start) {
      out.push([start, end]);
    }
    if (ma[i][1] < mb[j][1]) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

export function intersectAllIntervals(lists: TimeInterval[][]): TimeInterval[] {
  if (lists.length === 0) return [];
  let acc = mergeIntervals(lists[0]);
  for (let i = 1; i < lists.length && acc.length > 0; i++) {
    acc = intersectIntervals(acc, lists[i]);
  }
  return acc;
}

export function sumIntervalSeconds(intervals: TimeInterval[]): number {
  let totalMs = 0;
  for (const [s, e] of intervals) {
    if (e > s) totalMs += e - s;
  }
  return Math.max(0, Math.round(totalMs / 1000));
}

export function buildActiveMonitoringWindows(
  timestampsMs: number[],
  fromMs: number,
  toMs: number,
): TimeInterval[] {
  if (toMs <= fromMs) return [];
  const sorted = timestampsMs
    .filter(
      (t) =>
        Number.isFinite(t) &&
        t >= fromMs - POLL_HALF_WINDOW_MS &&
        t <= toMs + POLL_HALF_WINDOW_MS,
    )
    .sort((a, b) => a - b);

  if (sorted.length === 0) return [];

  const sessions: TimeInterval[] = [];
  let segStart = sorted[0];
  let segEnd = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const t = sorted[i];
    if (t - segEnd <= ACTIVE_SESSION_GAP_MS) {
      segEnd = t;
    } else {
      sessions.push([
        Math.max(fromMs, segStart - POLL_HALF_WINDOW_MS),
        Math.min(toMs, segEnd + POLL_HALF_WINDOW_MS),
      ]);
      segStart = t;
      segEnd = t;
    }
  }
  sessions.push([
    Math.max(fromMs, segStart - POLL_HALF_WINDOW_MS),
    Math.min(toMs, segEnd + POLL_HALF_WINDOW_MS),
  ]);

  return mergeIntervals(sessions);
}

export interface UpDownTransitionPoint {
  eventType: 'UP' | 'DOWN';
  occurredAtMs: number;
  durationSeconds: number | null;
}

export interface DeviceDownCalcResult {
  downIntervals: TimeInterval[];
  incidentCount: number;
  resolvedDurationsSec: number[];
  isOngoingDown: boolean;
  hasAnyObservation: boolean;
}

export function computeDeviceDownIntervals(params: {
  effectiveFromMs: number;
  effectiveToMs: number;
  lastStatus: string;
  downSinceMs: number | null;
  lastCheckedAtMs: number | null;
  priorEvent: UpDownTransitionPoint | null;
  windowEvents: UpDownTransitionPoint[];
}): DeviceDownCalcResult {
  const {
    effectiveFromMs,
    effectiveToMs,
    lastStatus,
    downSinceMs,
    lastCheckedAtMs,
    priorEvent,
    windowEvents,
  } = params;

  const hasAnyObservation =
    windowEvents.length > 0 ||
    priorEvent !== null ||
    (lastStatus !== 'unknown' && lastCheckedAtMs !== null);

  if (!hasAnyObservation || effectiveToMs <= effectiveFromMs) {
    return {
      downIntervals: [],
      incidentCount: 0,
      resolvedDurationsSec: [],
      isOngoingDown: false,
      hasAnyObservation,
    };
  }

  const downIntervals: TimeInterval[] = [];
  const resolvedDurationsSec: number[] = [];
  let incidentCount = 0;

  let isDown = false;
  let openDownStartMs: number | null = null;

  if (priorEvent) {
    if (priorEvent.eventType === 'DOWN') {
      isDown = true;
      openDownStartMs = effectiveFromMs;
    }
  } else if (windowEvents.length > 0 && windowEvents[0].eventType === 'UP') {
    const firstUp = windowEvents[0];
    const inferredStart =
      firstUp.durationSeconds !== null && firstUp.durationSeconds > 0
        ? Math.max(effectiveFromMs, firstUp.occurredAtMs - firstUp.durationSeconds * 1000)
        : effectiveFromMs;
    isDown = true;
    openDownStartMs = inferredStart;
  }

  for (const ev of windowEvents) {
    const ts = Math.max(effectiveFromMs, Math.min(effectiveToMs, ev.occurredAtMs));
    if (ev.eventType === 'DOWN') {
      if (!isDown) {
        isDown = true;
        openDownStartMs = ts;
        incidentCount++;
      }
    } else if (ev.eventType === 'UP') {
      if (isDown && openDownStartMs !== null) {
        if (ts > openDownStartMs) {
          downIntervals.push([openDownStartMs, ts]);
        }
        const durSec =
          ev.durationSeconds !== null && ev.durationSeconds >= 0
            ? ev.durationSeconds
            : Math.max(0, Math.round((ts - openDownStartMs) / 1000));
        resolvedDurationsSec.push(durSec);
        if (incidentCount === 0) {
          // Incident started prior to window but resolved inside window
          incidentCount = 1;
        }
        isDown = false;
        openDownStartMs = null;
      }
    }
  }

  let isOngoingDown = false;
  if (isDown && openDownStartMs !== null) {
    // Only extend open DOWN interval to effectiveTo if device is still unreachable
    // or if we had an explicit DOWN event inside this window without a subsequent UP.
    const currentlyDown = isUnreachableStatus(lastStatus);
    if (currentlyDown || windowEvents.some((e) => e.eventType === 'DOWN')) {
      if (effectiveToMs > openDownStartMs) {
        downIntervals.push([openDownStartMs, effectiveToMs]);
      }
      if (incidentCount === 0) {
        incidentCount = 1;
      }
      isOngoingDown = currentlyDown;
    }
  } else if (
    windowEvents.length === 0 &&
    !priorEvent &&
    isUnreachableStatus(lastStatus)
  ) {
    const startMs =
      downSinceMs !== null && Number.isFinite(downSinceMs)
        ? Math.max(effectiveFromMs, Math.min(effectiveToMs, downSinceMs))
        : effectiveFromMs;
    if (effectiveToMs > startMs) {
      downIntervals.push([startMs, effectiveToMs]);
    }
    incidentCount = 1;
    isOngoingDown = true;
  }

  return {
    downIntervals: mergeIntervals(downIntervals),
    incidentCount,
    resolvedDurationsSec,
    isOngoingDown,
    hasAnyObservation: true,
  };
}

export const SLA_MONTH_HOURS = 720; // 30 hari x 24 jam
export const SLA_MONTH_SECONDS = SLA_MONTH_HOURS * 3600; // 2.592.000 detik
export const DEFAULT_SLA_MAX_DOWNTIME_HOURS_PER_MONTH = 4;
export const DEFAULT_SLA_TARGET_PCT = 99.44; // (720 - 4) / 720 * 100 = 99.4444...%

export function getAllowedDowntimeRatio(targetPct: number): number {
  if (Math.abs(targetPct - DEFAULT_SLA_TARGET_PCT) < 0.005) {
    return DEFAULT_SLA_MAX_DOWNTIME_HOURS_PER_MONTH / SLA_MONTH_HOURS;
  }
  return Math.max(0, Math.min(1, (100 - targetPct) / 100));
}

function roundPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100));
}

export async function computeSlaReport(params: {
  from: Date;
  to: Date;
  targetPct: number;
  mode: SlaCalculationMode;
}): Promise<SlaReportResponse> {
  const nowMs = Date.now();
  const fromMs = params.from.getTime();
  const toMs = Math.min(params.to.getTime(), nowMs);
  const clampedToMs = Math.max(fromMs + 1000, toMs);
  const periodSeconds = Math.max(1, Math.round((clampedToMs - fromMs) / 1000));
  const targetPct = Math.max(50, Math.min(100, Math.round(params.targetPct * 100) / 100));
  const allowedRatio = getAllowedDowntimeRatio(targetPct);
  const exactTargetPct = (1 - allowedRatio) * 100;
  const monthlyAllowanceSeconds = Math.round(allowedRatio * SLA_MONTH_SECONDS);
  const mode: SlaCalculationMode = params.mode === 'calendar' ? 'calendar' : 'monitored';

  const fromDate = new Date(fromMs);
  const toDate = new Date(clampedToMs);

  const [allDevices, allUpDownRows, windowLogs, trafficTsRows, upsTsRows] =
    await Promise.all([
      db.select().from(devices).orderBy(asc(devices.name)),
      db
        .select({
          deviceId: updownEvents.deviceId,
          eventType: updownEvents.eventType,
          durationSeconds: updownEvents.durationSeconds,
          occurredAt: updownEvents.occurredAt,
        })
        .from(updownEvents)
        .where(
          and(
            inArray(updownEvents.eventType, ['UP', 'DOWN']),
            lte(updownEvents.occurredAt, toDate),
          ),
        )
        .orderBy(asc(updownEvents.occurredAt), asc(updownEvents.id)),
      db
        .select({
          deviceId: deviceLogs.deviceId,
          status: deviceLogs.status,
          checkedAt: deviceLogs.checkedAt,
        })
        .from(deviceLogs)
        .where(and(gte(deviceLogs.checkedAt, fromDate), lte(deviceLogs.checkedAt, toDate))),
      db
        .select({ recordedAt: routerTrafficSamples.recordedAt })
        .from(routerTrafficSamples)
        .where(
          and(
            gte(routerTrafficSamples.recordedAt, fromDate),
            lte(routerTrafficSamples.recordedAt, toDate),
          ),
        ),
      db
        .select({ recordedAt: upsTelemetrySamples.recordedAt })
        .from(upsTelemetrySamples)
        .where(
          and(
            gte(upsTelemetrySamples.recordedAt, fromDate),
            lte(upsTelemetrySamples.recordedAt, toDate),
          ),
        ),
    ]);

  // Collect every timestamp proving the monitoring server was actively polling
  const serverTimestamps: number[] = [];
  for (const row of trafficTsRows) {
    serverTimestamps.push(new Date(row.recordedAt).getTime());
  }
  for (const row of upsTsRows) {
    serverTimestamps.push(new Date(row.recordedAt).getTime());
  }
  for (const row of windowLogs) {
    serverTimestamps.push(new Date(row.checkedAt).getTime());
  }
  for (const row of allUpDownRows) {
    const t = new Date(row.occurredAt).getTime();
    if (t >= fromMs && t <= clampedToMs) serverTimestamps.push(t);
  }
  for (const dev of allDevices) {
    if (dev.lastCheckedAt) {
      const t = new Date(dev.lastCheckedAt).getTime();
      if (t >= fromMs && t <= clampedToMs) serverTimestamps.push(t);
    }
  }

  const activeWindows = buildActiveMonitoringWindows(
    serverTimestamps,
    fromMs,
    clampedToMs,
  );
  const activeMonitoringSeconds = sumIntervalSeconds(activeWindows);
  const monitoringCoveragePct =
    periodSeconds > 0
      ? Math.min(100, Math.round((activeMonitoringSeconds / periodSeconds) * 1000) / 10)
      : 0;

  // Group UP/DOWN events by deviceId
  const eventsByDevice = new Map<number, UpDownTransitionPoint[]>();
  for (const row of allUpDownRows) {
    if (!row.deviceId) continue;
    if (row.eventType !== 'UP' && row.eventType !== 'DOWN') continue;
    const list = eventsByDevice.get(row.deviceId) ?? [];
    list.push({
      eventType: row.eventType,
      occurredAtMs: new Date(row.occurredAt).getTime(),
      durationSeconds: row.durationSeconds ?? null,
    });
    eventsByDevice.set(row.deviceId, list);
  }

  // Count slow logs per device in window
  const slowCountByDevice = new Map<number, number>();
  for (const log of windowLogs) {
    if (log.status === 'slow') {
      slowCountByDevice.set(log.deviceId, (slowCountByDevice.get(log.deviceId) ?? 0) + 1);
    }
  }

  const deviceRows: SlaDeviceRow[] = [];
  const deviceDownIntervalsByLocation = new Map<
    string,
    {
      rows: SlaDeviceRow[];
      downIntervalLists: TimeInterval[][];
      resolvedDurationsSec: number[];
      exactUptimePcts: number[];
    }
  >();

  const allResolvedDurationsSec: number[] = [];

  for (const dev of allDevices) {
    const createdMs = dev.createdAt ? new Date(dev.createdAt).getTime() : fromMs;
    const effectiveFromMs = Math.max(fromMs, Math.min(clampedToMs, createdMs));
    const effectiveToMs = clampedToMs;
    const devEvents = eventsByDevice.get(dev.id) ?? [];

    let priorEvent: UpDownTransitionPoint | null = null;
    const windowEvents: UpDownTransitionPoint[] = [];
    for (const ev of devEvents) {
      if (ev.occurredAtMs < effectiveFromMs) {
        priorEvent = ev;
      } else if (ev.occurredAtMs <= effectiveToMs) {
        windowEvents.push(ev);
      }
    }

    const downCalc = computeDeviceDownIntervals({
      effectiveFromMs,
      effectiveToMs,
      lastStatus: dev.lastStatus,
      downSinceMs: dev.downSince ? new Date(dev.downSince).getTime() : null,
      lastCheckedAtMs: dev.lastCheckedAt ? new Date(dev.lastCheckedAt).getTime() : null,
      priorEvent,
      windowEvents,
    });

    const deviceScopeWindow: TimeInterval[] =
      effectiveToMs > effectiveFromMs ? [[effectiveFromMs, effectiveToMs]] : [];

    const effectiveMonitoringWindows =
      mode === 'monitored'
        ? intersectIntervals(activeWindows, deviceScopeWindow)
        : deviceScopeWindow;

    const effectiveDownIntervals =
      mode === 'monitored'
        ? intersectIntervals(downCalc.downIntervals, effectiveMonitoringWindows)
        : downCalc.downIntervals;

    const monitoredSeconds = downCalc.hasAnyObservation
      ? sumIntervalSeconds(effectiveMonitoringWindows)
      : 0;
    const downtimeSeconds = Math.min(
      monitoredSeconds,
      sumIntervalSeconds(effectiveDownIntervals),
    );
    const uptimeSeconds = Math.max(0, monitoredSeconds - downtimeSeconds);
    const exactUptimePct =
      monitoredSeconds > 0 ? (uptimeSeconds / monitoredSeconds) * 100 : null;
    const uptimePct = exactUptimePct !== null ? roundPct(exactUptimePct) : null;

    const allowedDowntimeSeconds = Math.round(allowedRatio * monitoredSeconds);
    const remainingBudgetSeconds =
      monitoredSeconds > 0 ? allowedDowntimeSeconds - downtimeSeconds : null;

    // For monitored mode, clip MTTR to observed down intervals when laptop had offline gaps
    const resolvedDurs =
      mode === 'monitored'
        ? effectiveDownIntervals
            .filter(
              (_, idx) =>
                !(downCalc.isOngoingDown && idx === effectiveDownIntervals.length - 1),
            )
            .map(([s, e]) => Math.max(0, Math.round((e - s) / 1000)))
        : downCalc.resolvedDurationsSec;

    for (const d of resolvedDurs) {
      allResolvedDurationsSec.push(d);
    }

    const mttrSeconds =
      resolvedDurs.length > 0
        ? Math.round(resolvedDurs.reduce((a, b) => a + b, 0) / resolvedDurs.length)
        : null;

    const incidentCount =
      mode === 'monitored'
        ? Math.max(
            effectiveDownIntervals.length,
            downtimeSeconds > 0
              ? Math.min(downCalc.incidentCount, effectiveDownIntervals.length || 1)
              : 0,
          )
        : downCalc.incidentCount;

    const mtbfSeconds =
      incidentCount > 0 && monitoredSeconds > 0
        ? Math.round(uptimeSeconds / incidentCount)
        : null;

    const slaStatus: SlaStatus =
      monitoredSeconds <= 0
        ? 'no_data'
        : downtimeSeconds <= allowedDowntimeSeconds
          ? 'met'
          : 'breached';

    const switchType: SwitchType | null =
      dev.switchType === 'access' || dev.switchType === 'distri' || dev.switchType === 'core'
        ? dev.switchType
        : null;

    const row: SlaDeviceRow = {
      deviceId: dev.id,
      name: dev.name,
      ipAddress: dev.ipAddress,
      category: dev.category,
      switchType,
      location: (dev.location || '').trim(),
      lastStatus: dev.lastStatus,
      probeMode: dev.probeMode,
      monitoredSeconds,
      uptimeSeconds,
      downtimeSeconds,
      uptimePct,
      incidentCount,
      slowCount: slowCountByDevice.get(dev.id) ?? 0,
      mttrSeconds,
      mtbfSeconds,
      allowedDowntimeSeconds,
      remainingBudgetSeconds,
      isOngoingDown: downCalc.isOngoingDown,
      slaStatus,
    };

    deviceRows.push(row);

    const locKey = row.location || 'Tanpa Lokasi';
    let locGroup = deviceDownIntervalsByLocation.get(locKey);
    if (!locGroup) {
      locGroup = {
        rows: [],
        downIntervalLists: [],
        resolvedDurationsSec: [],
        exactUptimePcts: [],
      };
      deviceDownIntervalsByLocation.set(locKey, locGroup);
    }
    locGroup.rows.push(row);
    locGroup.downIntervalLists.push(effectiveDownIntervals);
    if (exactUptimePct !== null) {
      locGroup.exactUptimePcts.push(exactUptimePct);
    }
    for (const d of resolvedDurs) {
      locGroup.resolvedDurationsSec.push(d);
    }
  }

  // Sort devices: breached first (lowest uptime), then met (lowest uptime), then no_data
  const statusRank: Record<SlaStatus, number> = { breached: 0, met: 1, no_data: 2 };
  deviceRows.sort((a, b) => {
    const rDiff = statusRank[a.slaStatus] - statusRank[b.slaStatus];
    if (rDiff !== 0) return rDiff;
    if (a.uptimePct !== null && b.uptimePct !== null && a.uptimePct !== b.uptimePct) {
      return a.uptimePct - b.uptimePct;
    }
    return a.name.localeCompare(b.name, 'id');
  });

  // Build Location (Site) SLA rows
  const locationRows: SlaLocationRow[] = [];
  for (const [location, group] of deviceDownIntervalsByLocation.entries()) {
    const metCount = group.rows.filter((r) => r.slaStatus === 'met').length;
    const breachedCount = group.rows.filter((r) => r.slaStatus === 'breached').length;
    const noDataCount = group.rows.filter((r) => r.slaStatus === 'no_data').length;

    const avgExactUptimePct =
      group.exactUptimePcts.length > 0
        ? group.exactUptimePcts.reduce((acc, v) => acc + v, 0) /
          group.exactUptimePcts.length
        : null;
    const avgUptimePct =
      avgExactUptimePct !== null ? roundPct(avgExactUptimePct) : null;

    // Simultaneous site-wide outage (when ALL units at the site were down together)
    const siteOutageIntervals =
      group.downIntervalLists.length > 0
        ? intersectAllIntervals(group.downIntervalLists)
        : [];
    const siteOutageSeconds = sumIntervalSeconds(siteOutageIntervals);

    const totalDeviceDowntimeSeconds = group.rows.reduce(
      (acc, r) => acc + r.downtimeSeconds,
      0,
    );
    const incidentCount = group.rows.reduce((acc, r) => acc + r.incidentCount, 0);
    const slowCount = group.rows.reduce((acc, r) => acc + r.slowCount, 0);
    const mttrSeconds =
      group.resolvedDurationsSec.length > 0
        ? Math.round(
            group.resolvedDurationsSec.reduce((a, b) => a + b, 0) /
              group.resolvedDurationsSec.length,
          )
        : null;

    const slaStatus: SlaStatus =
      avgExactUptimePct === null
        ? 'no_data'
        : avgExactUptimePct >= exactTargetPct - 1e-9
          ? 'met'
          : 'breached';

    locationRows.push({
      location,
      deviceCount: group.rows.length,
      metCount,
      breachedCount,
      noDataCount,
      uptimePct: avgUptimePct,
      siteOutageSeconds,
      totalDeviceDowntimeSeconds,
      incidentCount,
      slowCount,
      mttrSeconds,
      slaStatus,
    });
  }

  locationRows.sort((a, b) => {
    const rDiff = statusRank[a.slaStatus] - statusRank[b.slaStatus];
    if (rDiff !== 0) return rDiff;
    if (a.uptimePct !== null && b.uptimePct !== null && a.uptimePct !== b.uptimePct) {
      return a.uptimePct - b.uptimePct;
    }
    return a.location.localeCompare(b.location, 'id');
  });

  const devicesWithData = deviceRows.filter((d) => d.uptimePct !== null);
  const overallUptimePct =
    devicesWithData.length > 0
      ? roundPct(
          devicesWithData.reduce((acc, d) => acc + (d.uptimePct ?? 0), 0) /
            devicesWithData.length,
        )
      : null;

  const avgMttrSeconds =
    allResolvedDurationsSec.length > 0
      ? Math.round(
          allResolvedDurationsSec.reduce((a, b) => a + b, 0) /
            allResolvedDurationsSec.length,
        )
      : null;

  return {
    from: fromDate.toISOString(),
    to: toDate.toISOString(),
    periodSeconds,
    mode,
    targetPct,
    monthlyAllowanceSeconds,
    activeMonitoringSeconds,
    monitoringCoveragePct,
    summary: {
      overallUptimePct,
      totalDevices: deviceRows.length,
      metDevices: deviceRows.filter((d) => d.slaStatus === 'met').length,
      breachedDevices: deviceRows.filter((d) => d.slaStatus === 'breached').length,
      noDataDevices: deviceRows.filter((d) => d.slaStatus === 'no_data').length,
      totalLocations: locationRows.length,
      metLocations: locationRows.filter((l) => l.slaStatus === 'met').length,
      breachedLocations: locationRows.filter((l) => l.slaStatus === 'breached').length,
      totalIncidents: deviceRows.reduce((acc, d) => acc + d.incidentCount, 0),
      totalDowntimeSeconds: deviceRows.reduce((acc, d) => acc + d.downtimeSeconds, 0),
      avgMttrSeconds,
    },
    devices: deviceRows,
    locations: locationRows,
  };
}
