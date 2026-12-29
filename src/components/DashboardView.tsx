import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  TicketPlus,
  WifiOff,
  X,
} from 'lucide-react';
import { useMountEaseOut } from '../lib/useMountEaseOut';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  normalizeDeviceCategory,
  SNMP_STATUS_LABELS,
  type DashboardChartRange,
  type DashboardChartsResponse,
  type Device,
  type DeviceCategory,
  type DevicesResponse,
  type SimState,
  type UserRole,
} from '../types/monitoring';
import {
  AutoPollTimerCard,
  DeviceCompositionCard,
  IncidentHistoryCard,
  RecentTicketsActivityCard,
  RecentUpDownActivityCard,
} from './DashboardCharts';
import { DeviceStatusIndicator } from './StatusIndicator';

export type DashboardSortKey = 'default' | 'name' | 'ip' | 'status' | 'latency';

interface DashboardViewProps {
  data: DevicesResponse | null;
  loading: boolean;
  chartsData: DashboardChartsResponse | null;
  chartsLoading: boolean;
  chartsError: string | null;
  chartRange: DashboardChartRange;
  onChartRangeChange: (nextRange: DashboardChartRange) => void;
  onRetryCharts: () => void;
  userRole: UserRole;
  search: string;
  onSearchChange: (val: string) => void;
  statusFilter: string;
  onStatusFilterChange: (val: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (val: string) => void;
  locationFilter: string;
  onLocationFilterChange: (val: string) => void;
  sortBy: DashboardSortKey;
  sortDir: 'asc' | 'desc';
  onSortChange: (sortBy: DashboardSortKey, sortDir: 'asc' | 'desc') => void;
  page: number;
  onPageChange: (page: number) => void;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  onProbeSingle: (device: Device) => Promise<void>;
  onInspectDevice: (device: Device) => void;
  onCreateTicketFromDevice: (device: Device) => void;
  onOpenAddModal: () => void;
  onOpenUpDown?: () => void;
  updownRefreshKey?: number;
  onOpenTickets?: () => void;
  ticketRefreshKey?: number;
  autoPollSecondsLeft?: number;
  autoPollIntervalSec?: number;
  pollingNow?: boolean;
  onSeedDemo: () => Promise<void>;
  onSimStateChange: (device: Device, simState: SimState) => Promise<void>;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const DASHBOARD_STATUS_FILTER_LABELS: Record<string, string> = {
  unreachable_all: 'Tidak Terjangkau',
  slow: 'Lambat',
  reachable: 'Terjangkau',
  unknown: 'Belum Dicek',
};

function getProbeProfileLabel(device: Device, isRouter: boolean, isUps: boolean): string {
  if (device.probeMode === 'simulation') return 'Simulasi';
  if (isRouter) return device.monitorProfile === 'internet' ? 'Internet (WAN)' : 'Pantau SNMP';
  if (isUps) return 'Pantau SNMP';
  return 'Pantau IP';
}

function SmoothHeightContainer({ children }: { children: ReactNode }) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const lastHeightRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const measure = () => Math.round(inner.getBoundingClientRect().height);
    lastHeightRef.current = measure();

    const ro = new ResizeObserver(() => {
      const nextHeight = measure();
      const prevHeight = lastHeightRef.current;
      if (prevHeight === null) {
        lastHeightRef.current = nextHeight;
        return;
      }
      if (Math.abs(nextHeight - prevHeight) <= 1) {
        return;
      }
      if (prefersReduced) {
        lastHeightRef.current = nextHeight;
        outer.style.height = '';
        outer.style.overflow = 'visible';
        return;
      }

      const activeCurrentHeight = Math.round(outer.getBoundingClientRect().height);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }

      outer.style.transition = 'none';
      outer.style.height = `${activeCurrentHeight}px`;
      outer.style.overflow = 'hidden';
      void outer.offsetHeight;

      outer.style.transition = 'height 230ms cubic-bezier(0.22, 1, 0.36, 1)';
      outer.style.height = `${nextHeight}px`;
      lastHeightRef.current = nextHeight;

      timerRef.current = window.setTimeout(() => {
        outer.style.transition = '';
        outer.style.height = '';
        outer.style.overflow = 'visible';
        timerRef.current = null;
      }, 240);
    });

    ro.observe(inner);
    return () => {
      ro.disconnect();
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <div ref={outerRef} style={{ overflow: 'visible' }}>
      <div ref={innerRef}>{children}</div>
    </div>
  );
}

export function DashboardView({
  data,
  loading,
  chartsData,
  chartsLoading,
  chartsError,
  chartRange,
  onChartRangeChange,
  onRetryCharts,
  userRole,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  locationFilter,
  onLocationFilterChange,
  sortBy,
  sortDir,
  onSortChange,
  page,
  onPageChange,
  pageSize,
  onPageSizeChange,
  onProbeSingle,
  onInspectDevice,
  onCreateTicketFromDevice,
  onOpenAddModal,
  onOpenUpDown,
  updownRefreshKey = 0,
  onOpenTickets,
  ticketRefreshKey = 0,
  autoPollSecondsLeft = 60,
  autoPollIntervalSec = 60,
  pollingNow = false,
  onSeedDemo,
  onSimStateChange,
  onNotify,
}: DashboardViewProps) {
  const [probingId, setProbingId] = useState<number | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [locationsExpanded, setLocationsExpanded] = useState(false);
  const [hoveredAvailKey, setHoveredAvailKey] = useState<
    'healthy' | 'slow' | 'unreachable' | 'unknown' | null
  >(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const tableCardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const summary = data?.summary ?? {
    total: 0,
    reachable: 0,
    upVerified: 0,
    upUnverified: 0,
    pingBlocked: 0,
    slow: 0,
    unreachable: 0,
    unknown: 0,
    locationSummary: [],
  };
  const devices = data?.devices ?? [];
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize: 25,
    total: 0,
    totalPages: 1,
  };
  const runtime = data?.runtime;

  const toggleSort = (key: Exclude<DashboardSortKey, 'default'>) => {
    if (sortBy !== key) {
      onSortChange(key, 'asc');
    } else if (sortDir === 'asc') {
      onSortChange(key, 'desc');
    } else {
      onSortChange('default', 'asc');
    }
  };

  const renderSortIcon = (key: Exclude<DashboardSortKey, 'default'>) => {
    if (sortBy !== key) {
      return (
        <ArrowUpDown className="w-3 h-3 text-slate-400 dark:text-slate-500 group-hover/th:text-slate-600 dark:group-hover/th:text-slate-300 transition-colors" />
      );
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    );
  };

  const hasActiveFilters =
    Boolean(search.trim()) ||
    statusFilter !== 'all' ||
    categoryFilter !== 'all' ||
    Boolean(locationFilter) ||
    sortBy !== 'default';

  const handleResetFilters = () => {
    onSearchChange('');
    onStatusFilterChange('all');
    onCategoryFilterChange('all');
    onLocationFilterChange('');
    onSortChange('default', 'asc');
  };

  const handleCopyIp = async (device: Device) => {
    const target =
      normalizeDeviceCategory(device.category) === 'ups'
        ? `${device.ipAddress}:${device.snmpPort}`
        : device.ipAddress;
    try {
      await navigator.clipboard.writeText(target);
      setCopiedId(device.id);
      onNotify?.(`Alamat ${target} disalin ke clipboard.`, 'info');
      setTimeout(() => {
        setCopiedId((prev) => (prev === device.id ? null : prev));
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleProbe = async (device: Device) => {
    setProbingId(device.id);
    try {
      await onProbeSingle(device);
    } finally {
      // Do not clear another device's in-flight probe indicator.
      setProbingId((prev) => (prev === device.id ? null : prev));
    }
  };

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await onSeedDemo();
    } finally {
      setSeeding(false);
    }
  };

  const handlePageNav = (nextPage: number) => {
    onPageChange(nextPage);
    tableCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const healthyCount = summary.upVerified + summary.upUnverified + summary.pingBlocked;
  const availabilityPct =
    summary.total > 0 ? Math.round((summary.reachable / summary.total) * 100) : 0;
  const healthyPct = summary.total > 0 ? (healthyCount / summary.total) * 100 : 0;
  const slowPct = summary.total > 0 ? (summary.slow / summary.total) * 100 : 0;
  const unreachablePct =
    summary.total > 0 ? (summary.unreachable / summary.total) * 100 : 0;
  const unknownPct =
    summary.total > 0 ? (summary.unknown / summary.total) * 100 : 0;

  const hasAvailData = Boolean(data) && summary.total > 0;
  const availProgress = useMountEaseOut(hasAvailData, 680, 40);
  const animatedAvailabilityPct = Math.round(availabilityPct * availProgress);
  const animatedReachable = Math.round(summary.reachable * availProgress);
  const animatedHealthyCount = Math.round(healthyCount * availProgress);
  const animatedSlowCount = Math.round(summary.slow * availProgress);
  const animatedUnreachableCount = Math.round(summary.unreachable * availProgress);
  const animatedUnknownCount = Math.round(summary.unknown * availProgress);

  const availTooltipMeta = (() => {
    if (!hoveredAvailKey || summary.total <= 0) return null;
    const formatPct = (pct: number) => `${pct.toFixed(1).replace(/\.0$/, '')}%`;
    if (hoveredAvailKey === 'healthy') {
      return {
        label: 'Normal',
        count: healthyCount,
        pctLabel: formatPct(healthyPct),
        dotClass: 'bg-[#16A34A] dark:bg-[#0D9488]',
      };
    }
    if (hoveredAvailKey === 'slow') {
      return {
        label: 'Lambat',
        count: summary.slow,
        pctLabel: formatPct(slowPct),
        dotClass: 'bg-[#D97706] dark:bg-[#C26D1F]',
      };
    }
    if (hoveredAvailKey === 'unreachable') {
      return {
        label: 'Gangguan',
        count: summary.unreachable,
        pctLabel: formatPct(unreachablePct),
        dotClass: 'bg-[#DC2626] dark:bg-[#BE123C]',
      };
    }
    return {
      label: 'Belum Dicek',
      count: summary.unknown,
      pctLabel: formatPct(unknownPct),
      dotClass: 'bg-slate-400 dark:bg-slate-500',
    };
  })();

  // Compact square tiles allow up to 10 locations cleanly in a single row on desktop
  const MAX_COLLAPSED_LOCATIONS = 10;
  const hasMoreLocations = summary.locationSummary.length > MAX_COLLAPSED_LOCATIONS;
  const visibleLocations = (() => {
    if (!hasMoreLocations || locationsExpanded) return summary.locationSummary;
    const topSlice = summary.locationSummary.slice(0, MAX_COLLAPSED_LOCATIONS);
    if (!locationFilter) return topSlice;
    const selectedInTop = topSlice.some(
      (loc) => loc.location.toLowerCase() === locationFilter.toLowerCase(),
    );
    if (selectedInTop) return topSlice;
    const selectedLoc = summary.locationSummary.find(
      (loc) => loc.location.toLowerCase() === locationFilter.toLowerCase(),
    );
    return selectedLoc
      ? [...topSlice.slice(0, MAX_COLLAPSED_LOCATIONS - 1), selectedLoc]
      : topSlice;
  })();

  const isRefreshing = loading && Boolean(data);

  return (
    <div className="space-y-6">
      {/* Monitor Terputus Banner */}
      {runtime?.monitorDisconnected && (
        <div className="px-4 py-3 rounded-lg bg-[#D97706]/10 dark:bg-[#C26D1F]/10 border border-[#D97706]/35 dark:border-[#C26D1F]/35 flex items-start gap-3">
          <WifiOff className="w-4 h-4 text-[#D97706] dark:text-[#D9822B] shrink-0 mt-0.5" />
          <div className="text-xs text-slate-800 dark:text-slate-200 space-y-0.5">
            <p className="font-display font-semibold text-sm text-[#D97706] dark:text-[#D9822B]">
              Monitor Terputus: Perubahan Status &amp; Notifikasi Ditahan
            </p>
            <p className="text-slate-600 dark:text-slate-400">
              {runtime.monitorDisconnectReason ||
                'IP referensi tidak merespons. Status dan notifikasi ditahan hingga koneksi pulih.'}
            </p>
          </div>
        </div>
      )}

      {/* Flat Borderless Overview Grid divided by crisp 1px hairlines */}
      <section
        className="grid grid-cols-1 lg:grid-cols-12 items-stretch border-b border-slate-200 dark:border-white/[0.08]"
        aria-label="Ringkasan dan grafik jaringan"
      >
        <div className="lg:col-span-5 flex flex-col lg:border-r border-slate-200 dark:border-white/[0.08]">
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0, ease: [0.22, 1, 0.36, 1] }}
            className="flex-1 py-5 lg:pr-6 flex flex-col justify-between gap-4"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400">
                Ketersediaan Jaringan
              </p>
              <div className="flex items-center gap-2.5">
                {summary.total > 0 && (
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {animatedReachable}/{summary.total} unit
                  </span>
                )}
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-white/[0.04] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-baseline gap-1.5">
              <span className="text-[44px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tabular-nums tracking-tight leading-none">
                {summary.total > 0 ? animatedAvailabilityPct : '-'}
              </span>
              {summary.total > 0 && (
                <span className="text-lg font-mono font-medium text-slate-400 dark:text-slate-500 tabular-nums">
                  %
                </span>
              )}
            </div>

            <div
              className="space-y-3 relative"
              onMouseLeave={() => setHoveredAvailKey(null)}
            >
              {availTooltipMeta && (
                <div
                  role="status"
                  className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 -translate-y-full z-20 px-2.5 py-1 rounded-md bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.12] text-slate-900 dark:text-[#F0F4F8] whitespace-nowrap text-[11px] flex items-center gap-2"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${availTooltipMeta.dotClass}`}
                    aria-hidden="true"
                  />
                  <span className="font-medium">{availTooltipMeta.label}:</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {availTooltipMeta.count} unit ({availTooltipMeta.pctLabel})
                  </span>
                </div>
              )}

              <div
                className="h-2 w-full bg-slate-100 dark:bg-[#1A222D] rounded-full overflow-hidden flex items-center gap-0.5"
                role="img"
                aria-label={`Komposisi status: ${healthyCount} normal, ${summary.slow} lambat, ${summary.unreachable} gangguan`}
              >
                {healthyCount > 0 && (
                  <div
                    style={{ width: `${healthyPct * availProgress}%` }}
                    onMouseEnter={() => setHoveredAvailKey('healthy')}
                    className={`h-full bg-[#16A34A] dark:bg-[#0D9488] transition-opacity duration-150 cursor-pointer ${
                      hoveredAvailKey && hoveredAvailKey !== 'healthy'
                        ? 'opacity-30'
                        : 'opacity-100'
                    }`}
                  />
                )}
                {summary.slow > 0 && (
                  <div
                    style={{ width: `${slowPct * availProgress}%` }}
                    onMouseEnter={() => setHoveredAvailKey('slow')}
                    className={`h-full bg-[#D97706] dark:bg-[#C26D1F] transition-opacity duration-150 cursor-pointer ${
                      hoveredAvailKey && hoveredAvailKey !== 'slow'
                        ? 'opacity-30'
                        : 'opacity-100'
                    }`}
                  />
                )}
                {summary.unreachable > 0 && (
                  <div
                    style={{ width: `${unreachablePct * availProgress}%` }}
                    onMouseEnter={() => setHoveredAvailKey('unreachable')}
                    className={`h-full bg-[#DC2626] dark:bg-[#BE123C] transition-opacity duration-150 cursor-pointer ${
                      hoveredAvailKey && hoveredAvailKey !== 'unreachable'
                        ? 'opacity-30'
                        : 'opacity-100'
                    }`}
                  />
                )}
                {summary.unknown > 0 && (
                  <div
                    style={{ width: `${unknownPct * availProgress}%` }}
                    onMouseEnter={() => setHoveredAvailKey('unknown')}
                    className={`h-full bg-slate-300 dark:bg-slate-600 transition-opacity duration-150 cursor-pointer ${
                      hoveredAvailKey && hoveredAvailKey !== 'unknown'
                        ? 'opacity-30'
                        : 'opacity-100'
                    }`}
                  />
                )}
              </div>

              {summary.total > 0 && (
                <div
                  className={`grid divide-x divide-slate-200 dark:divide-white/[0.08] border-t border-slate-200 dark:border-white/[0.08] pt-3 ${
                    summary.unknown > 0 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
                  }`}
                >
                  {[
                    {
                      key: 'healthy' as const,
                      label: 'Normal',
                      count: animatedHealthyCount,
                      pct: healthyPct,
                      filterVal: 'reachable',
                      dotClass: 'bg-[#16A34A] dark:bg-[#0D9488]',
                      textClass: 'text-[#16A34A] dark:text-[#2DD4BF]',
                    },
                    {
                      key: 'slow' as const,
                      label: 'Lambat',
                      count: animatedSlowCount,
                      pct: slowPct,
                      filterVal: 'slow',
                      dotClass: 'bg-[#D97706] dark:bg-[#C26D1F]',
                      textClass: 'text-[#D97706] dark:text-[#D9822B]',
                    },
                    {
                      key: 'unreachable' as const,
                      label: 'Gangguan',
                      count: animatedUnreachableCount,
                      pct: unreachablePct,
                      filterVal: 'unreachable_all',
                      dotClass: 'bg-[#DC2626] dark:bg-[#BE123C]',
                      textClass: 'text-[#DC2626] dark:text-[#E15370]',
                    },
                    ...(summary.unknown > 0
                      ? [
                          {
                            key: 'unknown' as const,
                            label: 'Belum Dicek',
                            count: animatedUnknownCount,
                            pct: unknownPct,
                            filterVal: 'unknown',
                            dotClass: 'bg-slate-400 dark:bg-slate-500',
                            textClass: 'text-slate-600 dark:text-slate-400',
                          },
                        ]
                      : []),
                  ].map((stat, statIdx) => {
                    const isFiltered = statusFilter === stat.filterVal;
                    return (
                      <button
                        key={stat.key}
                        type="button"
                        onMouseEnter={() => setHoveredAvailKey(stat.key)}
                        onMouseLeave={() => setHoveredAvailKey(null)}
                        onClick={() =>
                          onStatusFilterChange(isFiltered ? 'all' : stat.filterVal)
                        }
                        aria-pressed={isFiltered}
                        className={`text-left py-1 transition-colors cursor-pointer rounded-sm ${
                          statIdx === 0 ? 'pr-3' : 'px-3'
                        } ${
                          isFiltered
                            ? 'bg-[#0A589C]/10 dark:bg-[#2563EB]/10'
                            : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${stat.dotClass}`}
                            aria-hidden="true"
                          />
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            {stat.label}
                          </span>
                        </div>
                        <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                          <span className={`text-base font-semibold leading-none ${stat.textClass}`}>
                            {stat.count}
                          </span>
                          <span className="text-[10.5px] text-slate-400 dark:text-slate-500 leading-none">
                            {stat.pct.toFixed(0)}%
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>

          <DeviceCompositionCard
            data={chartsData}
            loading={chartsLoading}
            error={chartsError}
            onRetry={onRetryCharts}
          />
        </div>

        <div className="lg:col-span-7 flex flex-col border-t lg:border-t-0 border-slate-200 dark:border-white/[0.08]">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:pl-6">
            <IncidentHistoryCard
              data={chartsData}
              loading={chartsLoading}
              error={chartsError}
              range={chartRange}
              onRangeChange={onChartRangeChange}
              onRetry={onRetryCharts}
            />
            <AutoPollTimerCard
              secondsLeft={autoPollSecondsLeft}
              pollIntervalSec={autoPollIntervalSec}
              nextPollAt={runtime?.nextPollAt ?? null}
              pollingNow={pollingNow}
              monitorDisconnected={Boolean(runtime?.monitorDisconnected)}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 flex-1 lg:pl-6 border-t border-slate-200 dark:border-white/[0.08]">
            <RecentUpDownActivityCard
              refreshKey={updownRefreshKey}
              onOpenUpDown={onOpenUpDown}
              onSelectEvent={(ev) => {
                const matched =
                  ev.deviceId !== null
                    ? devices.find((d) => d.id === ev.deviceId)
                    : devices.find((d) => d.ipAddress === ev.host);
                if (matched) {
                  onInspectDevice(matched);
                } else {
                  onOpenUpDown?.();
                }
              }}
            />
            <RecentTicketsActivityCard
              refreshKey={ticketRefreshKey}
              onOpenTickets={onOpenTickets}
            />
          </div>
        </div>
      </section>

      {/* Flat Hairline Location Matrix (Anti Card-Soup, Zero Gradients) */}
      {summary.locationSummary.length > 0 && (
        <section
          className="pb-6 border-b border-slate-200 dark:border-white/[0.08] space-y-3"
          aria-label="Ringkasan per lokasi"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA] shrink-0" />
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400">
                Lokasi ({summary.locationSummary.length})
              </h2>
            </div>
            <div className="flex items-center gap-3">
              {locationFilter && (
                <button
                  type="button"
                  onClick={() => onLocationFilterChange('')}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0A589C] hover:text-[#08467C] dark:text-[#60A5FA] dark:hover:text-[#93C5FD] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  <span>Semua lokasi</span>
                </button>
              )}
              {hasMoreLocations && (
                <button
                  type="button"
                  onClick={() => setLocationsExpanded((v) => !v)}
                  aria-expanded={locationsExpanded}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8] cursor-pointer"
                >
                  <span>
                    {locationsExpanded
                      ? 'Ringkas lokasi'
                      : `Lihat semua (${summary.locationSummary.length})`}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-150 ${
                      locationsExpanded ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              )}
            </div>
          </div>

          <motion.div
            layout
            className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(158px,1fr))] gap-2.5"
          >
            <AnimatePresence initial={false} mode="popLayout">
              {visibleLocations.map((loc, idx) => {
                const active = locationFilter.toLowerCase() === loc.location.toLowerCase();
                const locHealthy = Math.max(0, loc.reachable - loc.slow);
                const locAvailPct =
                  loc.total > 0 ? Math.round((loc.reachable / loc.total) * 100) : 0;
                const locHealthyPct = loc.total > 0 ? (locHealthy / loc.total) * 100 : 0;
                const locSlowPct = loc.total > 0 ? (loc.slow / loc.total) * 100 : 0;
                const locDownPct = loc.total > 0 ? (loc.unreachable / loc.total) * 100 : 0;

                const tone: 'down' | 'partial' | 'slow' | 'healthy' = loc.isLocationDown
                  ? 'down'
                  : loc.unreachable > 0
                    ? 'partial'
                    : loc.slow > 0
                      ? 'slow'
                      : 'healthy';

                const statusLabel =
                  tone === 'down'
                    ? 'Terputus'
                    : tone === 'partial'
                      ? 'Parsial'
                      : tone === 'slow'
                        ? 'Lambat'
                        : 'Online';

                const dotColorClass =
                  tone === 'down' || tone === 'partial'
                    ? 'bg-[#DC2626] dark:bg-[#BE123C]'
                    : tone === 'slow'
                      ? 'bg-[#D97706] dark:bg-[#C26D1F]'
                      : 'bg-[#16A34A] dark:bg-[#0D9488]';

                const statusTextClass =
                  tone === 'down' || tone === 'partial'
                    ? 'text-[#DC2626] dark:text-[#E15370]'
                    : tone === 'slow'
                      ? 'text-[#D97706] dark:text-[#D9822B]'
                      : 'text-[#16A34A] dark:text-[#2DD4BF]';

                const cellSurfaceClass = active
                  ? 'border-[#0A589C]/50 dark:border-[#3B82F6]/50 bg-[#0A589C]/[0.07] dark:bg-[#2563EB]/[0.1]'
                  : tone === 'down'
                    ? 'border-[#DC2626]/30 dark:border-[#BE123C]/40 bg-[#DC2626]/[0.04] dark:bg-[#BE123C]/[0.08] hover:border-[#DC2626]/45 dark:hover:border-[#BE123C]/55 hover:bg-[#DC2626]/[0.07] dark:hover:bg-[#BE123C]/[0.12]'
                    : tone === 'partial'
                      ? 'border-[#DC2626]/25 dark:border-[#BE123C]/30 bg-white dark:bg-[#11161F] hover:border-[#DC2626]/40 dark:hover:border-[#BE123C]/45 hover:bg-slate-50 dark:hover:bg-[#161D28]'
                      : tone === 'slow'
                        ? 'border-[#D97706]/25 dark:border-[#C26D1F]/30 bg-white dark:bg-[#11161F] hover:border-[#D97706]/40 dark:hover:border-[#C26D1F]/45 hover:bg-slate-50 dark:hover:bg-[#161D28]'
                        : 'border-slate-200 dark:border-white/[0.09] bg-white dark:bg-[#11161F] hover:border-slate-300 dark:hover:border-white/[0.16] hover:bg-slate-50 dark:hover:bg-[#161D28]';

                return (
                  <motion.button
                    key={loc.location}
                    layout
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{
                      duration: 0.18,
                      delay: Math.min(idx * 0.02, 0.14),
                    }}
                    type="button"
                    onClick={() => onLocationFilterChange(active ? '' : loc.location)}
                    aria-pressed={active}
                    title={`${loc.location}: ${loc.reachable}/${loc.total} terjangkau${loc.slow > 0 ? `, ${loc.slow} lambat` : ''}${loc.unreachable > 0 ? `, ${loc.unreachable} gagal` : ''}`}
                    className={`relative h-[104px] w-full p-3 rounded-lg border flex flex-col justify-between text-left transition-colors cursor-pointer overflow-hidden ${cellSurfaceClass}`}
                  >
                    {active && (
                      <span
                        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-[#0A589C] dark:bg-[#2563EB]"
                        aria-hidden="true"
                      />
                    )}

                    {/* Top Row: Live Status Dot + Availability % */}
                    <div className="flex items-center justify-between gap-1">
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span className="relative flex h-1.5 w-1.5 shrink-0" aria-hidden="true">
                          {tone === 'down' && (
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#DC2626] dark:bg-[#BE123C] opacity-60" />
                          )}
                          <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${dotColorClass}`} />
                        </span>
                        <span
                          className={`text-[9.5px] font-semibold uppercase tracking-[0.06em] truncate ${statusTextClass}`}
                        >
                          {statusLabel}
                        </span>
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                        {locAvailPct}%
                      </span>
                    </div>

                    {/* Middle Row: Ratio + Site Name */}
                    <div>
                      <div className="flex items-baseline gap-0.5 tabular-nums leading-none">
                        <span className="text-lg font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                          {loc.reachable}
                        </span>
                        <span className="text-[10.5px] font-mono text-slate-400 dark:text-slate-500">
                          /{loc.total}
                        </span>
                      </div>
                      <p className="mt-1 text-xs font-display font-semibold text-slate-800 dark:text-slate-200 truncate capitalize">
                        {loc.location}
                      </p>
                    </div>

                    {/* Bottom Row: Hairline Segmented Bar + Readout */}
                    <div className="space-y-1">
                      <div
                        className="h-[3px] w-full rounded-full bg-slate-200/80 dark:bg-white/[0.08] overflow-hidden flex gap-px"
                        aria-hidden="true"
                      >
                        {locHealthy > 0 && (
                          <span
                            style={{ width: `${locHealthyPct}%` }}
                            className="h-full bg-[#16A34A] dark:bg-[#0D9488]"
                          />
                        )}
                        {loc.slow > 0 && (
                          <span
                            style={{ width: `${locSlowPct}%` }}
                            className="h-full bg-[#D97706] dark:bg-[#C26D1F]"
                          />
                        )}
                        {loc.unreachable > 0 && (
                          <span
                            style={{ width: `${locDownPct}%` }}
                            className="h-full bg-[#DC2626] dark:bg-[#BE123C]"
                          />
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums leading-snug">
                        {loc.unreachable > 0 ? (
                          <>
                            <span className="text-[#16A34A] dark:text-[#2DD4BF] truncate">
                              {loc.reachable} ok
                            </span>
                            <span className="text-[#DC2626] dark:text-[#E15370] font-semibold shrink-0">
                              {loc.unreachable} gagal
                            </span>
                          </>
                        ) : loc.slow > 0 ? (
                          <>
                            <span className="text-[#16A34A] dark:text-[#2DD4BF] truncate">
                              {locHealthy} ok
                            </span>
                            <span className="text-[#D97706] dark:text-[#D9822B] font-semibold shrink-0">
                              {loc.slow} lambat
                            </span>
                          </>
                        ) : (
                          <span className="text-slate-500 dark:text-slate-400 truncate">
                            {loc.total} normal
                          </span>
                        )}
                      </div>
                    </div>
                  </motion.button>
                );
              })}
            </AnimatePresence>
          </motion.div>
        </section>
      )}

      {/* Flush Full-Width Device Table (No Outer Card Box) */}
      <div
        ref={tableCardRef}
        className="overflow-x-clip scroll-mt-20"
      >
        <div className="pb-4 border-b border-slate-200 dark:border-white/[0.08] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08] rounded-md overflow-x-auto smooth-scroll max-w-full">
            {[
              { id: 'all', label: `Semua (${summary.total})` },
              { id: 'unreachable_all', label: `Tidak Terjangkau (${summary.unreachable})` },
              { id: 'slow', label: `Lambat (${summary.slow})` },
              { id: 'reachable', label: `Terjangkau (${summary.reachable})` },
              { id: 'unknown', label: `Belum Dicek (${summary.unknown})` },
            ].map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onStatusFilterChange(tab.id)}
                  className={`relative px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                    active
                      ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                      : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="dashboardStatusPill"
                      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial min-w-[190px]">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari IP, nama, lokasi... (/)"
                aria-label="Cari perangkat"
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md w-full sm:w-56 bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => onCategoryFilterChange(e.target.value)}
              aria-label="Filter kategori perangkat"
              className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <option value="all">Semua Kategori</option>
              {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>

            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              aria-label="Jumlah baris per halaman"
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 cursor-pointer tabular-nums"
            >
              <option value={25}>25 / hal</option>
              <option value={50}>50 / hal</option>
              <option value={100}>100 / hal</option>
            </select>
          </div>
        </div>

        <SmoothHeightContainer>
          <div>
          {/* Active Filter Bar */}
          <AnimatePresence initial={false}>
            {hasActiveFilters && (
              <motion.div
                key="active-filter-bar"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16 }}
                className="py-2.5 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-medium text-slate-500 dark:text-slate-400">Filter aktif:</span>
                  {statusFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => onStatusFilterChange('all')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                    >
                      <span>Status: {DASHBOARD_STATUS_FILTER_LABELS[statusFilter] ?? statusFilter}</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {categoryFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => onCategoryFilterChange('all')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                    >
                      <span>
                        Kategori: {CATEGORY_LABELS[categoryFilter as DeviceCategory] ?? categoryFilter}
                      </span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {locationFilter && (
                    <button
                      type="button"
                      onClick={() => onLocationFilterChange('')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                    >
                      <span>Lokasi: {locationFilter}</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {search.trim() && (
                    <button
                      type="button"
                      onClick={() => onSearchChange('')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                    >
                      <span>Cari: &ldquo;{search.trim()}&rdquo;</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {sortBy !== 'default' && (
                    <button
                      type="button"
                      onClick={() => onSortChange('default', 'asc')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                    >
                      <span>
                        Urut: {sortBy} ({sortDir})
                      </span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {pagination.total} perangkat cocok
                  </span>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8] cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset Semua</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Content Body */}
          {loading && !data ? (
            <div className="py-6 space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-11 bg-slate-100 dark:bg-[#131922] rounded-md animate-pulse" />
              ))}
            </div>
          ) : devices.length === 0 ? (
            <div className="py-12 text-center">
              <Activity className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <h3 className="mt-3 text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
                {summary.total === 0
                  ? 'Belum ada perangkat IP yang dipantau'
                  : 'Tidak ada perangkat sesuai filter'}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                {summary.total === 0
                  ? 'Tambahkan perangkat untuk mulai pemantauan otomatis setiap 60 detik.'
                  : 'Ubah kata kunci, lokasi, atau filter status lainnya.'}
              </p>
              {summary.total === 0 && userRole === 'admin' ? (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={onOpenAddModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Perangkat</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSeed}
                    disabled={seeding}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] rounded-md transition-colors cursor-pointer"
                  >
                    {seeding ? 'Menyiapkan Contoh...' : 'Muat Data Contoh'}
                  </button>
                </div>
              ) : (
                hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] rounded-md cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Tampilkan Semua Perangkat</span>
                  </button>
                )
              )}
            </div>
          ) : (
            <div
              className={
                isRefreshing
                  ? 'opacity-80 transition-opacity duration-150'
                  : 'transition-opacity duration-150'
              }
            >
              {/* Mobile Flat List (< md) */}
              <div className="md:hidden divide-y divide-slate-200 dark:divide-white/[0.08]">
                <AnimatePresence initial={false} mode="popLayout">
                  {devices.map((device, index) => {
                    const isRouter = normalizeDeviceCategory(device.category) === 'router';
                    const isUps = normalizeDeviceCategory(device.category) === 'ups';
                    const displayAddress = isUps
                      ? `${device.ipAddress}:${device.snmpPort}`
                      : device.ipAddress;
                    const isUnreachable =
                      device.lastStatus === 'unreachable' ||
                      device.lastStatus === 'location_down';
                    const upsBattery =
                      isUps && !device.upsTelemetryMissing?.includes('upsBatteryVoltage')
                        ? device.upsBatteryVoltage
                        : null;
                    const upsSource =
                      isUps && !device.upsTelemetryMissing?.includes('upsOutputSource')
                        ? device.upsOutputSource
                        : null;

                    return (
                      <motion.div
                        key={device.id}
                        layout="position"
                        initial={{ opacity: 0, y: 4 }}
                        animate={{
                          opacity: 1,
                          y: 0,
                          transition: {
                            duration: 0.16,
                            delay: Math.min(index, 8) * 0.02,
                          },
                        }}
                        exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
                        transition={{ layout: { duration: 0.18 } }}
                        className={`py-4 space-y-3 ${isUnreachable ? 'bg-[#DC2626]/[0.04] dark:bg-[#BE123C]/[0.06] -mx-4 px-4' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => onInspectDevice(device)}
                            className="min-w-0 text-left cursor-pointer"
                          >
                            <p className="text-sm font-semibold text-slate-900 dark:text-[#F0F4F8] truncate">
                              {device.name}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              {device.location || 'Tanpa lokasi'}
                              <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                              {getDeviceCategoryDisplay(device)}
                              <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                              {getProbeProfileLabel(device, isRouter, isUps)}
                            </p>
                          </button>
                          <div className="shrink-0">
                            <DeviceStatusIndicator
                              status={device.lastStatus}
                              upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                              latencyMs={device.lastLatencyMs}
                              latencyThresholdMs={device.latencyThresholdMs}
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="inline-flex items-center gap-1 font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                            <span>{displayAddress}</span>
                            <button
                              type="button"
                              onClick={() => handleCopyIp(device)}
                              className="p-1.5 rounded text-slate-400 hover:text-[#16A34A] dark:hover:text-[#2DD4BF] transition-colors cursor-pointer"
                              aria-label={`Salin alamat ${displayAddress}`}
                            >
                              {copiedId === device.id ? (
                                <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#2DD4BF]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                            {device.lastLatencyMs !== null && (
                              <span>{device.lastLatencyMs} ms</span>
                            )}
                            {upsBattery && <span>Bat {upsBattery}</span>}
                            {upsSource && <span className="font-sans">{upsSource}</span>}
                            {(isRouter || isUps) && device.sysUptime && (
                              <span>Up {device.sysUptime}</span>
                            )}
                          </div>
                        </div>

                        {device.probeMode === 'simulation' && (
                          <select
                            aria-label={`Simulasi kondisi ${device.name}`}
                            value={device.simState}
                            onChange={(e) =>
                              onSimStateChange(device, e.target.value as SimState)
                            }
                            className="w-full text-xs px-3 py-1.5 border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            <option value="normal">Simulasi: Normal</option>
                            <option value="slow">Simulasi: Lambat</option>
                            <option value="ping_blocked">Simulasi: Ping Diblokir</option>
                            <option value="down">Simulasi: Tidak Terjangkau</option>
                          </select>
                        )}

                        <div className="grid grid-cols-3 gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => handleProbe(device)}
                            disabled={probingId === device.id}
                            className="min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                probingId === device.id ? 'animate-spin' : ''
                              }`}
                            />
                            <span>Cek</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onInspectDevice(device)}
                            className="min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Detail</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onCreateTicketFromDevice(device)}
                            className="min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#D97706] dark:text-[#D9822B] bg-[#D97706]/10 dark:bg-[#C26D1F]/10 border border-[#D97706]/30 dark:border-[#C26D1F]/30 rounded-md hover:bg-[#D97706]/15 dark:hover:bg-[#C26D1F]/15 cursor-pointer"
                          >
                            <TicketPlus className="w-3.5 h-3.5" />
                            <span>Tiket</span>
                          </button>
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>

              {/* Clean Full-Width 7-Column Desktop Table */}
              <div className="hidden md:block overflow-x-auto smooth-scroll">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400">
                      <th className="py-3 pr-4 whitespace-nowrap min-w-[205px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] transition-colors cursor-pointer"
                        >
                          <span>Perangkat</span>
                          {renderSortIcon('name')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[145px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('ip')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] transition-colors cursor-pointer"
                        >
                          <span>IP</span>
                          {renderSortIcon('ip')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[175px]">Lokasi &amp; Kategori</th>
                      <th className="py-3 px-4 whitespace-nowrap w-[215px] min-w-[210px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('status')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] transition-colors cursor-pointer"
                        >
                          <span>Status</span>
                          {renderSortIcon('status')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[105px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('latency')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] transition-colors cursor-pointer"
                        >
                          <span>Respon / UPS</span>
                          {renderSortIcon('latency')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[175px]">Aktif &amp; Terakhir Cek</th>
                      <th className="py-3 pl-4 text-right whitespace-nowrap min-w-[205px]">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                    <AnimatePresence initial={false}>
                      {devices.map((device, index) => {
                        const isRouter = normalizeDeviceCategory(device.category) === 'router';
                        const isUps = normalizeDeviceCategory(device.category) === 'ups';
                        const displayAddress = isUps
                          ? `${device.ipAddress}:${device.snmpPort}`
                          : device.ipAddress;
                        const isUnreachable =
                          device.lastStatus === 'unreachable' ||
                          device.lastStatus === 'location_down';
                        const snmpMetaLabel =
                          (isRouter || isUps) && device.snmpStatus !== 'disabled'
                            ? (SNMP_STATUS_LABELS[device.snmpStatus] ?? device.snmpStatus)
                            : null;
                        const upsSource =
                          isUps && !device.upsTelemetryMissing?.includes('upsOutputSource')
                            ? device.upsOutputSource
                            : null;
                        const upsBattery =
                          isUps && !device.upsTelemetryMissing?.includes('upsBatteryVoltage')
                            ? device.upsBatteryVoltage
                            : null;

                        return (
                          <motion.tr
                            key={device.id}
                            layout="position"
                            initial={{ opacity: 0, y: 4 }}
                            animate={{
                              opacity: 1,
                              y: 0,
                              transition: {
                                duration: 0.16,
                                delay: Math.min(index, 8) * 0.02,
                              },
                            }}
                            exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
                            transition={{ layout: { duration: 0.18 } }}
                            tabIndex={0}
                            onClick={() => onInspectDevice(device)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && e.target === e.currentTarget) {
                                onInspectDevice(device);
                              }
                            }}
                            className={`group hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors duration-100 cursor-pointer ${
                              isUnreachable ? 'bg-[#DC2626]/[0.03] dark:bg-[#BE123C]/[0.05]' : ''
                            }`}
                          >
                            <td className="py-3 pr-4 min-w-[165px]">
                              <p className="font-semibold text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                                {device.name}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {getProbeProfileLabel(device, isRouter, isUps)}
                              </p>
                            </td>

                            <td
                              className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <span>{displayAddress}</span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyIp(device)}
                                  className="p-1 rounded text-slate-400 hover:text-[#16A34A] dark:hover:text-[#2DD4BF] opacity-40 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                                  title="Salin alamat IP"
                                  aria-label={`Salin alamat ${displayAddress}`}
                                >
                                  {copiedId === device.id ? (
                                    <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#2DD4BF]" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </td>

                            <td className="py-3 px-4 min-w-[150px]">
                              <p className="text-slate-800 dark:text-slate-200 truncate max-w-[200px]">
                                {device.location || '-'}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 whitespace-nowrap">
                                {getDeviceCategoryDisplay(device)}
                              </p>
                            </td>

                            <td className="py-3 px-4 w-[215px] min-w-[205px]">
                              <div className="flex flex-col items-start gap-1">
                                <DeviceStatusIndicator
                                  status={device.lastStatus}
                                  upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                                  latencyMs={device.lastLatencyMs}
                                  latencyThresholdMs={device.latencyThresholdMs}
                                />
                                {(snmpMetaLabel || upsSource) && (
                                  <p
                                    title={
                                      isUps && device.snmpStatus !== 'ok' && device.snmpError
                                        ? device.snmpError
                                        : undefined
                                    }
                                    className={`text-[11px] truncate max-w-[200px] ${
                                      device.snmpStatus === 'ok'
                                        ? 'text-slate-500 dark:text-slate-400'
                                        : 'text-[#D97706] dark:text-[#D9822B]'
                                    }`}
                                  >
                                    {[snmpMetaLabel, upsSource].filter(Boolean).join(' · ')}
                                  </p>
                                )}
                                {device.probeMode === 'simulation' && (
                                  <div
                                    className="w-full max-w-[195px]"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <select
                                      aria-label={`Simulasi kondisi ${device.name}`}
                                      value={device.simState}
                                      onChange={(e) =>
                                        onSimStateChange(device, e.target.value as SimState)
                                      }
                                      className="mt-0.5 w-full text-[11px] px-2 py-1 border border-slate-200 dark:border-white/[0.1] rounded bg-white dark:bg-[#0F141C] text-slate-600 dark:text-slate-300 cursor-pointer"
                                    >
                                      <option value="normal">Simulasi: Normal</option>
                                      <option value="slow">Simulasi: Lambat</option>
                                      <option value="ping_blocked">Simulasi: Ping Diblokir</option>
                                      <option value="down">Simulasi: Tidak Terjangkau</option>
                                    </select>
                                  </div>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                              {isUps ? (
                                <div>
                                  <p className="text-slate-800 dark:text-slate-200">{upsBattery ?? '-'}</p>
                                  {device.lastLatencyMs !== null && (
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                      {device.lastLatencyMs} ms
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-800 dark:text-slate-200">
                                  {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '-'}
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap tabular-nums">
                              {(isRouter || isUps) && (
                                <p className="text-[11px] font-mono text-slate-700 dark:text-slate-300">
                                  {isUps && device.upsTelemetryMissing?.includes('sysUpTime')
                                    ? '-'
                                    : device.sysUptime || '-'}
                                </p>
                              )}
                              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                                {formatDateTime(device.lastCheckedAt)}
                              </p>
                            </td>

                            <td
                              className="py-3 pl-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleProbe(device)}
                                  disabled={probingId === device.id}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-100 dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
                                  title="Cek perangkat sekarang"
                                >
                                  <RefreshCw
                                    className={`w-3 h-3 ${
                                      probingId === device.id ? 'animate-spin' : ''
                                    }`}
                                  />
                                  <span>Cek</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onInspectDevice(device)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-100 dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
                                  title="Lihat detail status dan riwayat perangkat"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>Detail</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onCreateTicketFromDevice(device)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#D97706] dark:text-[#D9822B] bg-[#D97706]/10 dark:bg-[#C26D1F]/10 border border-[#D97706]/30 dark:border-[#C26D1F]/30 rounded-md hover:bg-[#D97706]/15 dark:hover:bg-[#C26D1F]/15 transition-colors cursor-pointer"
                                  title="Buat tiket gangguan"
                                >
                                  <TicketPlus className="w-3 h-3" />
                                  <span>Tiket</span>
                                </button>
                              </div>
                            </td>
                          </motion.tr>
                        );
                      })}
                    </AnimatePresence>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Flat Pagination */}
          {pagination.total > 0 && (
            <div className="pt-4 mt-2 border-t border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
              <p className="font-mono text-[11.5px] tabular-nums">
                Menampilkan {devices.length} dari {pagination.total} perangkat · Hal{' '}
                <strong className="text-slate-900 dark:text-[#F0F4F8]">{pagination.page}</strong>/{pagination.totalPages}
                {isRefreshing && (
                  <span className="ml-2 text-slate-400">· Memperbarui...</span>
                )}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => handlePageNav(page - 1)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#131922] hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Sebelumnya</span>
                </button>
                <button
                  type="button"
                  disabled={page >= pagination.totalPages}
                  onClick={() => handlePageNav(page + 1)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#131922] hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <span>Berikutnya</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          </div>
        </SmoothHeightContainer>
      </div>
    </div>
  );
}
