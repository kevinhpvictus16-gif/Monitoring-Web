import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Gauge,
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
import { DashboardCharts } from './DashboardCharts';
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
        <ArrowUpDown className="w-3 h-3 text-slate-300 group-hover/th:text-slate-500 transition-colors" />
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
      setProbingId(null);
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

  const isReachableActive = statusFilter === 'reachable' && categoryFilter === 'all';
  const isSlowActive = statusFilter === 'slow' && categoryFilter === 'all';
  const isUnreachableActive =
    statusFilter === 'unreachable_all' && categoryFilter === 'all';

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
        color: '#16A34A',
      };
    }
    if (hoveredAvailKey === 'slow') {
      return {
        label: 'Lambat',
        count: summary.slow,
        pctLabel: formatPct(slowPct),
        color: '#F59E0B',
      };
    }
    if (hoveredAvailKey === 'unreachable') {
      return {
        label: 'Gangguan',
        count: summary.unreachable,
        pctLabel: formatPct(unreachablePct),
        color: '#DC2626',
      };
    }
    return {
      label: 'Belum Dicek',
      count: summary.unknown,
      pctLabel: formatPct(unknownPct),
      color: '#94A3B8',
    };
  })();

  // Keep location strip compact so live table remains visible immediately on load
  const hasMoreLocations = summary.locationSummary.length > 4;
  const visibleLocations = (() => {
    if (!hasMoreLocations || locationsExpanded) return summary.locationSummary;
    const top4 = summary.locationSummary.slice(0, 4);
    if (!locationFilter) return top4;
    const selectedInTop4 = top4.some(
      (loc) => loc.location.toLowerCase() === locationFilter.toLowerCase(),
    );
    if (selectedInTop4) return top4;
    const selectedLoc = summary.locationSummary.find(
      (loc) => loc.location.toLowerCase() === locationFilter.toLowerCase(),
    );
    return selectedLoc ? [...top4.slice(0, 3), selectedLoc] : top4;
  })();

  const isRefreshing = loading && Boolean(data);

  return (
    <div className="space-y-5">
      {/* Monitor Terputus Banner */}
      {runtime?.monitorDisconnected && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 flex items-start gap-3">
          <WifiOff className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900 space-y-1">
            <p className="font-display font-bold text-sm">
              Monitor Terputus: Perubahan Status &amp; Notifikasi Ditahan
            </p>
            <p>
              {runtime.monitorDisconnectReason ||
                'IP referensi tidak merespons. Status dan notifikasi ditahan hingga koneksi pulih.'}
            </p>
          </div>
        </div>
      )}

      {/* Clean Single-Elevation Overview Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Primary Overview Anchor (5 cols) */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38, delay: 0, ease: [0.22, 1, 0.36, 1] }}
          className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-5 flex flex-col justify-between relative"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-slate-500">Ketersediaan Jaringan</p>
              <div className="mt-1.5 flex items-baseline gap-2.5">
                <span className="text-3xl font-display font-bold text-[#1E293B] tabular-nums tracking-tight">
                  {summary.total > 0 ? `${animatedAvailabilityPct}%` : '-'}
                </span>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {animatedReachable} / {summary.total} terjangkau
                </span>
              </div>
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>

          <div
            className="mt-5 space-y-2 relative"
            onMouseLeave={() => setHoveredAvailKey(null)}
          >
            {availTooltipMeta && (
              <div
                role="status"
                className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 -translate-y-full z-20 px-2.5 py-1 rounded-lg bg-[#0D1A2B] dark:bg-[#08101C] border border-[#2C4364] text-slate-100 shadow-md whitespace-nowrap text-[11px] flex items-center gap-2"
              >
                <span
                  className="w-2 h-2 rounded-xs shrink-0"
                  style={{ backgroundColor: availTooltipMeta.color }}
                  aria-hidden="true"
                />
                <span className="font-medium">{availTooltipMeta.label}:</span>
                <span className="font-mono font-semibold tabular-nums">
                  {availTooltipMeta.count} unit ({availTooltipMeta.pctLabel})
                </span>
              </div>
            )}

            <div
              className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex gap-0.5"
              role="img"
              aria-label={`Komposisi status: ${healthyCount} normal, ${summary.slow} lambat, ${summary.unreachable} tidak terjangkau`}
            >
              {healthyCount > 0 && (
                <div
                  style={{ width: `${healthyPct * availProgress}%` }}
                  onMouseEnter={() => setHoveredAvailKey('healthy')}
                  className={`h-full bg-[#16A34A] transition-opacity duration-150 cursor-pointer ${
                    hoveredAvailKey && hoveredAvailKey !== 'healthy'
                      ? 'opacity-40'
                      : 'opacity-100'
                  }`}
                />
              )}
              {summary.slow > 0 && (
                <div
                  style={{ width: `${slowPct * availProgress}%` }}
                  onMouseEnter={() => setHoveredAvailKey('slow')}
                  className={`h-full bg-[#F59E0B] transition-opacity duration-150 cursor-pointer ${
                    hoveredAvailKey && hoveredAvailKey !== 'slow'
                      ? 'opacity-40'
                      : 'opacity-100'
                  }`}
                />
              )}
              {summary.unreachable > 0 && (
                <div
                  style={{ width: `${unreachablePct * availProgress}%` }}
                  onMouseEnter={() => setHoveredAvailKey('unreachable')}
                  className={`h-full bg-[#DC2626] transition-opacity duration-150 cursor-pointer ${
                    hoveredAvailKey && hoveredAvailKey !== 'unreachable'
                      ? 'opacity-40'
                      : 'opacity-100'
                  }`}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 tabular-nums">
              <button
                type="button"
                onMouseEnter={() => setHoveredAvailKey('healthy')}
                onFocus={() => setHoveredAvailKey('healthy')}
                onBlur={() => setHoveredAvailKey(null)}
                className="inline-flex items-center gap-1.5 hover:text-slate-800 transition-colors cursor-default focus:outline-none"
              >
                <span className="w-2 h-2 rounded-xs bg-[#16A34A] inline-block" aria-hidden="true" />
                <span>Normal {animatedHealthyCount}</span>
              </button>
              <button
                type="button"
                onMouseEnter={() => setHoveredAvailKey('slow')}
                onFocus={() => setHoveredAvailKey('slow')}
                onBlur={() => setHoveredAvailKey(null)}
                className="inline-flex items-center gap-1.5 hover:text-slate-800 transition-colors cursor-default focus:outline-none"
              >
                <span className="w-2 h-2 rounded-xs bg-[#F59E0B] inline-block" aria-hidden="true" />
                <span>Lambat {animatedSlowCount}</span>
              </button>
              <button
                type="button"
                onMouseEnter={() => setHoveredAvailKey('unreachable')}
                onFocus={() => setHoveredAvailKey('unreachable')}
                onBlur={() => setHoveredAvailKey(null)}
                className="inline-flex items-center gap-1.5 hover:text-slate-800 transition-colors cursor-default focus:outline-none"
              >
                <span className="w-2 h-2 rounded-xs bg-[#DC2626] inline-block" aria-hidden="true" />
                <span>Gangguan {animatedUnreachableCount}</span>
              </button>
              {summary.unknown > 0 && (
                <button
                  type="button"
                  onMouseEnter={() => setHoveredAvailKey('unknown')}
                  onFocus={() => setHoveredAvailKey('unknown')}
                  onBlur={() => setHoveredAvailKey(null)}
                  className="inline-flex items-center gap-1.5 hover:text-slate-800 transition-colors cursor-default focus:outline-none"
                >
                  <span className="w-2 h-2 rounded-xs bg-slate-300 inline-block" aria-hidden="true" />
                  <span>Belum Dicek {animatedUnknownCount}</span>
                </button>
              )}
            </div>
          </div>
        </motion.div>

        {/* 3 Interactive Status Filter Tiles (7 cols) */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isReachableActive ? 'all' : 'reachable');
            }}
            aria-pressed={isReachableActive}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isReachableActive
                ? 'border-emerald-300 ring-2 ring-[#16A34A]/15'
                : 'border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Terjangkau</p>
              <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
            </div>
            <div className="mt-3">
              <p className="text-2xl font-display font-bold text-[#1B6B3A] tabular-nums">
                {summary.reachable}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                {[
                  `${summary.upVerified + summary.upUnverified} normal`,
                  ...(summary.pingBlocked > 0 ? [`${summary.pingBlocked} ping diblokir`] : []),
                  ...(summary.slow > 0 ? [`${summary.slow} lambat`] : []),
                ].join(' · ')}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isSlowActive ? 'all' : 'slow');
            }}
            aria-pressed={isSlowActive}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isSlowActive
                ? 'border-amber-300 ring-2 ring-[#F59E0B]/20'
                : 'border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Lambat</p>
              <Gauge
                className={`w-4 h-4 shrink-0 ${
                  summary.slow > 0 ? 'text-[#F59E0B]' : 'text-slate-300'
                }`}
              />
            </div>
            <div className="mt-3">
              <p
                className={`text-2xl font-display font-bold tabular-nums ${
                  summary.slow > 0 ? 'text-[#D97706]' : 'text-[#1E293B]'
                }`}
              >
                {summary.slow}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {isSlowActive ? 'Filter aktif' : 'Respon lambat'}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isUnreachableActive ? 'all' : 'unreachable_all');
            }}
            aria-pressed={isUnreachableActive}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isUnreachableActive
                ? 'border-red-300 ring-2 ring-[#DC2626]/15'
                : 'border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Tidak Terjangkau</p>
              <AlertOctagon
                className={`w-4 h-4 shrink-0 ${
                  summary.unreachable > 0 ? 'text-[#DC2626]' : 'text-slate-300'
                }`}
              />
            </div>
            <div className="mt-3">
              <p
                className={`text-2xl font-display font-bold tabular-nums ${
                  summary.unreachable > 0 ? 'text-[#DC2626]' : 'text-[#1E293B]'
                }`}
              >
                {summary.unreachable}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {isUnreachableActive
                  ? 'Filter aktif'
                  : summary.unreachable > 0
                    ? 'Tidak merespons'
                    : 'Semua normal'}
              </p>
            </div>
          </button>
        </div>
      </div>

      {/* Compact Analytical Charts: Riwayat Gangguan & Komposisi Jenis Perangkat */}
      <DashboardCharts
        data={chartsData}
        loading={chartsLoading}
        error={chartsError}
        range={chartRange}
        onRangeChange={onChartRangeChange}
        onRetry={onRetryCharts}
      />

      {/* Compact Collapsible Location Summary */}
      {summary.locationSummary.length > 0 && (
        <section className="space-y-2.5" aria-label="Ringkasan per lokasi">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <MapPin className="w-3.5 h-3.5 text-[#1B6B3A] dark:text-[#4ADE80] shrink-0" />
              <h2>Lokasi ({summary.locationSummary.length})</h2>
            </div>
            <div className="flex items-center gap-3">
              {locationFilter && (
                <button
                  type="button"
                  onClick={() => onLocationFilterChange('')}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0A589C] hover:text-[#08467C] dark:text-[#F2B705] dark:hover:text-[#FEF9E7] cursor-pointer"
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
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  <span>
                    {locationsExpanded
                      ? 'Ringkas lokasi'
                      : `Lihat semua (${summary.locationSummary.length})`}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                      locationsExpanded ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {visibleLocations.map((loc) => {
              const active = locationFilter.toLowerCase() === loc.location.toLowerCase();
              return (
                <button
                  key={loc.location}
                  type="button"
                  onClick={() => onLocationFilterChange(active ? '' : loc.location)}
                  aria-pressed={active}
                  className={`text-left rounded-xl border px-4 py-3 transition-all cursor-pointer ${
                    loc.isLocationDown
                      ? active
                        ? 'border-red-400 bg-red-50/70 ring-2 ring-[#DC2626]/20'
                        : 'border-red-200 bg-red-50/40 hover:border-red-300'
                      : active
                        ? 'border-[#E5980A] bg-[#FEF9E7] ring-2 ring-[#F2B705]/25 dark:border-[#8A6212] dark:bg-[#262011] dark:ring-[#F2B705]/20'
                        : 'bg-white border-[#E2E8F0] hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-[#1E293B] truncate">
                      {loc.location}
                    </p>
                    {loc.isLocationDown ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#DC2626] shrink-0">
                        <AlertTriangle className="w-3 h-3" />
                        Terputus
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                        {loc.total} unit
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums truncate">
                    <span className="text-[#1B6B3A] font-medium">{loc.reachable} terjangkau</span>
                    {loc.slow > 0 && (
                      <>
                        <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                        <span className="text-[#D97706] font-medium">{loc.slow} lambat</span>
                      </>
                    )}
                    {loc.unreachable > 0 && (
                      <>
                        <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                        <span className="text-[#DC2626] font-semibold">{loc.unreachable} gagal</span>
                      </>
                    )}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Filter & Search Toolbar + Live Device Table */}
      <div
        ref={tableCardRef}
        className="bg-white border border-[#E2E8F0] rounded-xl overflow-x-clip scroll-mt-20"
      >
        <div className="p-4 border-b border-[#E2E8F0] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto smooth-scroll max-w-full">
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
                  className={`relative px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-[#0A589C] dark:text-white font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="dashboardStatusPill"
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute inset-0 bg-white dark:bg-[#0A589C] rounded-md shadow-xs"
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
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari IP, nama, lokasi... (/)"
                aria-label="Cari perangkat"
                className="pl-8 pr-7 py-2 text-xs border border-slate-300 rounded-lg w-full sm:w-56 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-shadow"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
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
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-700 cursor-pointer"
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
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-700 cursor-pointer tabular-nums"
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
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="px-4 py-2.5 border-b border-slate-200/80 bg-slate-50/60 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="font-medium text-slate-500">Filter aktif:</span>
                  {statusFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => onStatusFilterChange('all')}
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                    >
                      <span>Status: {DASHBOARD_STATUS_FILTER_LABELS[statusFilter] ?? statusFilter}</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {categoryFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => onCategoryFilterChange('all')}
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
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
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                    >
                      <span>Lokasi: {locationFilter}</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {search.trim() && (
                    <button
                      type="button"
                      onClick={() => onSearchChange('')}
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                    >
                      <span>Cari: &ldquo;{search.trim()}&rdquo;</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                  {sortBy !== 'default' && (
                    <button
                      type="button"
                      onClick={() => onSortChange('default', 'asc')}
                      className="inline-flex items-center gap-1 px-2 py-1 font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                    >
                      <span>
                        Urut: {sortBy} ({sortDir})
                      </span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {pagination.total} perangkat cocok
                  </span>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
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
            <div className="p-6 space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : devices.length === 0 ? (
            <div className="p-12 text-center">
              <Activity className="w-9 h-9 text-slate-300 mx-auto" />
              <h3 className="mt-3 text-sm font-display font-bold text-slate-900">
                {summary.total === 0
                  ? 'Belum ada perangkat IP yang dipantau'
                  : 'Tidak ada perangkat sesuai filter'}
              </h3>
              <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
                {summary.total === 0
                  ? 'Tambahkan perangkat untuk mulai pemantauan otomatis setiap 60 detik.'
                  : 'Ubah kata kunci, lokasi, atau filter status lainnya.'}
              </p>
              {summary.total === 0 && userRole === 'admin' ? (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={onOpenAddModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Perangkat</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleSeed}
                    disabled={seeding}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                  >
                    {seeding ? 'Menyiapkan Contoh...' : 'Muat Data Contoh'}
                  </button>
                </div>
              ) : (
                hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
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
              {/* Mobile Card List (< md) */}
              <div className="md:hidden divide-y divide-slate-200/80">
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
                        initial={{ opacity: 0, y: 6 }}
                        animate={{
                          opacity: 1,
                          y: 0,
                          transition: {
                            duration: 0.2,
                            delay: Math.min(index, 8) * 0.025,
                            ease: [0.22, 1, 0.36, 1],
                          },
                        }}
                        exit={{
                          opacity: 0,
                          y: -4,
                          transition: {
                            duration: 0.16,
                            ease: [0.22, 1, 0.36, 1],
                          },
                        }}
                        transition={{
                          layout: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
                        }}
                        className={`p-4 space-y-3 ${isUnreachable ? 'bg-red-50/30' : ''}`}
                      >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => onInspectDevice(device)}
                        className="min-w-0 text-left cursor-pointer"
                      >
                        <p className="text-sm font-semibold text-[#1E293B] truncate">
                          {device.name}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                          {device.location || 'Tanpa lokasi'}
                          <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                          {getDeviceCategoryDisplay(device)}
                          <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                          {getProbeProfileLabel(device, isRouter, isUps)}
                        </p>
                      </button>
                      <div className="shrink-0">
                        <DeviceStatusIndicator
                          status={device.lastStatus}
                          upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="inline-flex items-center gap-1 font-mono text-slate-800 tabular-nums">
                        <span>{displayAddress}</span>
                        <button
                          type="button"
                          onClick={() => handleCopyIp(device)}
                          className="p-2 -m-1 rounded-md text-slate-400 hover:text-[#1B6B3A] hover:bg-[#EDF7F1] dark:hover:text-[#4ADE80] dark:hover:bg-[#112B20] transition-colors cursor-pointer"
                          aria-label={`Salin alamat ${displayAddress}`}
                        >
                          {copiedId === device.id ? (
                            <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 font-mono tabular-nums">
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
                        className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg bg-white text-slate-700 cursor-pointer"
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
                        className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 active:scale-[0.98] cursor-pointer"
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
                        className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 active:scale-[0.98] cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Detail</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onCreateTicketFromDevice(device)}
                        className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0A589C] bg-[#FEF9E7] border border-[#E5980A]/65 rounded-lg hover:bg-[#FDF1C4] dark:text-[#F2B705] dark:bg-[#262011] dark:border-[#8A6212] dark:hover:bg-[#332A15] active:scale-[0.98] cursor-pointer"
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

              {/* Clean 7-Column Desktop & Tablet Table (>= md) */}
              <div className="hidden md:block overflow-x-auto smooth-scroll">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                      <th className="py-3 px-4 whitespace-nowrap min-w-[205px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                        >
                          <span>Perangkat</span>
                          {renderSortIcon('name')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[145px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('ip')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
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
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                        >
                          <span>Status</span>
                          {renderSortIcon('status')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[105px]">
                        <button
                          type="button"
                          onClick={() => toggleSort('latency')}
                          className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                        >
                          <span>Respon / UPS</span>
                          {renderSortIcon('latency')}
                        </button>
                      </th>
                      <th className="py-3 px-4 whitespace-nowrap min-w-[175px]">Aktif &amp; Terakhir Cek</th>
                      <th className="py-3 px-4 text-right whitespace-nowrap min-w-[205px]">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 text-xs">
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
                            initial={{ opacity: 0, y: 6 }}
                            animate={{
                              opacity: 1,
                              y: 0,
                              transition: {
                                duration: 0.2,
                                delay: Math.min(index, 8) * 0.025,
                                ease: [0.22, 1, 0.36, 1],
                              },
                            }}
                            exit={{
                              opacity: 0,
                              y: -4,
                              transition: {
                                duration: 0.16,
                                ease: [0.22, 1, 0.36, 1],
                              },
                            }}
                            transition={{
                              layout: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
                            }}
                            tabIndex={0}
                            onClick={() => onInspectDevice(device)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && e.target === e.currentTarget) {
                                onInspectDevice(device);
                              }
                            }}
                            className={`group hover:bg-[#EFF6FF]/75 dark:hover:bg-[#182840] transition-colors duration-150 cursor-pointer ${
                              isUnreachable ? 'bg-red-50/30' : ''
                            }`}
                          >
                        <td className="py-3 px-4 min-w-[165px]">
                          <p className="font-semibold text-[#1E293B] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                            {device.name}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {getProbeProfileLabel(device, isRouter, isUps)}
                          </p>
                        </td>

                        <td
                          className="py-3 px-4 font-mono text-slate-800 tabular-nums whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <span>{displayAddress}</span>
                            <button
                              type="button"
                              onClick={() => handleCopyIp(device)}
                              className="p-1.5 rounded text-slate-400 hover:text-[#1B6B3A] hover:bg-[#EDF7F1] dark:hover:text-[#4ADE80] dark:hover:bg-[#112B20] opacity-40 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                              title="Salin alamat IP"
                              aria-label={`Salin alamat ${displayAddress}`}
                            >
                              {copiedId === device.id ? (
                                <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </td>

                        <td className="py-3 px-4 min-w-[150px]">
                          <p className="text-slate-700 truncate max-w-[200px]">
                            {device.location || '-'}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5 whitespace-nowrap">
                            {getDeviceCategoryDisplay(device)}
                          </p>
                        </td>

                        <td className="py-3 px-4 w-[215px] min-w-[205px]">
                          <div className="flex flex-col items-start gap-1">
                            <DeviceStatusIndicator
                              status={device.lastStatus}
                              upsSnmpStatus={isUps ? device.snmpStatus : undefined}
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
                                    ? 'text-slate-500'
                                    : 'text-amber-700'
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
                                  className="mt-0.5 w-full text-[11px] px-2 py-1 border border-slate-200 rounded bg-white text-slate-600 cursor-pointer"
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
                              <p className="text-slate-700">{upsBattery ?? '-'}</p>
                              {device.lastLatencyMs !== null && (
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {device.lastLatencyMs} ms
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-700">
                              {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '-'}
                            </span>
                          )}
                        </td>

                        <td className="py-3 px-4 whitespace-nowrap tabular-nums">
                          {(isRouter || isUps) && (
                            <p className="text-[11px] font-mono text-slate-700">
                              {isUps && device.upsTelemetryMissing?.includes('sysUpTime')
                                ? '-'
                                : device.sysUptime || '-'}
                            </p>
                          )}
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {formatDateTime(device.lastCheckedAt)}
                          </p>
                        </td>

                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleProbe(device)}
                              disabled={probingId === device.id}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 active:scale-[0.97] transition-all cursor-pointer"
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
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 active:scale-[0.97] transition-all cursor-pointer"
                              title="Lihat detail status dan riwayat perangkat"
                            >
                              <Eye className="w-3 h-3" />
                              <span>Detail</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onCreateTicketFromDevice(device)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#0A589C] bg-[#FEF9E7] border border-[#E5980A]/65 rounded-md hover:bg-[#FDF1C4] dark:text-[#F2B705] dark:bg-[#262011] dark:border-[#8A6212] dark:hover:bg-[#332A15] active:scale-[0.97] transition-all cursor-pointer"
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

          {/* Pagination */}
          {pagination.total > 0 && (
            <div className="px-4 py-3 border-t border-slate-200/90 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <p className="tabular-nums">
                Menampilkan {devices.length} dari {pagination.total} perangkat (Halaman{' '}
                {pagination.page} / {pagination.totalPages})
                {isRefreshing && (
                  <span className="ml-2 text-slate-400">· Memperbarui...</span>
                )}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => handlePageNav(page - 1)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-md bg-white hover:bg-slate-50 active:scale-[0.97] disabled:opacity-40 transition-all cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Sebelumnya</span>
                </button>
                <button
                  type="button"
                  disabled={page >= pagination.totalPages}
                  onClick={() => handlePageNav(page + 1)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-md bg-white hover:bg-slate-50 active:scale-[0.97] disabled:opacity-40 transition-all cursor-pointer"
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
