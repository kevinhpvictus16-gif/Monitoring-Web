import { memo, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BarChart3, CheckCircle2, PieChart, RotateCcw } from 'lucide-react';
import { useMountEaseOut } from '../lib/useMountEaseOut';
import type {
  DashboardCategoryItem,
  DashboardChartRange,
  DashboardChartsResponse,
  DashboardDonutCategoryKey,
} from '../types/monitoring';

interface IncidentHistoryCardProps {
  data: DashboardChartsResponse | null;
  loading: boolean;
  error: string | null;
  range: DashboardChartRange;
  onRangeChange: (nextRange: DashboardChartRange) => void;
  onRetry: () => void;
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
  router: { label: 'Router', lightColor: '#0A589C', darkColor: '#3B82F6' },
  switch: { label: 'Switch', lightColor: '#0D9488', darkColor: '#2DD4BF' },
  ap: { label: 'Access Point', lightColor: '#16A34A', darkColor: '#4ADE80' },
  ups: { label: 'UPS', lightColor: '#E5980A', darkColor: '#FBBF24' },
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

  const redColor = isDark ? '#F87171' : '#DC2626';
  const amberColor = isDark ? '#FBBF24' : '#F59E0B';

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
  const barWidthClass = range === '24h' ? 'max-w-[14px]' : 'max-w-[26px]';

  return (
    <div
      className="relative w-full flex-1 min-h-[240px] lg:min-h-[300px] pt-4 pb-6 pl-8 pr-2 select-none flex flex-col"
      aria-label="Grafik batang riwayat gangguan"
      onMouseLeave={() => setHoveredIdx(null)}
    >
      {/* Plot Area */}
      <div className="relative w-full flex-1">
        {/* Horizontal dashed gridlines & Y-axis labels */}
        {yTicks.map((tick) => {
          const bottomPct = maxVal > 0 ? (tick / maxVal) * 100 : 0;
          return (
            <div
              key={tick}
              className="pointer-events-none absolute inset-x-0 h-0"
              style={{ bottom: `${bottomPct}%` }}
            >
              <span className="absolute -left-8 top-0 -translate-y-1/2 w-6 text-right text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 leading-none">
                {tick}
              </span>
              <div
                className={`w-full ${
                  tick === 0
                    ? 'border-b border-slate-200 dark:border-[#1E2F47]'
                    : 'border-b border-dashed border-slate-200 dark:border-[#1E2F47]'
                }`}
              />
            </div>
          );
        })}

        {/* Bars aligned to baseline y = 0 */}
        <div className="absolute inset-0 z-10 flex items-stretch justify-between">
          {trends.map((pt, idx) => {
            const total = pt.unreachable + pt.slow;
            const redPct = maxVal > 0 ? (pt.unreachable / maxVal) * 100 : 0;
            const yellowPct = maxVal > 0 ? (pt.slow / maxVal) * 100 : 0;
            const order = barOrderByIndex[idx] ?? 0;
            const delaySec = Math.min(0.12 + order * 0.1, 0.72);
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
                    className="pointer-events-none absolute inset-x-0.5 inset-y-0 rounded-t-sm bg-slate-900/[0.04] dark:bg-slate-400/[0.08]"
                    aria-hidden="true"
                  />
                )}

                {/* Stacked bar container anchored at bottom (y = 0) */}
                <div
                  className={`relative w-[68%] ${barWidthClass} h-full flex flex-col justify-end items-stretch`}
                >
                  {total > 0 && (
                    <div className="w-full h-full flex flex-col justify-end">
                      {/* Yellow (lambat) segment on top */}
                      {pt.slow > 0 && (
                        <motion.div
                          initial={{ height: '0%' }}
                          animate={{ height: `${yellowPct}%` }}
                          transition={{
                            duration: 0.72,
                            delay: pt.unreachable > 0 ? delaySec + 0.1 : delaySec,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          style={{ backgroundColor: amberColor }}
                          className={`w-full rounded-t-[3px] transition-shadow duration-150 ${
                            isHovered
                              ? isDark
                                ? 'shadow-[0_0_12px_rgba(251,191,36,0.45)]'
                                : 'shadow-[0_0_10px_rgba(245,158,11,0.35)]'
                              : ''
                          }`}
                        />
                      )}

                      {/* Red (tidak terjangkau) segment at base */}
                      {pt.unreachable > 0 && (
                        <motion.div
                          initial={{ height: '0%' }}
                          animate={{ height: `${redPct}%` }}
                          transition={{
                            duration: 0.72,
                            delay: delaySec,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          style={{ backgroundColor: redColor }}
                          className={`w-full transition-shadow duration-150 ${
                            pt.slow === 0 ? 'rounded-t-[3px]' : ''
                          } ${
                            isHovered
                              ? isDark
                                ? 'shadow-[0_0_12px_rgba(248,113,113,0.45)]'
                                : 'shadow-[0_0_10px_rgba(220,38,38,0.35)]'
                              : ''
                          }`}
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* X-axis tick label */}
                {showLabel && (
                  <span className="pointer-events-none absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap leading-none">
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
            className="pointer-events-none absolute -top-2 -translate-x-1/2 -translate-y-full z-20 px-2.5 py-2 rounded-lg bg-[#0D1A2B] dark:bg-[#08101C] border border-[#2C4364] text-slate-100 shadow-lg whitespace-nowrap text-[11px] min-w-[155px]"
          >
            <div className="font-semibold mb-1 text-slate-100">
              {hoveredPoint.fullLabel}
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-300">Tidak terjangkau</span>
              <strong
                className="font-mono tabular-nums"
                style={{ color: redColor }}
              >
                {hoveredPoint.unreachable}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-300">Lambat</span>
              <strong
                className="font-mono tabular-nums"
                style={{ color: amberColor }}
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
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: 0.14, ease: [0.22, 1, 0.36, 1] }}
      className="w-full flex-1 bg-white dark:bg-[#132033] border border-[#E2E8F0] dark:border-[#1E2F47] rounded-xl p-5 sm:p-6 flex flex-col"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 shrink-0">
        <div>
          <h2 className="text-sm font-display font-bold text-[#1E293B] dark:text-slate-50">
            Riwayat Gangguan
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {error ? (
              'Gagal memuat riwayat gangguan'
            ) : hasTrendIncidents ? (
              <>
                <span className="text-[#DC2626] dark:text-[#F87171] font-medium">
                  {animatedUnreachable} tidak terjangkau
                </span>
                <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#D97706] dark:text-[#FBBF24] font-medium">
                  {animatedSlow} lambat
                </span>
              </>
            ) : (
              `Stabil dalam ${range === '7d' ? '7 hari' : '24 jam'} terakhir`
            )}
          </p>
        </div>

        <div
          className="inline-flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-[#0D1A2B] rounded-lg"
          role="group"
          aria-label="Rentang waktu riwayat gangguan"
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
                className={`relative px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'text-[#0A589C] dark:text-white font-semibold'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="incidentRangePill"
                    transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute inset-0 bg-white dark:bg-[#0A589C] rounded-md shadow-xs"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4 flex-1 flex flex-col">
        <AnimatePresence mode="wait">
          {loading && !data ? (
            <motion.div
              key="trend-loading"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="flex-1 min-h-[240px] lg:min-h-[300px] bg-slate-100/70 dark:bg-[#182840] rounded-lg animate-pulse"
            />
          ) : error ? (
            <motion.div
              key="trend-error"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="flex-1 min-h-[240px] lg:min-h-[300px] flex flex-col items-center justify-center text-center gap-2 px-4"
            >
              <BarChart3 className="w-7 h-7 text-slate-300 dark:text-slate-600" />
              <p className="text-xs text-slate-500 dark:text-slate-400">{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#182840] border border-slate-300 dark:border-[#243854] rounded-lg hover:bg-slate-50 dark:hover:bg-[#1E314D] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Coba Lagi</span>
              </button>
            </motion.div>
          ) : !hasTrendIncidents ? (
            <motion.div
              key={`trend-empty-${range}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="flex-1 min-h-[240px] lg:min-h-[300px] flex flex-col items-center justify-center text-center gap-1.5 px-4"
            >
              <CheckCircle2 className="w-7 h-7 text-[#16A34A] dark:text-[#4ADE80]" />
              <p className="text-xs font-semibold text-[#1E293B] dark:text-slate-100">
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
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="flex-1 flex flex-col"
            >
              <IncidentBarChart
                trends={trends}
                range={range}
                isDark={isDark}
              />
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
  const donutProgress = useMountEaseOut(hasDonutData, 720, 200);
  const animatedTotalUnits = Math.round(totalUnits * donutProgress);

  const donutSize = 144;
  const donutCenter = donutSize / 2;
  const donutRadius = 54;
  const donutStroke = 16;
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
      const gapPx = active.length > 1 ? Math.min(2, fullLen * 0.25) : 0;
      const visibleLen = Math.max(0, fullLen - gapPx);
      const meta = DONUT_CATEGORY_META[item.key];

      return {
        ...item,
        color: isDark ? meta.darkColor : meta.lightColor,
        offsetPx,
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
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
      className="flex-1 bg-white dark:bg-[#132033] border border-[#E2E8F0] dark:border-[#1E2F47] rounded-xl p-5 sm:p-6 flex flex-col justify-between relative"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-display font-bold text-[#1E293B] dark:text-slate-50">
            Komposisi Jenis Perangkat
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Sebaran unit berdasarkan kategori
          </p>
        </div>
      </div>

      <div className="mt-4 flex-1 flex items-center">
        {loading && !data ? (
          <div className="w-full min-h-[168px] flex items-center justify-center gap-6">
            <div className="w-32 h-32 rounded-full bg-slate-100/70 dark:bg-[#182840] animate-pulse shrink-0" />
            <div className="flex-1 space-y-2.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="h-4 bg-slate-100/70 dark:bg-[#182840] rounded animate-pulse"
                />
              ))}
            </div>
          </div>
        ) : error ? (
          <div className="w-full min-h-[168px] flex flex-col items-center justify-center text-center gap-2 px-4">
            <PieChart className="w-7 h-7 text-slate-300 dark:text-slate-600" />
            <p className="text-xs text-slate-500 dark:text-slate-400">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#182840] border border-slate-300 dark:border-[#243854] rounded-lg hover:bg-slate-50 dark:hover:bg-[#1E314D] cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Coba Lagi</span>
            </button>
          </div>
        ) : totalUnits === 0 ? (
          <div className="w-full min-h-[168px] flex flex-col items-center justify-center text-center gap-1.5 px-4">
            <PieChart className="w-7 h-7 text-slate-300 dark:text-slate-600" />
            <p className="text-xs font-semibold text-[#1E293B] dark:text-slate-100">
              Belum ada perangkat terdaftar
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Tambahkan perangkat untuk melihat komposisi kategori unit.
            </p>
          </div>
        ) : (
          <div className="w-full flex flex-col sm:flex-row items-center justify-between gap-5">
            {/* Donut Ring + Center Count-Up */}
            <div
              className="relative w-[144px] h-[144px] shrink-0 flex items-center justify-center"
              onMouseLeave={() => setHoveredCategory(null)}
            >
              <svg
                width={donutSize}
                height={donutSize}
                viewBox={`0 0 ${donutSize} ${donutSize}`}
                role="img"
                aria-label={`Diagram donat komposisi jenis perangkat, total ${totalUnits} unit`}
                className="overflow-visible"
              >
                <circle
                  cx={donutCenter}
                  cy={donutCenter}
                  r={donutRadius}
                  fill="none"
                  stroke={isDark ? '#1E2F47' : '#E2E8F0'}
                  strokeWidth={donutStroke}
                />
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
                        strokeWidth={isHovered ? donutStroke + 3 : donutStroke}
                        strokeDasharray={`${drawLen} ${donutCircumference}`}
                        strokeDashoffset={-slice.offsetPx}
                        strokeLinecap="butt"
                        opacity={isDimmed ? 0.35 : 1}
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

              {/* Center Label & Count-Up */}
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-2">
                <span className="text-2xl font-display font-bold text-[#1E293B] dark:text-slate-50 tabular-nums leading-none tracking-tight">
                  {animatedTotalUnits}
                </span>
                <span className="mt-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                  Total Unit
                </span>
              </div>

              {/* Smooth Hover Tooltip */}
              {hoveredInfo && (
                <div
                  role="status"
                  className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 -translate-y-full z-20 px-2.5 py-1.5 rounded-lg bg-[#0D1A2B] dark:bg-[#08101C] border border-[#2C4364] text-slate-100 shadow-md whitespace-nowrap text-[11px] flex items-center gap-2"
                >
                  <span
                    className="w-2 h-2 rounded-xs shrink-0"
                    style={{ backgroundColor: hoveredInfo.color }}
                    aria-hidden="true"
                  />
                  <span className="font-medium">{hoveredInfo.label}:</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {hoveredInfo.count} unit ({hoveredInfo.pctLabel})
                  </span>
                </div>
              )}
            </div>

            {/* Clean Minimalist Legend */}
            <ul
              className="flex-1 w-full space-y-1.5"
              aria-label="Legenda komposisi jenis perangkat"
            >
              {categories.map((item) => {
                const meta = DONUT_CATEGORY_META[item.key];
                const swatchColor = isDark ? meta.darkColor : meta.lightColor;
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
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-left transition-colors cursor-pointer ${
                        isHovered
                          ? 'bg-slate-100 dark:bg-[#1E314D]'
                          : 'hover:bg-slate-50 dark:hover:bg-[#182840]'
                      } ${isZero ? 'opacity-55' : ''}`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: swatchColor }}
                          aria-hidden="true"
                        />
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                          {item.label}
                        </span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="font-mono text-xs font-semibold text-[#1E293B] dark:text-slate-100">
                          {item.count}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 w-10 text-right">
                          {pctLabel}
                        </span>
                      </span>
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
