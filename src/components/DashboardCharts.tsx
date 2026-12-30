import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ClipboardList,
  PieChart,
  RotateCcw,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import { useMountEaseOut } from '../lib/useMountEaseOut';
import {
  formatDurationCompact,
  formatIsoDateTimeWib,
  TICKET_STATUS_LABELS,
  type DashboardCategoryItem,
  type DashboardChartRange,
  type DashboardChartsResponse,
  type DashboardDonutCategoryKey,
  type Ticket,
  type UpDownEventItem,
  type UpDownEventsResponse,
} from '../types/monitoring';

interface IncidentHistoryCardProps {
  data: DashboardChartsResponse | null;
  loading: boolean;
  error: string | null;
  range: DashboardChartRange;
  onRangeChange: (nextRange: DashboardChartRange) => void;
  onRetry: () => void;
}

interface RecentUpDownActivityCardProps {
  refreshKey?: number;
  onOpenUpDown?: () => void;
  onSelectEvent?: (event: UpDownEventItem) => void;
}

interface RecentTicketsActivityCardProps {
  refreshKey?: number;
  onOpenTickets?: () => void;
}

interface DeviceCompositionCardProps {
  data: DashboardChartsResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState(() =>
    document.documentElement.classList.contains('dark'),
  );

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

  return isDark;
}

const DONUT_CATEGORY_META: Record<
  DashboardDonutCategoryKey,
  { label: string; lightColor: string; darkColor: string }
> = {
  router: { label: 'Router', lightColor: '#0A589C', darkColor: '#1D4ED8' },
  switch: { label: 'Switch', lightColor: '#0D9488', darkColor: '#0F766E' },
  ap: { label: 'Access Point', lightColor: '#16A34A', darkColor: '#6D28D9' },
  ups: { label: 'UPS', lightColor: '#E5980A', darkColor: '#B45309' },
};

const DONUT_ORDER: DashboardDonutCategoryKey[] = [
  'router',
  'switch',
  'ap',
  'ups',
];

function formatPctLabel(count: number, total: number): string {
  if (total <= 0 || count <= 0) return '0%';
  const raw = (count / total) * 100;
  return `${raw.toFixed(1).replace(/\.0$/, '')}%`;
}

const IncidentBarChart = memo(function IncidentBarChart({
  trends,
  range,
  isDark,
}: {
  trends: DashboardChartsResponse['trends'];
  range: DashboardChartRange;
  isDark: boolean;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const redColor = isDark ? '#BE123C' : '#DC2626';
  const amberColor = isDark ? '#C26D1F' : '#F59E0B';
  const redTextColor = isDark ? '#E15370' : '#DC2626';
  const amberTextColor = isDark ? '#D9822B' : '#D97706';

  const { maxVal, yTicks } = useMemo(() => {
    const rawMax = trends.reduce(
      (m, pt) => Math.max(m, pt.unreachable + pt.slow),
      0,
    );
    const max = Math.max(3, rawMax);
    const step = max <= 6 ? 1 : max <= 12 ? 2 : Math.ceil(max / 5);
    const roundedMax = Math.ceil(max / step) * step;
    const ticks: number[] = [];
    for (let v = 0; v <= roundedMax; v += step) {
      ticks.push(v);
    }
    return { maxVal: roundedMax, yTicks: ticks };
  }, [trends]);

  // Flowing left-to-right stagger across visible non-zero bars (~95ms step)
  const barOrderByIndex = useMemo(() => {
    const orders: number[] = [];
    let next = 0;
    for (const pt of trends) {
      if (pt.unreachable > 0 || pt.slow > 0) {
        orders.push(next);
        next += 1;
      } else {
        orders.push(0);
      }
    }
    return orders;
  }, [trends]);

  const hoveredPoint = hoveredIdx !== null ? trends[hoveredIdx] ?? null : null;
  const barWidthClass = range === '24h' ? 'max-w-[10px]' : 'max-w-[18px]';

  return (
    <div
      className="relative w-full h-[132px] pt-2.5 pb-5 pl-8 pr-2 select-none flex flex-col"
      aria-label="Grafik batang riwayat gangguan"
      onMouseLeave={() => setHoveredIdx(null)}
    >
      {/* Plot Area */}
      <div className="relative w-full flex-1">
        {/* Crisp subtle horizontal gridlines & Y-axis labels */}
        {yTicks.map((tick) => {
          const bottomPct = maxVal > 0 ? (tick / maxVal) * 100 : 0;
          return (
            <div
              key={tick}
              className="pointer-events-none absolute inset-x-0 h-0"
              style={{ bottom: `${bottomPct}%` }}
            >
              <span className="absolute -left-8 top-0 -translate-y-1/2 w-6 text-right text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 leading-none">
                {tick}
              </span>
              <div
                className={`w-full ${
                  tick === 0
                    ? 'border-b border-slate-200 dark:border-white/[0.12]'
                    : 'border-b border-slate-100 dark:border-white/[0.05]'
                }`}
              />
            </div>
          );
        })}

        {/* Slim rounded-pill bars aligned to baseline y = 0 */}
        <div className="absolute inset-0 z-10 flex items-stretch justify-between">
          {trends.map((pt, idx) => {
            const total = pt.unreachable + pt.slow;
            const redPct = maxVal > 0 ? (pt.unreachable / maxVal) * 100 : 0;
            const yellowPct = maxVal > 0 ? (pt.slow / maxVal) * 100 : 0;
            const order = barOrderByIndex[idx] ?? 0;
            const delaySec = Math.min(0.1 + order * 0.09, 0.68);
            const showLabel =
              range === '7d' ? true : idx % 4 === 0 && idx < trends.length - 1;
            const isHovered = hoveredIdx === idx;

            return (
              <div
                key={pt.bucketKey}
                className="relative flex-1 flex flex-col justify-end items-center h-full group"
                onMouseEnter={() => setHoveredIdx(idx)}
              >
                {/* Hover column highlight */}
                {isHovered && (
                  <div
                    className="pointer-events-none absolute inset-x-0.5 inset-y-0 rounded-md bg-slate-900/[0.03] dark:bg-white/[0.03]"
                    aria-hidden="true"
                  />
                )}

                {/* Stacked pill-bar container anchored at bottom (y = 0) */}
                <div
                  className={`relative w-[56%] ${barWidthClass} h-full flex flex-col justify-end items-stretch`}
                >
                  {total > 0 && (
                    <div className="w-full h-full flex flex-col justify-end">
                      {/* Yellow (lambat) pill cap on top */}
                      {pt.slow > 0 && (
                        <motion.div
                          initial={{ height: '0%' }}
                          animate={{ height: `${yellowPct}%` }}
                          transition={{
                            duration: 0.68,
                            delay: pt.unreachable > 0 ? delaySec + 0.08 : delaySec,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          style={{ backgroundColor: amberColor }}
                          className="w-full rounded-t-sm"
                        />
                      )}

                      {/* Red (tidak terjangkau) base segment */}
                      {pt.unreachable > 0 && (
                        <motion.div
                          initial={{ height: '0%' }}
                          animate={{ height: `${redPct}%` }}
                          transition={{
                            duration: 0.68,
                            delay: delaySec,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          style={{ backgroundColor: redColor }}
                          className={`w-full ${pt.slow === 0 ? 'rounded-t-sm' : ''}`}
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* X-axis tick label */}
                {showLabel && (
                  <span className="pointer-events-none absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 whitespace-nowrap leading-none">
                    {pt.label}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Interactive Tooltip */}
        {hoveredPoint && hoveredIdx !== null && (
          <div
            role="status"
            style={{
              left: `${Math.min(
                88,
                Math.max(12, ((hoveredIdx + 0.5) / Math.max(1, trends.length)) * 100),
              )}%`,
            }}
            className="pointer-events-none absolute -top-2 -translate-x-1/2 -translate-y-full z-20 px-2.5 py-2 rounded-md bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.12] text-slate-900 dark:text-[#F0F4F8] whitespace-nowrap text-[11px] min-w-[155px]"
          >
            <div className="font-semibold mb-1 text-slate-900 dark:text-[#F0F4F8]">
              {hoveredPoint.fullLabel}
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Tidak terjangkau</span>
              <strong
                className="font-mono tabular-nums"
                style={{ color: redTextColor }}
              >
                {hoveredPoint.unreachable}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Lambat</span>
              <strong
                className="font-mono tabular-nums"
                style={{ color: amberTextColor }}
              >
                {hoveredPoint.slow}
              </strong>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export function IncidentHistoryCard({
  data,
  loading,
  error,
  range,
  onRangeChange,
  onRetry,
}: IncidentHistoryCardProps) {
  const isDark = useIsDarkMode();
  const trends = data?.trends ?? [];
  const totals = data?.totals ?? { unreachable: 0, slow: 0 };
  const hasTrendIncidents = totals.unreachable > 0 || totals.slow > 0;

  const trendProgress = useMountEaseOut(hasTrendIncidents, 700, 120);
  const animatedUnreachable = Math.round(totals.unreachable * trendProgress);
  const animatedSlow = Math.round(totals.slow * trendProgress);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
      className="min-w-0 w-full py-5 md:pr-5 md:border-r border-slate-200 dark:border-white/[0.08] flex flex-col"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 shrink-0">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400">
            Riwayat Gangguan
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {error ? (
              'Gagal memuat riwayat gangguan'
            ) : hasTrendIncidents ? (
              <>
                <span className="text-[#DC2626] dark:text-[#E15370] font-mono font-semibold">
                  {animatedUnreachable} tidak terjangkau
                </span>
                <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#D97706] dark:text-[#D9822B] font-mono font-semibold">
                  {animatedSlow} lambat
                </span>
              </>
            ) : (
              `Stabil dalam ${range === '7d' ? '7 hari' : '24 jam'} terakhir`
            )}
          </p>
        </div>

        <div
          className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08] rounded-md"
          role="group"
          aria-label="Rentang waktu grafik dashboard"
        >
          {[
            { id: '24h' as const, label: '24 Jam' },
            { id: '7d' as const, label: '7 Hari' },
          ].map((opt) => {
            const active = range === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onRangeChange(opt.id)}
                aria-pressed={active}
                className={`relative px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="incidentRangePill"
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3">
        <AnimatePresence mode="wait">
          {loading && !data ? (
            <motion.div
              key="trend-loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="h-[132px] bg-slate-100/70 dark:bg-[#131922] rounded-md animate-pulse"
            />
          ) : error ? (
            <motion.div
              key="trend-error"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[132px] flex flex-col items-center justify-center text-center gap-2 px-4"
            >
              <BarChart3 className="w-6 h-6 text-slate-300 dark:text-slate-600" />
              <p className="text-xs text-slate-500 dark:text-slate-400">{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Coba Lagi</span>
              </button>
            </motion.div>
          ) : !hasTrendIncidents ? (
            <motion.div
              key={`trend-empty-${range}`}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[132px] flex flex-col items-center justify-center text-center gap-1.5 px-4"
            >
              <CheckCircle2 className="w-5 h-5 text-[#16A34A] dark:text-[#2DD4BF]" />
              <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                Tidak ada gangguan tercatat
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Belum ada kejadian terputus atau lambat dalam{' '}
                {range === '7d' ? '7 hari' : '24 jam'} terakhir.
              </p>
            </motion.div>
          ) : (
            <motion.div
              key={`trend-chart-${range}`}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.2 }}
            >
              <IncidentBarChart
                trends={trends}
                range={range}
                isDark={isDark}
              />
              <div className="mt-2 flex flex-wrap items-center justify-center gap-5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-1.5 rounded-xs bg-[#DC2626] dark:bg-[#BE123C]"
                    aria-hidden="true"
                  />
                  <span>Tidak Terjangkau</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-1.5 rounded-xs bg-[#F59E0B] dark:bg-[#C26D1F]"
                    aria-hidden="true"
                  />
                  <span>Lambat</span>
                </span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

interface AutoPollTimerCardProps {
  secondsLeft: number;
  pollIntervalSec: number;
  nextPollAt?: string | null;
  pollingNow: boolean;
  monitorDisconnected?: boolean;
}

type RgbTuple = [number, number, number];

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

function rgbToCss(rgb: RgbTuple): string {
  return `rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`;
}

function getTimerTargetRgb(
  remainingSec: number,
  isDark: boolean,
  pollingNow: boolean,
  monitorDisconnected: boolean,
): RgbTuple {
  const green: RgbTuple = isDark ? [13, 148, 136] : [22, 163, 74];
  const orange: RgbTuple = isDark ? [224, 122, 34] : [234, 88, 12];
  const red: RgbTuple = isDark ? [225, 29, 72] : [220, 38, 38];
  const blue: RgbTuple = isDark ? [59, 130, 246] : [10, 88, 156];

  if (monitorDisconnected) return orange;
  if (pollingNow) return blue;

  // Smoothstep color phases: 35->30s green->orange, 15->10s orange->red
  if (remainingSec >= 35) return green;
  if (remainingSec > 30) {
    const raw = (35 - remainingSec) / 5;
    const smooth = raw * raw * (3 - 2 * raw);
    return lerpRgb(green, orange, smooth);
  }
  if (remainingSec >= 15) return orange;
  if (remainingSec > 10) {
    const raw = (15 - remainingSec) / 5;
    const smooth = raw * raw * (3 - 2 * raw);
    return lerpRgb(orange, red, smooth);
  }
  return red;
}

export function AutoPollTimerCard({
  secondsLeft,
  pollIntervalSec,
  nextPollAt = null,
  pollingNow,
  monitorDisconnected = false,
}: AutoPollTimerCardProps) {
  const isDark = useIsDarkMode();
  const safeInterval = Math.max(1, pollIntervalSec || 60);
  const clampedSec = Math.max(0, Math.min(safeInterval, Math.round(secondsLeft)));

  const straightLen = 156;
  const arcRadius = 40;
  const perimeter = 2 * straightLen + 2 * Math.PI * arcRadius;
  const stadiumPath =
    'M 132 14 L 210 14 A 40 40 0 0 1 210 94 L 54 94 A 40 40 0 0 1 54 14 Z';

  const arcRef = useRef<SVGPathElement | null>(null);
  const targetEndMsRef = useRef<number>(Date.now() + clampedSec * 1000);
  const visualSecRef = useRef<number>(clampedSec);
  const visualRgbRef = useRef<RgbTuple>(
    getTimerTargetRgb(clampedSec, isDark, pollingNow, monitorDisconnected),
  );
  const stateRef = useRef({
    safeInterval,
    clampedSec,
    isDark,
    pollingNow,
    monitorDisconnected,
  });
  stateRef.current = {
    safeInterval,
    clampedSec,
    isDark,
    pollingNow,
    monitorDisconnected,
  };

  // Sync deadline smoothly without introducing 1-second stutter
  useEffect(() => {
    const now = Date.now();
    if (nextPollAt) {
      const parsed = Date.parse(nextPollAt);
      if (Number.isFinite(parsed) && parsed >= now - 2000) {
        const diffSec = (parsed - now) / 1000;
        if (diffSec <= safeInterval + 2) {
          targetEndMsRef.current = parsed;
          return;
        }
      }
    }
    const currentRemaining = (targetEndMsRef.current - now) / 1000;
    if (Math.abs(currentRemaining - clampedSec) > 1.35) {
      targetEndMsRef.current = now + clampedSec * 1000;
    }
  }, [nextPollAt, clampedSec, safeInterval]);

  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 60 FPS continuous sweep + smooth RGB color interpolation (respects reduced motion)
  useEffect(() => {
    if (prefersReduced) return;

    const applyArc = (sec: number, rgb: RgbTuple, interval: number) => {
      if (!arcRef.current) return;
      const ratio = Math.max(0, Math.min(1, sec / interval));
      arcRef.current.setAttribute(
        'stroke-dashoffset',
        String(perimeter * (1 - ratio)),
      );
      arcRef.current.setAttribute('stroke', rgbToCss(rgb));
    };

    applyArc(visualSecRef.current, visualRgbRef.current, stateRef.current.safeInterval);

    let rafId = 0;
    let lastFrameMs = performance.now();

    const tick = (frameMs: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (frameMs - lastFrameMs) / 1000));
      lastFrameMs = frameMs;

      const s = stateRef.current;
      const rawSec = s.pollingNow
        ? s.safeInterval
        : Math.max(
            0,
            Math.min(s.safeInterval, (targetEndMsRef.current - Date.now()) / 1000),
          );

      // Smoothly ease upward on cycle reset (0 -> 60s), glide linearly while draining
      if (rawSec > visualSecRef.current + 1.2) {
        const refillAlpha = 1 - Math.exp(-dt * 8);
        visualSecRef.current += (rawSec - visualSecRef.current) * refillAlpha;
      } else {
        visualSecRef.current = rawSec;
      }

      const targetRgb = getTimerTargetRgb(
        visualSecRef.current,
        s.isDark,
        s.pollingNow,
        s.monitorDisconnected,
      );
      const colorAlpha = 1 - Math.exp(-dt * 6);
      visualRgbRef.current = lerpRgb(visualRgbRef.current, targetRgb, colorAlpha);

      applyArc(visualSecRef.current, visualRgbRef.current, s.safeInterval);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [perimeter, prefersReduced]);

  const reducedRatio = pollingNow ? 1 : clampedSec / safeInterval;
  const reducedDashOffset = perimeter * (1 - reducedRatio);
  const reducedStroke = rgbToCss(
    getTimerTargetRgb(clampedSec, isDark, pollingNow, monitorDisconnected),
  );

  const housingFill = isDark ? '#090C11' : '#F8FAFC';
  const housingBorder = isDark ? 'rgba(255,255,255,0.09)' : '#E2E8F0';
  const trackStroke = isDark ? '#232A35' : '#E2E8F0';

  const intervalBadgeLabel = monitorDisconnected
    ? 'Ditahan'
    : pollingNow
      ? 'Memindai'
      : `${safeInterval} detik`;

  const intervalBadgeTone = monitorDisconnected
    ? 'text-[#B45309] dark:text-[#E5A04C] bg-[#D97706]/10 dark:bg-[#C26D1F]/15 border-[#D97706]/30 dark:border-[#C26D1F]/35'
    : pollingNow
      ? 'text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/15 border-[#0A589C]/25 dark:border-[#3B82F6]/30'
      : 'text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-[#131922] border-slate-200 dark:border-white/[0.08]';

  const unitLabel = monitorDisconnected
    ? 'Ditahan'
    : pollingNow
      ? 'Memindai'
      : 'Detik';

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
      className="min-w-0 w-full py-5 md:pl-5 border-t md:border-t-0 border-slate-200 dark:border-white/[0.08] flex flex-col justify-between"
    >
      <div className="flex items-center justify-between gap-2 shrink-0">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 truncate">
          Cek Otomatis
        </h2>
        <span
          className={`px-2 py-0.5 rounded-md border text-[10.5px] font-mono font-medium tabular-nums whitespace-nowrap shrink-0 transition-colors ${intervalBadgeTone}`}
        >
          {intervalBadgeLabel}
        </span>
      </div>

      <div className="flex-1 flex items-center justify-center py-4">
        <div
          className="relative w-full max-w-[264px] aspect-[264/108] flex items-center justify-center"
          role="timer"
          aria-live="off"
          aria-label={`Cek otomatis dalam ${clampedSec} detik`}
        >
          <svg
            viewBox="0 0 264 108"
            className="w-full h-full"
            aria-hidden="true"
          >
            {/* Outer matte capsule bezel */}
            <rect
              x="2"
              y="2"
              width="260"
              height="104"
              rx="52"
              fill={housingFill}
              stroke={housingBorder}
              strokeWidth="1.25"
            />
            {/* Recessed track */}
            <path
              d={stadiumPath}
              fill="none"
              stroke={trackStroke}
              strokeWidth="9"
              strokeLinecap="round"
            />
            {/* Smooth 60fps progress stroke */}
            <path
              ref={arcRef}
              d={stadiumPath}
              fill="none"
              stroke={prefersReduced ? reducedStroke : undefined}
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={perimeter}
              strokeDashoffset={prefersReduced ? reducedDashOffset : undefined}
            />
          </svg>

          <div className="pointer-events-none absolute inset-0 flex items-baseline justify-center gap-2 px-6">
            <span className="self-center flex items-baseline gap-2">
              <span className="text-[34px] font-display font-bold font-mono tabular-nums tracking-tight text-slate-900 dark:text-[#F0F4F8] leading-none">
                {String(clampedSec).padStart(2, '0')}
              </span>
              <span className="text-[13px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                {unitLabel}
              </span>
            </span>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

function formatShortWibTime(isoValue: string): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return '-';
  const wibMs = date.getTime() + 7 * 60 * 60 * 1000;
  const wib = new Date(wibMs);
  const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mi = String(wib.getUTCMinutes()).padStart(2, '0');
  const sameDay =
    wib.getUTCFullYear() === nowWib.getUTCFullYear() &&
    wib.getUTCMonth() === nowWib.getUTCMonth() &&
    wib.getUTCDate() === nowWib.getUTCDate();
  if (sameDay) return `${hh}:${mi}`;
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

export function RecentUpDownActivityCard({
  refreshKey = 0,
  onOpenUpDown,
  onSelectEvent,
}: RecentUpDownActivityCardProps) {
  const [data, setData] = useState<UpDownEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const dataRef = useRef<UpDownEventsResponse | null>(null);

  const loadRecent = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (!silent) {
      setLoading(true);
      setError(null);
    }

    try {
      const res = await authFetch(
        '/api/updown-events?page=1&pageSize=10&sortBy=occurredAt&sortDir=desc',
        { signal: controller.signal },
      );
      const payload = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok) {
        if (!silent || !dataRef.current) {
          setError(payload.error ?? 'Gagal memuat aktivitas Up/Down terbaru.');
        }
        return;
      }
      setError(null);
      dataRef.current = payload as UpDownEventsResponse;
      setData(payload as UpDownEventsResponse);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      if (!silent || !dataRef.current) {
        setError('Gagal terhubung ke server saat memuat aktivitas Up/Down.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadRecent(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadRecent]);

  const seenRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === seenRefreshKeyRef.current) return;
    seenRefreshKeyRef.current = refreshKey;
    loadRecent(true);
  }, [refreshKey, loadRecent]);

  const events = data?.events ?? [];

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
      className="min-w-0 pt-5 pb-5 md:pr-5 md:border-r border-slate-200 dark:border-white/[0.08] flex flex-col justify-between"
    >
      <div className="flex items-center justify-between gap-2 shrink-0">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 truncate">
          Aktivitas Up/Down
        </h2>

        {onOpenUpDown && (
          <button
            type="button"
            onClick={onOpenUpDown}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-[#0A589C] dark:text-slate-400 dark:hover:text-[#60A5FA] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-white/[0.04] rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Semua</span>
            <ArrowUpRight className="w-3 h-3" />
          </button>
        )}
      </div>

      <div className="mt-3">
        <AnimatePresence mode="wait">
          {loading && !data ? (
            <motion.div
              key="updown-loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="h-[170px] flex flex-col justify-between py-1"
            >
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="h-7 bg-slate-100/70 dark:bg-[#131922] rounded animate-pulse"
                />
              ))}
            </motion.div>
          ) : error ? (
            <motion.div
              key="updown-error"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[170px] flex flex-col items-center justify-center text-center gap-2 px-3"
            >
              <Activity className="w-5 h-5 text-slate-300 dark:text-slate-600" />
              <p className="text-xs text-slate-500 dark:text-slate-400">{error}</p>
              <button
                type="button"
                onClick={() => loadRecent(false)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Coba Lagi</span>
              </button>
            </motion.div>
          ) : events.length === 0 ? (
            <motion.div
              key="updown-empty"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[170px] flex flex-col items-center justify-center text-center gap-1.5 px-3"
            >
              <CheckCircle2 className="w-5 h-5 text-[#16A34A] dark:text-[#2DD4BF]" />
              <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                Belum ada event Up/Down
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Perubahan status perangkat akan muncul otomatis.
              </p>
            </motion.div>
          ) : (
            <motion.div
              key="updown-list"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[170px] overflow-y-auto overflow-x-hidden smooth-scroll pr-1 divide-y divide-slate-200/80 dark:divide-white/[0.06] border-t border-slate-200/70 dark:border-white/[0.06]"
            >
              {events.map((ev) => {
                const isDown = ev.eventType === 'DOWN';
                const isUp = ev.eventType === 'UP';
                const isSnmpDown = ev.eventType === 'SNMP_DOWN';
                const badgeClass = isDown
                  ? 'text-[#DC2626] dark:text-[#E15370] bg-[#DC2626]/[0.08] dark:bg-[#BE123C]/15 border-[#DC2626]/25 dark:border-[#BE123C]/35'
                  : isUp
                    ? 'text-[#1B6B3A] dark:text-[#2DD4BF] bg-[#16A34A]/[0.08] dark:bg-[#0D9488]/15 border-[#16A34A]/25 dark:border-[#0D9488]/35'
                    : isSnmpDown
                      ? 'text-[#D97706] dark:text-[#D9822B] bg-[#D97706]/[0.08] dark:bg-[#C26D1F]/15 border-[#D97706]/25 dark:border-[#C26D1F]/35'
                      : 'text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/[0.08] dark:bg-[#1D4ED8]/15 border-[#0A589C]/25 dark:border-[#3B82F6]/35';

                const badgeLabel = isDown
                  ? 'DOWN'
                  : isUp
                    ? 'UP'
                    : isSnmpDown
                      ? 'SNMP DOWN'
                      : 'SNMP UP';

                const isOngoing = Boolean(ev.isOngoingDown || ev.isOngoingSnmpDown);
                const durationLabel = isOngoing
                  ? 'Aktif'
                  : ev.durationSeconds !== null
                    ? formatDurationCompact(ev.durationSeconds)
                    : null;

                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => (onSelectEvent ? onSelectEvent(ev) : onOpenUpDown?.())}
                    title={`${ev.deviceName} · ${ev.location || ev.host} · ${formatIsoDateTimeWib(ev.occurredAt)} WIB`}
                    className="w-full h-[34px] px-1 flex items-center justify-between gap-2 text-left rounded hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`inline-flex items-center justify-center gap-1 w-[84px] px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded shrink-0 whitespace-nowrap ${badgeClass}`}
                      >
                        {isDown || isSnmpDown ? (
                          <ArrowDown className="w-2.5 h-2.5 shrink-0" />
                        ) : (
                          <ArrowUp className="w-2.5 h-2.5 shrink-0" />
                        )}
                        <span>{badgeLabel}</span>
                      </span>
                      <p className="text-xs font-medium text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] truncate transition-colors">
                        {ev.deviceName}
                      </p>
                      <span className="hidden 2xl:inline text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate max-w-[90px] shrink-0">
                        {ev.location || ev.host}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] tabular-nums">
                      {durationLabel && (
                        <span
                          className={
                            isOngoing
                              ? isSnmpDown
                                ? 'text-[#D97706] dark:text-[#D9822B] font-semibold'
                                : 'text-[#DC2626] dark:text-[#E15370] font-semibold'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {durationLabel}
                        </span>
                      )}
                      <span className="text-slate-400 dark:text-slate-500">
                        {formatShortWibTime(ev.occurredAt)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

export function RecentTicketsActivityCard({
  refreshKey = 0,
  onOpenTickets,
}: RecentTicketsActivityCardProps) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const ticketsRef = useRef<Ticket[] | null>(null);

  const loadTickets = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (!silent) {
      setLoading(true);
      setError(null);
    }

    try {
      const res = await authFetch('/api/tickets', { signal: controller.signal });
      const payload = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok || !Array.isArray(payload.tickets)) {
        if (!silent || !ticketsRef.current) {
          setError(payload.error ?? 'Gagal memuat riwayat tiket.');
        }
        return;
      }
      setError(null);
      ticketsRef.current = payload.tickets as Ticket[];
      setTickets(payload.tickets as Ticket[]);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      if (!silent || !ticketsRef.current) {
        setError('Gagal terhubung ke server saat memuat tiket.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadTickets(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadTickets]);

  const seenRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === seenRefreshKeyRef.current) return;
    seenRefreshKeyRef.current = refreshKey;
    loadTickets(true);
  }, [refreshKey, loadTickets]);

  const list = tickets ?? [];
  const recentTickets = list.slice(0, 15);
  const openCount = list.filter((t) => t.status === 'open').length;
  const inProgressCount = list.filter((t) => t.status === 'in_progress').length;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.14, ease: [0.22, 1, 0.36, 1] }}
      className="min-w-0 pt-5 pb-5 md:pl-5 border-t md:border-t-0 border-slate-200 dark:border-white/[0.08] flex flex-col justify-between"
    >
      <div className="flex items-start justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 truncate">
            Riwayat Tiket
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {error ? (
              'Gagal memuat tiket'
            ) : tickets ? (
              <>
                <span
                  className={`font-mono font-semibold ${
                    openCount > 0
                      ? 'text-[#D97706] dark:text-[#D9822B]'
                      : 'text-[#1B6B3A] dark:text-[#2DD4BF]'
                  }`}
                >
                  {openCount} menunggu
                </span>
                {inProgressCount > 0 && (
                  <>
                    <span className="mx-1 text-slate-300 dark:text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#0A589C] dark:text-[#60A5FA] font-mono font-semibold">
                      {inProgressCount} ditangani
                    </span>
                  </>
                )}
                <span className="mx-1 text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono">{list.length} total</span>
              </>
            ) : (
              'Catatan gangguan & tindak lanjut'
            )}
          </p>
        </div>

        {onOpenTickets && (
          <button
            type="button"
            onClick={onOpenTickets}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-[#0A589C] dark:text-slate-400 dark:hover:text-[#60A5FA] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-white/[0.04] rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Semua</span>
            <ArrowUpRight className="w-3 h-3" />
          </button>
        )}
      </div>

      <div className="mt-3">
        <AnimatePresence mode="wait">
          {loading && !tickets ? (
            <motion.div
              key="tickets-loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="h-[170px] flex flex-col justify-between py-1"
            >
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="h-7 bg-slate-100/70 dark:bg-[#131922] rounded animate-pulse"
                />
              ))}
            </motion.div>
          ) : error ? (
            <motion.div
              key="tickets-error"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[136px] flex flex-col items-center justify-center text-center gap-2 px-3"
            >
              <ClipboardList className="w-5 h-5 text-slate-300 dark:text-slate-600" />
              <p className="text-xs text-slate-500 dark:text-slate-400">{error}</p>
              <button
                type="button"
                onClick={() => loadTickets(false)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Coba Lagi</span>
              </button>
            </motion.div>
          ) : recentTickets.length === 0 ? (
            <motion.div
              key="tickets-empty"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[136px] flex flex-col items-center justify-center text-center gap-1.5 px-3"
            >
              <ClipboardList className="w-5 h-5 text-slate-300 dark:text-slate-600" />
              <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                Belum ada tiket gangguan
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Tiket gangguan yang dibuat akan tampil di sini.
              </p>
            </motion.div>
          ) : (
            <motion.div
              key="tickets-list"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
              className="h-[136px] overflow-y-auto overflow-x-hidden smooth-scroll pr-1 divide-y divide-slate-200/80 dark:divide-white/[0.06] border-t border-slate-200/70 dark:border-white/[0.06]"
            >
              {recentTickets.map((ticket) => {
                const isResolved = ticket.status === 'resolved';
                const isInProgress = ticket.status === 'in_progress';
                const badgeClass = isResolved
                  ? 'text-[#1B6B3A] dark:text-[#2DD4BF] bg-[#16A34A]/[0.08] dark:bg-[#0D9488]/15 border-[#16A34A]/25 dark:border-[#0D9488]/35'
                  : isInProgress
                    ? 'text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/[0.08] dark:bg-[#1D4ED8]/15 border-[#0A589C]/25 dark:border-[#3B82F6]/35'
                    : 'text-[#D97706] dark:text-[#D9822B] bg-[#D97706]/[0.08] dark:bg-[#C26D1F]/15 border-[#D97706]/25 dark:border-[#C26D1F]/35';

                const badgeLabel = TICKET_STATUS_LABELS[ticket.status] ?? ticket.status;
                const timeIso = ticket.updatedAt || ticket.createdAt;

                return (
                  <button
                    key={ticket.id}
                    type="button"
                    onClick={() => onOpenTickets?.()}
                    title={`${ticket.ticketNumber} · ${ticket.deviceName} (${ticket.deviceIp}) · ${ticket.title} · ${formatIsoDateTimeWib(timeIso)} WIB`}
                    className="w-full h-[34px] px-1 flex items-center justify-between gap-2 text-left rounded hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer group"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`inline-flex items-center justify-center w-[74px] px-1.5 py-0.5 text-[10px] font-mono font-semibold uppercase border rounded shrink-0 whitespace-nowrap ${badgeClass}`}
                      >
                        {badgeLabel}
                      </span>
                      <p className="text-xs font-medium text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] truncate transition-colors">
                        {ticket.title || ticket.deviceName}
                      </p>
                    </div>

                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                      {formatShortWibTime(timeIso)}
                    </span>
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

export function DeviceCompositionCard({
  data,
  loading,
  error,
  onRetry,
}: DeviceCompositionCardProps) {
  const [hoveredCategory, setHoveredCategory] =
    useState<DashboardDonutCategoryKey | null>(null);
  const isDark = useIsDarkMode();

  const categories: DashboardCategoryItem[] = useMemo(() => {
    const byKey = new Map<DashboardDonutCategoryKey, number>();
    for (const item of data?.categoryDistribution ?? []) {
      byKey.set(item.key, item.count);
    }
    return DONUT_ORDER.map((key) => ({
      key,
      label: DONUT_CATEGORY_META[key].label,
      count: byKey.get(key) ?? 0,
    }));
  }, [data?.categoryDistribution]);

  const totalUnits = useMemo(() => {
    if (typeof data?.totalUnits === 'number') return data.totalUnits;
    return categories.reduce((sum, item) => sum + item.count, 0);
  }, [data?.totalUnits, categories]);

  const hasDonutData = Boolean(data) && totalUnits > 0;
  const donutProgress = useMountEaseOut(hasDonutData, 760, 180);
  const animatedTotalUnits = Math.round(totalUnits * donutProgress);
  const activeCategoryCount = useMemo(
    () => categories.filter((c) => c.count > 0).length,
    [categories],
  );

  // Futuristic HUD Orbital Donut geometry
  const donutSize = 158;
  const donutCenter = donutSize / 2;
  const outerOrbitalRadius = 72;
  const donutRadius = 56;
  const innerCoreRadius = 41;
  const donutStroke = 13;
  const donutCircumference = 2 * Math.PI * donutRadius;

  const donutSlices = useMemo(() => {
    if (totalUnits <= 0) return [];
    const active = categories.filter((c) => c.count > 0);
    let cumulativeFrac = 0;

    return active.map((item) => {
      const frac = item.count / totalUnits;
      const startFrac = cumulativeFrac;
      cumulativeFrac += frac;
      const offsetPx = startFrac * donutCircumference;
      const fullLen = frac * donutCircumference;
      const gapPx = active.length > 1 ? Math.min(5, fullLen * 0.22) : 0;
      const visibleLen = Math.max(0, fullLen - gapPx);
      const meta = DONUT_CATEGORY_META[item.key];

      return {
        ...item,
        color: isDark ? meta.darkColor : meta.lightColor,
        offsetPx: offsetPx + gapPx / 2,
        visibleLen,
        pctLabel: formatPctLabel(item.count, totalUnits),
      };
    });
  }, [categories, totalUnits, donutCircumference, isDark]);

  const hoveredInfo = useMemo(() => {
    if (!hoveredCategory || totalUnits <= 0) return null;
    const found = categories.find((c) => c.key === hoveredCategory);
    if (!found) return null;
    const meta = DONUT_CATEGORY_META[found.key];
    return {
      ...found,
      color: isDark ? meta.darkColor : meta.lightColor,
      pctLabel: formatPctLabel(found.count, totalUnits),
    };
  }, [hoveredCategory, categories, totalUnits, isDark]);

  const revealedCircumference = donutProgress * donutCircumference;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.05, ease: [0.22, 1, 0.36, 1] }}
      className="pt-5 pb-5 lg:pr-6 border-t border-slate-200 dark:border-white/[0.08] flex flex-col justify-between"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400">
            Komposisi Perangkat
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Sebaran unit berdasarkan kategori
          </p>
        </div>
        {totalUnits > 0 && (
          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08] text-[10.5px] font-mono font-medium text-slate-600 dark:text-slate-400 tabular-nums shrink-0">
            {activeCategoryCount}/{categories.length} aktif
          </span>
        )}
      </div>

      <div className="mt-4">
        {loading && !data ? (
          <div className="w-full min-h-[158px] flex items-center justify-center gap-5">
            <div className="w-36 h-36 rounded-full bg-slate-100 dark:bg-[#131922] animate-pulse shrink-0" />
            <div className="flex-1 space-y-2.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="h-5 bg-slate-100 dark:bg-[#131922] rounded animate-pulse"
                />
              ))}
            </div>
          </div>
        ) : error ? (
          <div className="w-full min-h-[158px] flex flex-col items-center justify-center text-center gap-2 px-4">
            <PieChart className="w-6 h-6 text-slate-300 dark:text-slate-600" />
            <p className="text-xs text-slate-500 dark:text-slate-400">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Coba Lagi</span>
            </button>
          </div>
        ) : totalUnits === 0 ? (
          <div className="w-full min-h-[158px] flex flex-col items-center justify-center text-center gap-1.5 px-4">
            <PieChart className="w-6 h-6 text-slate-300 dark:text-slate-600" />
            <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
              Belum ada perangkat terdaftar
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Tambahkan perangkat untuk melihat komposisi kategori unit.
            </p>
          </div>
        ) : (
          <div className="w-full flex flex-col sm:flex-row items-center gap-5">
            {/* Precision Flat Orbital Donut (zero blur, zero glow, zero gradient) */}
            <div
              className="relative w-[158px] h-[158px] shrink-0 flex items-center justify-center"
              onMouseLeave={() => setHoveredCategory(null)}
            >
              <svg
                width={donutSize}
                height={donutSize}
                viewBox={`0 0 ${donutSize} ${donutSize}`}
                role="img"
                aria-label={`Diagram donat komposisi jenis perangkat, total ${totalUnits} unit`}
                className="overflow-visible relative z-10"
              >
                {/* Outer precision dashed calibration ring */}
                <circle
                  cx={donutCenter}
                  cy={donutCenter}
                  r={outerOrbitalRadius}
                  fill="none"
                  stroke={isDark ? 'rgba(255,255,255,0.1)' : '#CBD5E1'}
                  strokeWidth="1"
                  strokeDasharray="2 5"
                />

                {/* 12 precision tick marks */}
                {Array.from({ length: 12 }).map((_, i) => {
                  const angle = (i * 30 * Math.PI) / 180;
                  const r1 = outerOrbitalRadius - 3;
                  const r2 = outerOrbitalRadius + 1;
                  return (
                    <line
                      key={i}
                      x1={donutCenter + r1 * Math.cos(angle)}
                      y1={donutCenter + r1 * Math.sin(angle)}
                      x2={donutCenter + r2 * Math.cos(angle)}
                      y2={donutCenter + r2 * Math.sin(angle)}
                      stroke={isDark ? 'rgba(255,255,255,0.16)' : '#CBD5E1'}
                      strokeWidth="1"
                      opacity={i % 3 === 0 ? 1 : 0.45}
                    />
                  );
                })}

                {/* Flat recessed track */}
                <circle
                  cx={donutCenter}
                  cy={donutCenter}
                  r={donutRadius}
                  fill="none"
                  stroke={isDark ? '#1A222D' : '#F1F5F9'}
                  strokeWidth={donutStroke}
                />

                {/* Inner hairline ring */}
                <circle
                  cx={donutCenter}
                  cy={donutCenter}
                  r={innerCoreRadius}
                  fill="none"
                  stroke={isDark ? 'rgba(255,255,255,0.08)' : '#E2E8F0'}
                  strokeWidth="1"
                />

                {/* Flat solid segmented slices */}
                <g transform={`rotate(-90 ${donutCenter} ${donutCenter})`}>
                  {donutSlices.map((slice) => {
                    const drawLen =
                      revealedCircumference <= slice.offsetPx
                        ? 0
                        : Math.min(
                            slice.visibleLen,
                            revealedCircumference - slice.offsetPx,
                          );
                    const isHovered = hoveredCategory === slice.key;
                    const isDimmed = hoveredCategory !== null && !isHovered;

                    return (
                      <circle
                        key={slice.key}
                        cx={donutCenter}
                        cy={donutCenter}
                        r={donutRadius}
                        fill="none"
                        stroke={slice.color}
                        strokeWidth={isHovered ? donutStroke + 2.5 : donutStroke}
                        strokeDasharray={`${drawLen} ${donutCircumference}`}
                        strokeDashoffset={-slice.offsetPx}
                        strokeLinecap="butt"
                        opacity={isDimmed ? 0.28 : 1}
                        tabIndex={0}
                        aria-label={`${slice.label}: ${slice.count} unit (${slice.pctLabel})`}
                        onMouseEnter={() => setHoveredCategory(slice.key)}
                        onFocus={() => setHoveredCategory(slice.key)}
                        onBlur={() => setHoveredCategory(null)}
                        className="cursor-pointer transition-[stroke-width,opacity] duration-150 focus:outline-none"
                      />
                    );
                  })}
                </g>
              </svg>

              {/* Dynamic Center HUD Readout */}
              <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center text-center px-5">
                {hoveredInfo ? (
                  <>
                    <span
                      className="text-[9.5px] font-semibold uppercase tracking-[0.08em] truncate max-w-[74px]"
                      style={{ color: hoveredInfo.color }}
                    >
                      {hoveredInfo.label}
                    </span>
                    <span className="mt-0.5 text-xl font-display font-bold text-slate-900 dark:text-[#F0F4F8] tabular-nums leading-none">
                      {hoveredInfo.count}
                    </span>
                    <span className="mt-0.5 text-[10px] font-mono font-medium text-slate-500 dark:text-slate-400 tabular-nums leading-none">
                      {hoveredInfo.pctLabel}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[9px] font-mono uppercase tracking-[0.12em] text-slate-400 dark:text-slate-500 leading-none">
                      TOTAL
                    </span>
                    <span className="mt-1 text-2xl font-display font-bold text-slate-900 dark:text-[#F0F4F8] tabular-nums leading-none">
                      {animatedTotalUnits}
                    </span>
                    <span className="mt-1 text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                      Unit
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Clean Borderless Breakdown List */}
            <ul
              className="flex-1 w-full space-y-2.5"
              aria-label="Legenda komposisi jenis perangkat"
            >
              {categories.map((item) => {
                const meta = DONUT_CATEGORY_META[item.key];
                const swatchColor = isDark ? meta.darkColor : meta.lightColor;
                const pct = totalUnits > 0 ? (item.count / totalUnits) * 100 : 0;
                const pctLabel = formatPctLabel(item.count, totalUnits);
                const isHovered = hoveredCategory === item.key;
                const isZero = item.count === 0;

                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      onMouseEnter={() => setHoveredCategory(item.key)}
                      onMouseLeave={() => setHoveredCategory(null)}
                      onFocus={() => setHoveredCategory(item.key)}
                      onBlur={() => setHoveredCategory(null)}
                      className={`w-full rounded-md px-2 py-1 text-left transition-colors duration-150 cursor-pointer ${
                        isHovered
                          ? 'bg-slate-100 dark:bg-white/[0.05]'
                          : 'bg-transparent hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                      } ${isZero ? 'opacity-45' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: swatchColor }}
                            aria-hidden="true"
                          />
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                            {item.label}
                          </span>
                        </span>
                        <span className="flex items-baseline gap-2 shrink-0 tabular-nums font-mono">
                          <span className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                            {item.count}
                          </span>
                          <span className="text-[10.5px] text-slate-500 dark:text-slate-400 w-9 text-right">
                            {pctLabel}
                          </span>
                        </span>
                      </div>
                      <div
                        className="mt-1.5 h-[2px] w-full rounded-full bg-slate-200/80 dark:bg-white/[0.07] overflow-hidden"
                        aria-hidden="true"
                      >
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${pct * donutProgress}%`,
                            backgroundColor: swatchColor,
                          }}
                        />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </motion.div>
  );
}
