import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import * as echarts from 'echarts';
import {
  formatTrafficBytes,
  formatTrafficMbps,
  type CounterWidth,
  type TrafficSamplePoint,
} from '../types/monitoring';

export interface VisibleTimeRange {
  startMs: number;
  endMs: number;
  isZoomed: boolean;
  scale: number;
}

export interface BidirectionalTrafficChartHandle {
  resetZoom: () => void;
}

interface BidirectionalTrafficChartProps {
  samples: TrafficSamplePoint[];
  fromIso: string;
  toIso: string;
  speedMbps: number | null;
  height?: number;
  onVisibleRangeChange?: (range: VisibleTimeRange) => void;
}

const GRID_TOP = 24;
const GRID_RIGHT = 18;
const GRID_BOTTOM = 34;
const GRID_LEFT = 64;
const MIN_ZOOM_SPAN_MS = 10 * 60 * 1000; // 10 minutes max zoom-in

function formatTooltipTimestamp(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatAxisTime(ms: number, spanMs: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  if (spanMs > 36 * 3600 * 1000) {
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  if (spanMs <= 45 * 60 * 1000) {
    return d.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeVisibleYBounds(
  parsedPoints: Array<{ ts: number; inVal: number | null; outVal: number | null }>,
  startMs: number,
  endMs: number,
): { min: number; max: number } {
  let maxIn = 0;
  let maxOut = 0;

  for (const pt of parsedPoints) {
    if (pt.ts < startMs || pt.ts > endMs) continue;
    if (pt.inVal !== null && pt.inVal > maxIn) maxIn = pt.inVal;
    if (pt.outVal !== null && Math.abs(pt.outVal) > maxOut) maxOut = Math.abs(pt.outVal);
  }

  if (maxIn === 0 && maxOut === 0) {
    return { min: -1_000_000, max: 1_000_000 };
  }

  const paddedIn = maxIn > 0 ? maxIn * 1.15 : Math.max(100_000, maxOut * 0.25);
  const paddedOut = maxOut > 0 ? maxOut * 1.15 : Math.max(100_000, maxIn * 0.25);
  return {
    min: -paddedOut,
    max: paddedIn,
  };
}

export const BidirectionalTrafficChart = forwardRef<
  BidirectionalTrafficChartHandle,
  BidirectionalTrafficChartProps
>(function BidirectionalTrafficChart(
  { samples, fromIso, toIso, speedMbps, height = 290, onVisibleRangeChange },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [isDark, setIsDark] = useState(() =>
    document.documentElement.classList.contains('dark'),
  );
  const [isZoomed, setIsZoomed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const parsedPointsRef = useRef<
    Array<{ ts: number; inVal: number | null; outVal: number | null }>
  >([]);
  const fullRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const currentRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const targetRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const lastNotifyTimeRef = useRef<number>(0);
  const onVisibleRangeChangeRef = useRef(onVisibleRangeChange);
  onVisibleRangeChangeRef.current = onVisibleRangeChange;

  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startRange: { start: number; end: number };
    plotWidth: number;
  } | null>(null);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  const cancelAnimation = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const emitVisibleRange = useCallback(
    (startMs: number, endMs: number, force = false) => {
      const full = fullRangeRef.current;
      const fullSpan = Math.max(1, full.end - full.start);
      const span = Math.max(1, endMs - startMs);
      const zoomed = span < fullSpan * 0.995;
      const scale = Math.max(1, Math.round((fullSpan / span) * 10) / 10);

      setIsZoomed((prev) => (prev !== zoomed ? zoomed : prev));

      const now = performance.now();
      if (!force && now - lastNotifyTimeRef.current < 48) return;
      lastNotifyTimeRef.current = now;

      onVisibleRangeChangeRef.current?.({
        startMs,
        endMs,
        isZoomed: zoomed,
        scale: zoomed ? scale : 1,
      });
    },
    [],
  );

  const applyChartDomain = useCallback((startMs: number, endMs: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const spanMs = Math.max(1, endMs - startMs);
    const yBounds = computeVisibleYBounds(parsedPointsRef.current, startMs, endMs);

    chart.setOption(
      {
        xAxis: {
          min: startMs,
          max: endMs,
          axisLabel: {
            formatter: (val: number) => formatAxisTime(val, spanMs),
          },
        },
        yAxis: {
          min: yBounds.min,
          max: yBounds.max,
        },
      },
      { notMerge: false, lazyUpdate: true },
    );
  }, []);

  const animateToTarget = useCallback(() => {
    cancelAnimation();
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      const target = targetRangeRef.current;
      currentRangeRef.current = { ...target };
      applyChartDomain(target.start, target.end);
      emitVisibleRange(target.start, target.end, true);
      return;
    }

    lastFrameTimeRef.current = performance.now();
    const step = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastFrameTimeRef.current) / 1000));
      lastFrameTimeRef.current = now;

      const cur = currentRangeRef.current;
      const target = targetRangeRef.current;
      const fullSpan = Math.max(1, fullRangeRef.current.end - fullRangeRef.current.start);
      const tolerance = Math.max(250, fullSpan * 0.0004);

      const diffStart = target.start - cur.start;
      const diffEnd = target.end - cur.end;

      if (Math.abs(diffStart) <= tolerance && Math.abs(diffEnd) <= tolerance) {
        currentRangeRef.current = { start: target.start, end: target.end };
        applyChartDomain(target.start, target.end);
        emitVisibleRange(target.start, target.end, true);
        rafIdRef.current = null;
        return;
      }

      const alpha = 1 - Math.exp(-dtSec * 20);
      const nextStart = cur.start + diffStart * alpha;
      const nextEnd = cur.end + diffEnd * alpha;
      currentRangeRef.current = { start: nextStart, end: nextEnd };

      applyChartDomain(nextStart, nextEnd);
      emitVisibleRange(nextStart, nextEnd, false);
      rafIdRef.current = requestAnimationFrame(step);
    };

    rafIdRef.current = requestAnimationFrame(step);
  }, [applyChartDomain, cancelAnimation, emitVisibleRange]);

  const resetZoom = useCallback(() => {
    const full = fullRangeRef.current;
    if (full.end <= full.start) return;
    targetRangeRef.current = { start: full.start, end: full.end };
    animateToTarget();
  }, [animateToTarget]);

  useImperativeHandle(
    ref,
    () => ({
      resetZoom,
    }),
    [resetZoom],
  );

  // Initialize ECharts instance
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const instance = echarts.init(el);
    chartRef.current = instance;

    const resizeObserver = new ResizeObserver(() => {
      instance.resize();
    });
    resizeObserver.observe(el);

    return () => {
      cancelAnimation();
      resizeObserver.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [cancelAnimation]);

  // Render full chart series & reset active domain when data/window changes
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    cancelAnimation();

    const parsedFrom = new Date(fromIso).getTime();
    const parsedTo = new Date(toIso).getTime();

    const inData: Array<[number, number | null]> = [];
    const outData: Array<[number, number | null]> = [];
    const parsedPoints: Array<{ ts: number; inVal: number | null; outVal: number | null }> = [];
    const metaByTs = new Map<
      number,
      {
        inBps: number | null;
        outBps: number | null;
        inErrors: number | null;
        outErrors: number | null;
        intervalSec: number | null;
        inBytes: number | null;
        outBytes: number | null;
        counterWidth: CounterWidth | null;
      }
    >();

    let minDataTs = Infinity;
    let maxDataTs = -Infinity;

    for (const pt of samples) {
      const ts = new Date(pt.recordedAt).getTime();
      if (!Number.isFinite(ts)) continue;
      if (ts < minDataTs) minDataTs = ts;
      if (ts > maxDataTs) maxDataTs = ts;
      const inVal = pt.inBps !== null && Number.isFinite(pt.inBps) ? pt.inBps : null;
      const outVal =
        pt.outBps !== null && Number.isFinite(pt.outBps) ? -Math.abs(pt.outBps) : null;
      inData.push([ts, inVal]);
      outData.push([ts, outVal]);
      parsedPoints.push({ ts, inVal, outVal });
      metaByTs.set(ts, {
        inBps: inVal,
        outBps: pt.outBps,
        inErrors: pt.inErrors,
        outErrors: pt.outErrors,
        intervalSec: pt.intervalSec ?? null,
        inBytes: pt.inBytes ?? null,
        outBytes: pt.outBytes ?? null,
        counterWidth: pt.counterWidth ?? null,
      });
    }

    parsedPointsRef.current = parsedPoints;

    const fullStart = Number.isFinite(parsedFrom)
      ? parsedFrom
      : Number.isFinite(minDataTs)
        ? minDataTs
        : Date.now() - 3600_000;
    const fullEnd = Number.isFinite(parsedTo)
      ? parsedTo
      : Number.isFinite(maxDataTs)
        ? maxDataTs
        : Date.now();

    const fullSpan = Math.max(1, fullEnd - fullStart);
    const prevFull = fullRangeRef.current;
    const prevFullSpan = prevFull.end - prevFull.start;
    const prevCur = currentRangeRef.current;
    const wasZoomed = prevFullSpan > 0 && prevCur.end - prevCur.start < prevFullSpan * 0.995;
    const samePresetScale =
      prevFullSpan > 0 && Math.abs(fullSpan - prevFullSpan) <= 120_000;

    let initStart = fullStart;
    let initEnd = fullEnd;
    if (wasZoomed && samePresetScale && prevCur.end > fullStart && prevCur.start < fullEnd) {
      const preservedSpan = Math.min(fullSpan, prevCur.end - prevCur.start);
      initStart = Math.max(fullStart, Math.min(fullEnd - preservedSpan, prevCur.start));
      initEnd = Math.min(fullEnd, initStart + preservedSpan);
    }

    fullRangeRef.current = { start: fullStart, end: fullEnd };
    currentRangeRef.current = { start: initStart, end: initEnd };
    targetRangeRef.current = { start: initStart, end: initEnd };

    const initSpan = Math.max(1, initEnd - initStart);
    const yBounds = computeVisibleYBounds(parsedPoints, initStart, initEnd);

    const inColor = isDark ? '#22C55E' : '#10B981';
    const outColor = isDark ? '#60A5FA' : '#3B82F6';
    const axisLabelColor = isDark ? '#94A3B8' : '#64748B';
    const splitLineColor = isDark ? '#1E2F47' : '#E2E8F0';
    const zeroLineColor = isDark ? '#475569' : '#94A3B8';
    const tooltipBg = isDark ? '#0D1A2B' : '#F8FAFC';
    const tooltipBorder = isDark ? '#2C4364' : '#CBD5E1';
    const tooltipText = isDark ? '#F1F5F9' : '#0F172A';
    const capacityBps = speedMbps && speedMbps > 0 ? speedMbps * 1_000_000 : null;

    chart.setOption(
      {
        animation: false,
        grid: {
          top: GRID_TOP,
          right: GRID_RIGHT,
          bottom: GRID_BOTTOM,
          left: GRID_LEFT,
        },
        tooltip: {
          trigger: 'axis',
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          borderWidth: 1,
          padding: [10, 12],
          textStyle: {
            color: tooltipText,
            fontSize: 12,
            fontFamily: 'Public Sans, system-ui, sans-serif',
          },
          axisPointer: {
            type: 'line',
            lineStyle: {
              color: isDark ? '#475569' : '#94A3B8',
              width: 1,
              type: 'dashed',
            },
          },
          formatter: (params: unknown) => {
            if (dragStateRef.current?.active) return '';
            const list = Array.isArray(params) ? params : [];
            if (list.length === 0) return '';
            const first = list[0] as { value?: [number, number | null] };
            const ts = Array.isArray(first?.value) ? Number(first.value[0]) : NaN;
            if (!Number.isFinite(ts)) return '';
            const meta = metaByTs.get(ts);
            const inBps = meta?.inBps ?? null;
            const outBps = meta?.outBps ?? null;

            const utilSuffix = (val: number | null) => {
              if (val === null || !capacityBps) return '';
              const pct = ((val / capacityBps) * 100).toFixed(1);
              return ` (${pct}%)`;
            };

            const timeLabel = escapeHtml(formatTooltipTimestamp(ts));
            if (inBps === null && outBps === null) {
              const gapReason =
                meta?.intervalSec && meta.intervalSec > 120
                  ? `Celah data (selang ${meta.intervalSec.toFixed(1)} detik &gt; 120 detik), kecepatan tidak dihitung`
                  : 'Tidak ada data / celah sampel';
              return `
                <div style="font-variant-numeric: tabular-nums;">
                  <div style="font-weight:600;margin-bottom:4px;">${timeLabel}</div>
                  <div style="color:${axisLabelColor};">${gapReason}</div>
                </div>
              `;
            }

            const errNote =
              (meta?.inErrors ?? 0) > 0 || (meta?.outErrors ?? 0) > 0
                ? `<div style="margin-top:4px;font-size:11px;color:#D97706;">Error paket: IN ${meta?.inErrors ?? 0} / OUT ${meta?.outErrors ?? 0}</div>`
                : '';

            const metaDetails: string[] = [];
            if (meta?.intervalSec !== null && meta?.intervalSec !== undefined) {
              metaDetails.push(`Interval ${meta.intervalSec.toFixed(1)} d`);
            }
            if (meta?.counterWidth) {
              metaDetails.push(
                meta.counterWidth === '32bit' ? 'Counter 32-bit (fallback)' : 'Counter 64-bit',
              );
            }
            if (meta?.inBytes !== null && meta?.inBytes !== undefined && meta?.outBytes !== null && meta?.outBytes !== undefined) {
              metaDetails.push(
                `Byte IN ${escapeHtml(formatTrafficBytes(meta.inBytes))} / OUT ${escapeHtml(formatTrafficBytes(meta.outBytes))}`,
              );
            }
            const metaLine =
              metaDetails.length > 0
                ? `<div style="margin-top:5px;padding-top:4px;border-top:1px solid ${tooltipBorder};font-size:11px;color:${axisLabelColor};">${escapeHtml(metaDetails.join(' · '))}</div>`
                : '';

            return `
              <div style="font-variant-numeric: tabular-nums;min-width:215px;">
                <div style="font-weight:600;margin-bottom:6px;font-size:11px;color:${axisLabelColor};">${timeLabel}</div>
                <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;">
                  <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${inColor};margin-right:6px;"></span>IN (Download)</span>
                  <strong>${escapeHtml(formatTrafficMbps(inBps))}${escapeHtml(utilSuffix(inBps))}</strong>
                </div>
                <div style="display:flex;justify-content:space-between;gap:14px;">
                  <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${outColor};margin-right:6px;"></span>OUT (Upload)</span>
                  <strong>${escapeHtml(formatTrafficMbps(outBps))}${escapeHtml(utilSuffix(outBps))}</strong>
                </div>
                ${errNote}
                ${metaLine}
              </div>
            `;
          },
        },
        xAxis: {
          type: 'time',
          min: initStart,
          max: initEnd,
          boundaryGap: false,
          axisLine: {
            lineStyle: { color: splitLineColor },
          },
          axisTick: {
            show: true,
            lineStyle: { color: splitLineColor },
          },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: (val: number) => formatAxisTime(val, initSpan),
          },
          splitLine: {
            show: true,
            lineStyle: {
              color: splitLineColor,
              type: 'dashed',
              opacity: 0.45,
            },
          },
        },
        yAxis: {
          type: 'value',
          name: 'Mbps',
          nameLocation: 'end',
          nameGap: 8,
          min: yBounds.min,
          max: yBounds.max,
          nameTextStyle: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            align: 'right',
            padding: [0, 6, 0, 0],
          },
          splitNumber: 6,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: (val: number) => formatTrafficMbps(Math.abs(val), true),
          },
          splitLine: {
            lineStyle: {
              color: splitLineColor,
              width: 1,
            },
          },
        },
        series: [
          {
            name: 'IN',
            type: 'line',
            showSymbol: false,
            symbol: 'circle',
            symbolSize: 5,
            connectNulls: false,
            lineStyle: {
              width: 1.5,
              color: inColor,
            },
            itemStyle: {
              color: inColor,
            },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: isDark ? 'rgba(34, 197, 94, 0.34)' : 'rgba(16, 185, 129, 0.30)' },
                { offset: 1, color: isDark ? 'rgba(34, 197, 94, 0.04)' : 'rgba(16, 185, 129, 0.04)' },
              ]),
            },
            markLine: {
              silent: true,
              symbol: 'none',
              lineStyle: {
                color: zeroLineColor,
                width: 1.25,
                type: 'solid',
              },
              label: { show: false },
              data: [{ yAxis: 0 }],
            },
            data: inData,
          },
          {
            name: 'OUT',
            type: 'line',
            showSymbol: false,
            symbol: 'circle',
            symbolSize: 5,
            connectNulls: false,
            lineStyle: {
              width: 1.5,
              color: outColor,
            },
            itemStyle: {
              color: outColor,
            },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 1, 0, 0, [
                { offset: 0, color: isDark ? 'rgba(96, 165, 250, 0.38)' : 'rgba(59, 130, 246, 0.34)' },
                { offset: 1, color: isDark ? 'rgba(96, 165, 250, 0.05)' : 'rgba(59, 130, 246, 0.05)' },
              ]),
            },
            data: outData,
          },
        ],
      },
      { notMerge: true },
    );

    emitVisibleRange(initStart, initEnd, true);
  }, [samples, fromIso, toIso, speedMbps, isDark, cancelAnimation, emitVisibleRange]);

  // Cursor-anchored Ctrl/Cmd + Wheel zoom & drag-to-pan listeners
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      const full = fullRangeRef.current;
      const fullSpan = full.end - full.start;
      if (fullSpan <= 0) return;

      const minSpan = Math.min(fullSpan, MIN_ZOOM_SPAN_MS);
      const target = targetRangeRef.current;
      const currentSpan = Math.max(minSpan, target.end - target.start);

      const rect = el.getBoundingClientRect();
      const plotWidth = Math.max(1, rect.width - GRID_LEFT - GRID_RIGHT);
      const offsetX = e.clientX - rect.left;
      const ratio = Math.min(1, Math.max(0, (offsetX - GRID_LEFT) / plotWidth));
      const anchorTs = target.start + ratio * currentSpan;

      const normalizedDelta =
        e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
      const clampedDelta = Math.max(-240, Math.min(240, normalizedDelta));
      if (clampedDelta === 0) return;

      const scaleFactor = Math.exp(clampedDelta * 0.0024);
      let nextSpan = Math.min(fullSpan, Math.max(minSpan, currentSpan * scaleFactor));

      if (nextSpan >= fullSpan * 0.995) {
        targetRangeRef.current = { start: full.start, end: full.end };
        animateToTarget();
        return;
      }

      let nextStart = anchorTs - ratio * nextSpan;
      let nextEnd = nextStart + nextSpan;

      if (nextStart < full.start) {
        nextStart = full.start;
        nextEnd = Math.min(full.end, nextStart + nextSpan);
      }
      if (nextEnd > full.end) {
        nextEnd = full.end;
        nextStart = Math.max(full.start, nextEnd - nextSpan);
      }

      targetRangeRef.current = { start: nextStart, end: nextEnd };
      animateToTarget();
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const full = fullRangeRef.current;
      const fullSpan = full.end - full.start;
      const cur = currentRangeRef.current;
      if (cur.end - cur.start >= fullSpan * 0.995) return;

      const rect = el.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      if (offsetX < GRID_LEFT || offsetX > rect.width - GRID_RIGHT) return;

      cancelAnimation();
      const plotWidth = Math.max(1, rect.width - GRID_LEFT - GRID_RIGHT);
      dragStateRef.current = {
        active: true,
        startX: e.clientX,
        startRange: { ...cur },
        plotWidth,
      };
      setIsDragging(true);
      chartRef.current?.dispatchAction({ type: 'hideTip' });
    };

    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag?.active) return;

      const full = fullRangeRef.current;
      const span = drag.startRange.end - drag.startRange.start;
      const dx = e.clientX - drag.startX;
      const dtMs = -(dx / drag.plotWidth) * span;

      let nextStart = drag.startRange.start + dtMs;
      let nextEnd = nextStart + span;

      if (nextStart < full.start) {
        nextStart = full.start;
        nextEnd = nextStart + span;
      }
      if (nextEnd > full.end) {
        nextEnd = full.end;
        nextStart = nextEnd - span;
      }

      currentRangeRef.current = { start: nextStart, end: nextEnd };
      targetRangeRef.current = { start: nextStart, end: nextEnd };
      applyChartDomain(nextStart, nextEnd);
      emitVisibleRange(nextStart, nextEnd, false);
    };

    const handlePointerUp = () => {
      if (!dragStateRef.current?.active) return;
      dragStateRef.current = null;
      setIsDragging(false);
      const cur = currentRangeRef.current;
      emitVisibleRange(cur.start, cur.end, true);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [animateToTarget, applyChartDomain, cancelAnimation, emitVisibleRange]);

  return (
    <div
      ref={containerRef}
      onDoubleClick={() => {
        if (isZoomed) resetZoom();
      }}
      style={{ height: `${height}px` }}
      className={`w-full select-none ${
        isDragging ? 'cursor-grabbing' : isZoomed ? 'cursor-grab' : 'cursor-crosshair'
      }`}
      aria-label="Grafik traffic router dua arah IN dan OUT. Gunakan Ctrl dan Scroll untuk zoom."
    />
  );
});
