import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  AlertOctagon,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BatteryCharging,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  TicketPlus,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  getSnmpDisplayInfo,
  type Device,
  type DeviceCategory,
  type DevicesResponse,
  type SimState,
  type UserRole,
} from '../types/monitoring';
import { DeviceStatusIndicator } from './StatusIndicator';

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
  down: 0,
  warning: 1,
  unknown: 2,
  up: 3,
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
    up: 0,
    warning: 0,
    degraded: 0,
    down: 0,
    upsCount: 0,
    upsLowCount: 0,
    avgUpsCharge: null,
  };
  const devices = data?.devices ?? [];
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize: 25,
    total: 0,
    totalPages: 1,
  };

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
      return <ArrowUpDown className="w-3 h-3 text-slate-300 group-hover/th:text-slate-500 transition-colors" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-blue-700" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-700" />
    );
  };

  const hasActiveFilters =
    Boolean(search.trim()) || statusFilter !== 'all' || categoryFilter !== 'all';

  const handleResetFilters = () => {
    onSearchChange('');
    onStatusFilterChange('all');
    onCategoryFilterChange('all');
  };

  const handleCopyIp = async (device: Device) => {
    const target =
      device.snmpPort !== 161
        ? `${device.ipAddress}:${device.snmpPort}`
        : device.ipAddress;
    try {
      await navigator.clipboard.writeText(target);
      setCopiedId(device.id);
      onNotify?.(`IP ${target} disalin ke clipboard.`, 'info');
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

  const isTotalActive = statusFilter === 'all' && categoryFilter === 'all';
  const isUpActive = statusFilter === 'up' && categoryFilter === 'all';
  const isDownActive = statusFilter === 'down' && categoryFilter === 'all';
  const isWarningActive = statusFilter === 'warning' && categoryFilter === 'all';
  const isDegradedActive = statusFilter === 'degraded' && categoryFilter === 'all';
  const isUpsActive = categoryFilter === 'ups';

  const availabilityPct =
    summary.total > 0
      ? Math.round(((summary.up + summary.warning) / summary.total) * 100)
      : 0;
  const upPct = summary.total > 0 ? (summary.up / summary.total) * 100 : 0;
  const warningPct = summary.total > 0 ? (summary.warning / summary.total) * 100 : 0;
  const degradedPct =
    summary.total > 0 ? (summary.degraded / summary.total) * 100 : 0;
  const downPct = summary.total > 0 ? (summary.down / summary.total) * 100 : 0;

  return (
    <div className="space-y-6">
      {/* Asymmetric 12-column Network Health Bento Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Primary Overview Anchor (5 cols) */}
        <div
          className={`lg:col-span-5 bg-white border rounded-xl p-5 flex flex-col justify-between transition-all ${
            isTotalActive ? 'border-slate-200/90' : 'border-slate-200/90'
          }`}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <button
                type="button"
                onClick={handleResetFilters}
                className="text-left group cursor-pointer"
                title="Tampilkan semua perangkat"
              >
                <p className="text-xs font-semibold text-slate-500 group-hover:text-blue-700 transition-colors">
                  Ketersediaan Jaringan
                </p>
                <div className="mt-1.5 flex items-baseline gap-2.5">
                  <span className="text-3xl font-display font-extrabold text-slate-900 tabular-nums tracking-tight">
                    {summary.total > 0 ? `${availabilityPct}%` : '-'}
                  </span>
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    {summary.up + summary.warning} / {summary.total} aktif
                  </span>
                </div>
              </button>
            </div>
            <button
              type="button"
              onClick={handleResetFilters}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                isTotalActive
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
              }`}
            >
              Total {summary.total} unit
            </button>
          </div>

          <div className="mt-5 space-y-2.5">
            <div
              className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex gap-0.5"
              role="img"
              aria-label={`Komposisi status: ${summary.up} probe berhasil, ${summary.warning} backup atau lemah, ${summary.down} perangkat mati`}
            >
              {summary.up > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isUpActive ? 'all' : 'up');
                  }}
                  style={{ width: `${upPct}%` }}
                  className="h-full bg-emerald-500 hover:bg-emerald-600 transition-all cursor-pointer"
                  title={`Probe berhasil: ${summary.up} perangkat`}
                />
              )}
              {summary.warning > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isWarningActive ? 'all' : 'warning');
                  }}
                  style={{ width: `${warningPct}%` }}
                  className="h-full bg-amber-500 hover:bg-amber-600 transition-all cursor-pointer"
                  title={`UPS Backup / Lemah: ${summary.warning} perangkat`}
                />
              )}
              {summary.degraded > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isDegradedActive ? 'all' : 'degraded');
                  }}
                  style={{ width: `${degradedPct}%` }}
                  className="h-full bg-orange-500 hover:bg-orange-600 transition-all cursor-pointer"
                  title={`Internet terganggu: ${summary.degraded} perangkat`}
                />
              )}
              {summary.down > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isDownActive ? 'all' : 'down');
                  }}
                  style={{ width: `${downPct}%` }}
                  className="h-full bg-red-500 hover:bg-red-600 transition-all cursor-pointer"
                  title={`Perangkat mati: ${summary.down} perangkat`}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isUpActive ? 'all' : 'up');
                  }}
                  className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                    isUpActive ? 'font-semibold text-emerald-700' : ''
                  }`}
                >
                  <span className="w-2 h-2 rounded-xs bg-emerald-500 inline-block" />
                  <span>Probe Berhasil {summary.up}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isWarningActive ? 'all' : 'warning');
                  }}
                  className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                    isWarningActive ? 'font-semibold text-amber-700' : ''
                  }`}
                >
                  <span className="w-2 h-2 rounded-xs bg-amber-500 inline-block" />
                  <span>Peringatan {summary.warning}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isDegradedActive ? 'all' : 'degraded');
                  }}
                  className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                    isDegradedActive ? 'font-semibold text-orange-700' : ''
                  }`}
                >
                  <span className="w-2 h-2 rounded-xs bg-orange-500 inline-block" />
                  <span>Terganggu {summary.degraded}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCategoryFilterChange('all');
                    onStatusFilterChange(isDownActive ? 'all' : 'down');
                  }}
                  className={`inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ${
                    isDownActive ? 'font-semibold text-red-700' : ''
                  }`}
                >
                  <span className="w-2 h-2 rounded-xs bg-red-500 inline-block" />
                  <span>Perangkat Mati {summary.down}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 3 Interactive Metric Tiles (7 cols) */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isUpActive ? 'all' : 'up');
            }}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isUpActive
                ? 'border-emerald-300 ring-2 ring-emerald-600/10'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500">Probe Berhasil</p>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            </div>
            <div className="mt-3">
              <p className="text-2xl font-display font-extrabold text-emerald-700 tabular-nums">
                {summary.up}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {isUpActive ? 'Filter aktif · klik reset' : 'Probe IP/SNMP berhasil'}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCategoryFilterChange('all');
              onStatusFilterChange(isDownActive ? 'all' : 'down');
            }}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isDownActive
                ? 'border-red-300 ring-2 ring-red-600/10'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500">Perangkat Mati</p>
              <AlertOctagon
                className={`w-4 h-4 shrink-0 ${
                  summary.down > 0 ? 'text-red-600' : 'text-slate-300'
                }`}
              />
            </div>
            <div className="mt-3">
              <p
                className={`text-2xl font-display font-extrabold tabular-nums ${
                  summary.down > 0 ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {summary.down}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {isDownActive
                  ? 'Filter aktif · klik reset'
                  : summary.down > 0
                    ? 'Klik untuk lihat perangkat mati'
                    : 'Tidak ada perangkat mati'}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onStatusFilterChange('all');
              onCategoryFilterChange(isUpsActive ? 'all' : 'ups');
            }}
            className={`text-left bg-white border rounded-xl p-5 flex flex-col justify-between transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.99] cursor-pointer ${
              isUpsActive
                ? 'border-amber-300 ring-2 ring-amber-600/10'
                : 'border-slate-200/90 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500">Baterai UPS</p>
              <BatteryCharging className="w-4 h-4 text-amber-600 shrink-0" />
            </div>
            <div className="mt-3">
              <div className="flex items-baseline gap-2">
                <p className="text-2xl font-display font-extrabold text-slate-900 tabular-nums">
                  {summary.avgUpsCharge !== null ? `${summary.avgUpsCharge}%` : '-'}
                </p>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {summary.upsCount} unit
                </span>
              </div>
              <p
                className={`mt-1 text-xs ${
                  summary.upsLowCount > 0
                    ? 'text-amber-700 font-semibold'
                    : 'text-slate-500'
                }`}
              >
                {isUpsActive
                  ? 'Menampilkan UPS · klik reset'
                  : summary.upsLowCount > 0
                    ? `${summary.upsLowCount} UPS baterai rendah`
                    : 'Daya cadangan aman'}
              </p>
            </div>
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar + Live Table */}
      <div
        ref={tableCardRef}
        className="bg-white border border-slate-200/90 rounded-xl overflow-hidden scroll-mt-20"
      >
        <div className="p-4 border-b border-slate-200/90 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
            {[
              { id: 'all', label: `Semua (${summary.total})` },
              { id: 'down', label: `Perangkat Mati (${summary.down})` },
              { id: 'warning', label: `UPS Backup / Lemah (${summary.warning})` },
              { id: 'degraded', label: `Internet Terganggu (${summary.degraded})` },
              { id: 'up', label: `Probe Berhasil (${summary.up})` },
            ].map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onStatusFilterChange(tab.id)}
                  className={`relative px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-slate-900 font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="dashboardStatusPill"
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute inset-0 bg-white rounded-md shadow-xs"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari IP, nama, lokasi... (/)"
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded-lg w-56 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-shadow"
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
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              {summary.total === 0
                ? 'Tambahkan IP perangkat Router, Switch, Access Point, atau Baterai UPS agar sistem mulai memantau setiap 60 detik.'
                : 'Ubah kata kunci pencarian atau pilih filter status lain.'}
            </p>
            {summary.total === 0 && userRole === 'admin' ? (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onOpenAddModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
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
                  {seeding ? 'Menyiapkan Contoh...' : 'Isi 7 Perangkat Contoh (Lab)'}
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
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Perangkat & Lokasi</span>
                      {renderSortIcon('name')}
                    </button>
                  </th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('ip')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Alamat IP</span>
                      {renderSortIcon('ip')}
                    </button>
                  </th>
                  <th className="py-3 px-4">Kategori</th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Status</span>
                      {renderSortIcon('status')}
                    </button>
                  </th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('latency')}
                      className="group/th inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      <span>Latensi / Baterai UPS</span>
                      {renderSortIcon('latency')}
                    </button>
                  </th>
                  <th className="py-3 px-4">SNMP & Cek Terakhir</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 text-xs">
                {sortedDevices.map((device) => (
                  <tr
                    key={device.id}
                    onClick={() => onInspectDevice(device)}
                    className={`group hover:bg-blue-50/35 transition-colors duration-150 cursor-pointer ${
                      device.lastStatus === 'down' ? 'bg-red-50/30' : ''
                    }`}
                  >
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                        {device.name}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {device.location || 'Lokasi belum diisi'}
                        {device.probeMode === 'simulation'
                          ? ' · Simulasi Lab'
                          : device.monitorProfile === 'internet'
                            ? ' · Internet / WAN'
                            : device.monitorProfile === 'ip-only' ||
                                device.probeMode === 'ip-only'
                              ? ' · IP Only'
                              : ' · SNMP + IP'}
                      </p>
                    </td>
                    <td
                      className="py-3 px-4 font-mono text-slate-800 tabular-nums whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <span>
                          {device.ipAddress}
                          {device.snmpPort !== 161 && (
                            <span className="text-slate-500">:{device.snmpPort}</span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyIp(device)}
                          className="p-1 rounded text-slate-400 hover:text-blue-700 hover:bg-blue-50 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                          title="Salin alamat IP"
                          aria-label={`Salin IP ${device.ipAddress}`}
                        >
                          {copiedId === device.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                      {getDeviceCategoryDisplay(device)}
                    </td>
                    <td className="py-3 px-4">
                      <DeviceStatusIndicator
                        status={device.lastStatus}
                        upsOutputSource={device.upsOutputSource}
                        upsBatteryCharge={device.upsBatteryCharge}
                        upsBatteryThreshold={device.upsBatteryThreshold}
                      />
                      {device.probeMode === 'simulation' && (
                        <div
                          className="mt-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <select
                            aria-label={`Simulasi kondisi ${device.name}`}
                            value={device.simState}
                            onChange={(e) =>
                              onSimStateChange(device, e.target.value as SimState)
                            }
                            className="text-[11px] px-1.5 py-0.5 border border-slate-200 rounded bg-white text-slate-600 cursor-pointer"
                          >
                            <option value="normal">Simulasi: Normal</option>
                            <option value="down">Simulasi: Perangkat Mati</option>
                            {device.category === 'ups' && (
                              <option value="low_battery">
                                Simulasi: Baterai Lemah
                              </option>
                            )}
                          </select>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 tabular-nums">
                      {device.category === 'ups' ? (
                        (() => {
                          const isBackup = device.upsOutputSource === 'Baterai';
                          const isLow =
                            device.upsBatteryCharge !== null &&
                            device.upsBatteryCharge <= device.upsBatteryThreshold;
                          const chargeColor = isLow
                            ? 'text-red-700'
                            : isBackup
                              ? 'text-amber-700'
                              : device.upsBatteryCharge !== null
                                ? 'text-emerald-700'
                                : 'text-slate-500';
                          const barColor = isLow
                            ? 'bg-red-500'
                            : isBackup
                              ? 'bg-amber-500'
                              : 'bg-emerald-500';
                          const sourceColor = isBackup
                            ? 'text-amber-700 font-semibold'
                            : device.upsOutputSource === 'Normal (PLN)'
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-500';

                          return (
                            <div className="space-y-1 min-w-[140px]">
                              <div className="flex items-center gap-1.5 font-mono font-semibold">
                                <BatteryCharging
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    isLow
                                      ? 'text-red-600'
                                      : isBackup
                                        ? 'text-amber-600'
                                        : 'text-emerald-600'
                                  }`}
                                />
                                <span className={chargeColor}>
                                  {device.upsBatteryCharge !== null
                                    ? `${device.upsBatteryCharge}%`
                                    : '-'}
                                </span>
                                <span className={`font-sans text-[11px] ${sourceColor}`}>
                                  ·{' '}
                                  {isBackup
                                    ? 'Backup Baterai'
                                    : device.upsOutputSource ?? 'Belum terbaca'}
                                </span>
                              </div>
                              {device.upsBatteryCharge !== null && (
                                <div className="w-28 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                                    style={{
                                      width: `${Math.min(100, Math.max(3, device.upsBatteryCharge))}%`,
                                    }}
                                  />
                                </div>
                              )}
                              <p className="text-[11px] text-slate-500 font-mono">
                                {device.upsBatteryVoltage ?? '-'} ·{' '}
                                {device.upsBatteryMinutes !== null
                                  ? `${device.upsBatteryMinutes} mnt`
                                  : device.lastLatencyMs !== null
                                    ? `${device.lastLatencyMs} ms`
                                    : '-'}
                              </p>
                            </div>
                          );
                        })()
                      ) : (
                        <span className="font-mono text-slate-700">
                          {device.lastLatencyMs !== null
                            ? `${device.lastLatencyMs} ms`
                            : '-'}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {(() => {
                        const snmpInfo = getSnmpDisplayInfo(device);
                        return (
                          <>
                            <p
                              className={`font-mono text-[11px] truncate max-w-[190px] ${
                                snmpInfo.tone === 'warn'
                                  ? 'text-amber-700 font-medium'
                                  : snmpInfo.tone === 'ok'
                                    ? 'text-slate-700 font-medium'
                                    : 'text-slate-400'
                              }`}
                              title={device.lastError ?? snmpInfo.label}
                            >
                              {snmpInfo.label}
                            </p>
                            {snmpInfo.sublabel && (
                              <p className="text-[10px] text-amber-700 mt-0.5">
                                {snmpInfo.sublabel}
                              </p>
                            )}
                            <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                              {formatDateTime(device.lastCheckedAt)}
                            </p>
                          </>
                        );
                      })()}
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
                          title="Lihat detail SNMP"
                        >
                          <Cpu className="w-3 h-3" />
                          <span>SNMP</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onCreateTicketFromDevice(device)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 active:scale-[0.97] transition-all cursor-pointer"
                          title="Buat tiket gangguan"
                        >
                          <TicketPlus className="w-3 h-3" />
                          <span>Tiket</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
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
