import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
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
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  normalizeDeviceCategory,
  type Device,
  type DeviceCategory,
  type DevicesResponse,
  type SimState,
  type UserRole,
} from '../types/monitoring';
import { DeviceStatusIndicator, RouterSnmpBadge } from './StatusIndicator';

interface DashboardViewProps {
  data: DevicesResponse | null;
  loading: boolean;
  userRole: UserRole;
  search: string;
  onSearchChange: (val: string) => void;
  statusFilter: string;
  onStatusFilterChange: (val: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (val: string) => void;
  locationFilter: string;
  onLocationFilterChange: (val: string) => void;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onProbeSingle: (device: Device) => Promise<void>;
  onInspectDevice: (device: Device) => void;
  onCreateTicketFromDevice: (device: Device) => void;
  onOpenAddModal: () => void;
  onSeedDemo: () => Promise<void>;
  onSimStateChange: (device: Device, simState: SimState) => Promise<void>;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type SortKey = 'default' | 'name' | 'ip' | 'status' | 'latency';

function ipToNumber(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p) || 0);
  if (parts.length !== 4) return 0;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

const STATUS_RANK: Record<string, number> = {
  location_down: 0,
  unreachable: 1,
  slow: 2,
  ping_blocked: 3,
  up_unverified: 4,
  unknown: 5,
  up_verified: 6,
};

const DASHBOARD_STATUS_FILTER_LABELS: Record<string, string> = {
  unreachable_all: 'Tidak Terjangkau',
  slow: 'Lambat',
  reachable: 'Terjangkau',
  unknown: 'Belum Dicek',
};

export function DashboardView({
  data,
  loading,
  userRole,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  locationFilter,
  onLocationFilterChange,
  page,
  pageSize,
  onPageChange,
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
  const [sortKey, setSortKey] = useState<SortKey>('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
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

  const sortedDevices = useMemo(() => {
    if (sortKey === 'default') return devices;
    const copy = [...devices];
    const dir = sortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      if (sortKey === 'name') {
        return a.name.localeCompare(b.name, 'id') * dir;
      }
      if (sortKey === 'ip') {
        return (ipToNumber(a.ipAddress) - ipToNumber(b.ipAddress)) * dir;
      }
      if (sortKey === 'status') {
        return (
          ((STATUS_RANK[a.lastStatus] ?? 9) - (STATUS_RANK[b.lastStatus] ?? 9)) * dir
        );
      }
      if (sortKey === 'latency') {
        const la = a.lastLatencyMs ?? Number.MAX_SAFE_INTEGER;
        const lb = b.lastLatencyMs ?? Number.MAX_SAFE_INTEGER;
        return (la - lb) * dir;
      }
      return 0;
    });
    return copy;
  }, [devices, sortKey, sortDir]);

  const toggleSort = (key: Exclude<SortKey, 'default'>) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortKey('default');
      setSortDir('asc');
    }
  };

  const renderSortIcon = (key: Exclude<SortKey, 'default'>) => {
    if (sortKey !== key) {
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
    Boolean(locationFilter);

  const handleResetFilters = () => {
    onSearchChange('');
    onStatusFilterChange('all');
    onCategoryFilterChange('all');
    onLocationFilterChange('');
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

  return (
    <div className="space-y-6">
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

      {/* Asymmetric 12-column Network Health Bento Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Primary Overview Anchor (5 cols) */}
        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-5 flex flex-col justify-between">
          <div>
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-left group cursor-pointer"
              title="Tampilkan semua perangkat"
            >
              <p className="text-xs font-semibold text-slate-600 group-hover:text-[#1B6B3A] dark:group-hover:text-[#4ADE80] transition-colors">
                Ketersediaan Jaringan
              </p>
              <div className="mt-1.5 flex items-baseline gap-2.5">
                <span className="text-3xl font-display font-bold text-[#1E293B] tabular-nums tracking-tight">
                  {summary.total > 0 ? `${availabilityPct}%` : '-'}
                </span>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {summary.reachable} / {summary.total} terjangkau
                </span>
              </div>
            </button>
          </div>

          <div className="mt-5 space-y-2.5">
            <div
              className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex gap-0.5"
              role="img"
              aria-label={`Komposisi status: ${healthyCount} terjangkau normal, ${summary.slow} lambat, ${summary.unreachable} tidak terjangkau`}
            >
              {healthyCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isReachableActive ? 'all' : 'reachable');
                  }}
                  style={{ width: `${healthyPct}%` }}
                  className="h-full bg-[#16A34A] hover:bg-[#1B6B3A] transition-all cursor-pointer"
                  title={`Terjangkau: ${healthyCount} perangkat`}
                />
              )}
              {summary.slow > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isSlowActive ? 'all' : 'slow');
                  }}
                  style={{ width: `${slowPct}%` }}
                  className="h-full bg-[#F59E0B] hover:bg-[#D97706] transition-all cursor-pointer"
                  title={`Lambat: ${summary.slow} perangkat`}
                />
              )}
              {summary.unreachable > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isUnreachableActive ? 'all' : 'unreachable_all');
                  }}
                  style={{ width: `${unreachablePct}%` }}
                  className="h-full bg-[#DC2626] hover:bg-[#B91C1C] transition-all cursor-pointer"
                  title={`Tidak terjangkau: ${summary.unreachable} perangkat`}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 tabular-nums">
              <button
                type="button"
                onClick={() => {
                  onCategoryFilterChange('all');
                  onStatusFilterChange(isReachableActive ? 'all' : 'reachable');
                }}
                className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                  isReachableActive ? 'font-semibold text-[#1B6B3A]' : ''
                }`}
              >
                <span className="w-2 h-2 rounded-xs bg-[#16A34A] inline-block" />
                <span>Terjangkau {summary.reachable}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onCategoryFilterChange('all');
                  onStatusFilterChange(isSlowActive ? 'all' : 'slow');
                }}
                className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                  isSlowActive ? 'font-semibold text-[#D97706]' : ''
                }`}
              >
                <span className="w-2 h-2 rounded-xs bg-[#F59E0B] inline-block" />
                <span>Lambat {summary.slow}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onCategoryFilterChange('all');
                  onStatusFilterChange(isUnreachableActive ? 'all' : 'unreachable_all');
                }}
                className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                  isUnreachableActive ? 'font-semibold text-[#DC2626]' : ''
                }`}
              >
                <span className="w-2 h-2 rounded-xs bg-[#DC2626] inline-block" />
                <span>Tidak Terjangkau {summary.unreachable}</span>
              </button>
              {summary.unknown > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(statusFilter === 'unknown' ? 'all' : 'unknown');
                  }}
                  className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                    statusFilter === 'unknown' ? 'font-semibold text-slate-800' : ''
                  }`}
                >
                  <span className="w-2 h-2 rounded-xs bg-slate-300 inline-block" />
                  <span>Belum Dicek {summary.unknown}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 3 Interactive Metric Tiles (7 cols): Terjangkau, Lambat, Tidak Terjangkau */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isReachableActive ? 'all' : 'reachable');
            }}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isReachableActive
                ? 'border-emerald-300 ring-2 ring-[#16A34A]/15'
                : 'border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500">Terjangkau</p>
              <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
            </div>
            <div className="mt-3">
              <p className="text-2xl font-display font-bold text-[#1B6B3A] tabular-nums">
                {summary.reachable}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {summary.pingBlocked > 0
                  ? `${summary.upVerified} terverifikasi · ${summary.pingBlocked} ping diblokir`
                  : `${summary.upVerified} terverifikasi`}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isSlowActive ? 'all' : 'slow');
            }}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isSlowActive
                ? 'border-amber-300 ring-2 ring-[#F59E0B]/20'
                : 'border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-600">Lambat</p>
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
              <p className="mt-1 text-xs text-slate-500">
                {isSlowActive ? 'Filter aktif' : 'Latensi tinggi'}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isUnreachableActive ? 'all' : 'unreachable_all');
            }}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isUnreachableActive
                ? 'border-red-300 ring-2 ring-[#DC2626]/15'
                : 'border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-600">Tidak Terjangkau</p>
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
              <p className="mt-1 text-xs text-slate-500">
                {isUnreachableActive
                  ? 'Filter aktif'
                  : summary.unreachable > 0
                    ? 'Gagal 3 siklus beruntun'
                    : 'Semua normal'}
              </p>
            </div>
          </button>
        </div>
      </div>

      {/* Ringkasan per Lokasi */}
      {summary.locationSummary.length > 0 && (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-[#1B6B3A] dark:text-[#4ADE80] shrink-0" />
              <h2 className="text-sm font-display font-bold text-[#1E293B]">
                Ringkasan Lokasi
              </h2>
            </div>
            {locationFilter && (
              <button
                type="button"
                onClick={() => onLocationFilterChange('')}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0A589C] hover:text-[#08467C] dark:text-[#F2B705] dark:hover:text-[#FEF9E7] cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Tampilkan semua lokasi</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {summary.locationSummary.map((loc) => {
              const active = locationFilter.toLowerCase() === loc.location.toLowerCase();
              return (
                <button
                  key={loc.location}
                  type="button"
                  onClick={() =>
                    onLocationFilterChange(active ? '' : loc.location)
                  }
                  className={`text-left rounded-lg border p-3.5 transition-all cursor-pointer ${
                    loc.isLocationDown
                      ? active
                        ? 'border-red-400 bg-red-50/70 ring-2 ring-[#DC2626]/20'
                        : 'border-red-200 bg-red-50/40 hover:border-red-300'
                      : active
                        ? 'border-[#E5980A] bg-[#FEF9E7] ring-2 ring-[#F2B705]/25 dark:border-[#8A6212] dark:bg-[#262011] dark:ring-[#F2B705]/20'
                        : 'border-[#E2E8F0] hover:border-slate-300 bg-slate-50/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-semibold text-[#1E293B] truncate">
                      {loc.location}
                    </p>
                    {loc.isLocationDown ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#DC2626] bg-red-100 px-1.5 py-0.5 rounded shrink-0">
                        <AlertTriangle className="w-2.5 h-2.5" />
                        Lokasi terputus
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                        {loc.total} unit
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2.5 text-[11px] tabular-nums">
                    <span className="text-[#1B6B3A] font-medium">
                      {loc.reachable} terjangkau
                    </span>
                    {loc.slow > 0 && (
                      <span className="text-[#D97706] font-medium">
                        {loc.slow} lambat
                      </span>
                    )}
                    {loc.unreachable > 0 && (
                      <span className="text-[#DC2626] font-semibold">
                        {loc.unreachable} gagal
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter & Search Toolbar + Live Table */}
      <div
        ref={tableCardRef}
        className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden scroll-mt-20"
      >
        <div className="p-4 border-b border-[#E2E8F0] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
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

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari IP, nama, atau lokasi..."
                aria-label="Cari perangkat"
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded-lg w-full sm:w-56 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-shadow"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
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
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-700 cursor-pointer"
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
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-700 tabular-nums cursor-pointer"
              title="Baris per halaman"
            >
              <option value={25}>25 / hal</option>
              <option value={50}>50 / hal</option>
              <option value={100}>100 / hal</option>
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* Active Filter Chips */}
        {hasActiveFilters && (
          <div className="px-4 py-2.5 border-b border-slate-200/80 bg-slate-50/60 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 mr-1">
                Filter aktif:
              </span>
              {statusFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onStatusFilterChange('all')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                  aria-label="Hapus filter status"
                >
                  <span>
                    Status: {DASHBOARD_STATUS_FILTER_LABELS[statusFilter] ?? statusFilter}
                  </span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              {categoryFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onCategoryFilterChange('all')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                  aria-label="Hapus filter kategori"
                >
                  <span>
                    Kategori:{' '}
                    {CATEGORY_LABELS[categoryFilter as DeviceCategory] ?? categoryFilter}
                  </span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              {locationFilter && (
                <button
                  type="button"
                  onClick={() => onLocationFilterChange('')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                  aria-label="Hapus filter lokasi"
                >
                  <span>Lokasi: {locationFilter}</span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              {search.trim() && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] transition-colors cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <span>Cari: &ldquo;{search.trim()}&rdquo;</span>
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
          </div>
        )}

        {/* Table Content */}
        {loading && !data ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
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
                  <span>Tambah Perangkat IP</span>
                </button>
                <button
                  type="button"
                  onClick={handleSeed}
                  disabled={seeding}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                >
                  {seeding ? 'Menyiapkan Contoh...' : 'Isi Perangkat Contoh (Lab)'}
                </button>
              </div>
            ) : (
              hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Tampilkan Semua Perangkat</span>
                </button>
              )
            )}
          </div>
        ) : (
          <div className="overflow-x-auto smooth-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Nama</span>
                      {renderSortIcon('name')}
                    </button>
                  </th>
                  <th className="py-3 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('ip')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>IP</span>
                      {renderSortIcon('ip')}
                    </button>
                  </th>
                  <th className="py-3 px-4 whitespace-nowrap">Lokasi</th>
                  <th className="py-3 px-4 whitespace-nowrap">Kategori</th>
                  <th className="py-3 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Status</span>
                      {renderSortIcon('status')}
                    </button>
                  </th>
                  <th className="py-3 px-4 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => toggleSort('latency')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Latensi / Tegangan</span>
                      {renderSortIcon('latency')}
                    </button>
                  </th>
                  <th className="py-3 px-4 whitespace-nowrap">Terakhir Dicek</th>
                  <th className="py-3 px-4 whitespace-nowrap">Uptime</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 text-xs">
                {sortedDevices.map((device) => {
                  const isRouter = normalizeDeviceCategory(device.category) === 'router';
                  const isUps = normalizeDeviceCategory(device.category) === 'ups';
                  const displayAddress = isUps
                    ? `${device.ipAddress}:${device.snmpPort}`
                    : device.ipAddress;
                  const isUnreachable =
                    device.lastStatus === 'unreachable' ||
                    device.lastStatus === 'location_down';
                  return (
                    <tr
                      key={device.id}
                      onClick={() => onInspectDevice(device)}
                      className={`group hover:bg-[#EFF6FF]/75 dark:hover:bg-[#182840] transition-colors duration-150 cursor-pointer ${
                        isUnreachable ? 'bg-red-50/30' : ''
                      }`}
                    >
                      <td className="py-3 px-4 min-w-[170px]">
                        <p className="font-semibold text-[#1E293B] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                          {device.name}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {device.probeMode === 'simulation'
                            ? 'Simulasi Lab'
                            : isRouter
                              ? device.monitorProfile === 'internet'
                                ? 'Internet / WAN'
                                : 'SNMP + IP'
                              : isUps
                                ? 'SNMP UPS + ICMP'
                                : 'IP Only'}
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
                            className="p-1 rounded text-slate-400 hover:text-[#1B6B3A] hover:bg-[#EDF7F1] dark:hover:text-[#4ADE80] dark:hover:bg-[#112B20] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                            title="Salin alamat IP"
                            aria-label={`Salin alamat ${displayAddress}`}
                          >
                            {copiedId === device.id ? (
                              <Check className="w-3 h-3 text-[#16A34A]" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 min-w-[140px]">
                        {device.location || '-'}
                      </td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                        {getDeviceCategoryDisplay(device)}
                      </td>
                      <td className="py-3 px-4 min-w-[170px]">
                        <div className="flex flex-col items-start gap-1">
                          <DeviceStatusIndicator
                            status={device.lastStatus}
                            upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                          />
                          {(isRouter || isUps) && (
                            <RouterSnmpBadge status={device.snmpStatus} />
                          )}
                          {isUps && (
                            <span className="text-[10px] text-slate-600">
                              {device.upsTelemetryMissing?.includes('upsOutputSource')
                                ? '-'
                                : device.upsOutputSource ?? '-'}
                            </span>
                          )}
                          {isUps && device.snmpStatus !== 'ok' && device.snmpError && (
                            <span
                              title={device.snmpError}
                              className="text-[10px] text-amber-700 truncate max-w-44"
                            >
                              {device.snmpError}
                            </span>
                          )}
                          {device.probeMode === 'simulation' && (
                            <div onClick={(e) => e.stopPropagation()}>
                              <select
                                aria-label={`Simulasi kondisi ${device.name}`}
                                value={device.simState}
                                onChange={(e) =>
                                  onSimStateChange(device, e.target.value as SimState)
                                }
                                className="text-[11px] px-1.5 py-0.5 border border-slate-200 rounded bg-white text-slate-600 cursor-pointer"
                              >
                                <option value="normal">Simulasi: Normal</option>
                                <option value="slow">Simulasi: Lambat</option>
                                <option value="ping_blocked">
                                  Simulasi: Ping Diblokir
                                </option>
                                <option value="down">
                                  Simulasi: Tidak Terjangkau
                                </option>
                              </select>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {isUps
                          ? device.upsTelemetryMissing?.includes('upsBatteryVoltage')
                            ? '-'
                            : device.upsBatteryVoltage ?? '-'
                          : device.lastLatencyMs !== null
                            ? `${device.lastLatencyMs} ms`
                            : '-'}
                      </td>
                      <td className="py-3 px-4 text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateTime(device.lastCheckedAt)}
                      </td>
                      <td className="py-3 px-4 text-[11px] text-slate-700 font-mono tabular-nums whitespace-nowrap">
                        {isRouter || isUps
                          ? isUps && device.upsTelemetryMissing?.includes('sysUpTime')
                            ? '-'
                            : device.sysUptime || '-'
                          : '-'}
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
                            title="Periksa status IP sekarang"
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
                            title="Lihat detail probe, riwayat status, dan uptime router"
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
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {pagination.total > 0 && (
          <div className="px-4 py-3 border-t border-slate-200/90 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <p className="tabular-nums">
              Menampilkan {devices.length} dari {pagination.total} perangkat (Halaman{' '}
              {pagination.page} / {pagination.totalPages})
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => handlePageNav(page - 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white hover:bg-slate-50 active:scale-[0.97] disabled:opacity-40 transition-all cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Sebelumnya</span>
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => handlePageNav(page + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white hover:bg-slate-50 active:scale-[0.97] disabled:opacity-40 transition-all cursor-pointer"
              >
                <span>Berikutnya</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
