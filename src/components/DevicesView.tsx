import { useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BatteryCharging,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Router,
  Search,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  normalizeDeviceCategory,
  SWITCH_TYPE_LABELS,
  type Device,
  type DeviceCategory,
  type DevicesResponse,
  type SwitchType,
  type UserRole,
} from '../types/monitoring';
import { DeviceStatusIndicator, RouterSnmpBadge } from './StatusIndicator';

const CATEGORY_ICONS: Record<DeviceCategory, typeof Router> = {
  router: Router,
  switch: Network,
  ap: Wifi,
  ups: BatteryCharging,
};

export type DeviceSortKey = 'name' | 'ip' | 'status' | 'latency';

const INVENTORY_STATUS_FILTER_LABELS: Record<string, string> = {
  reachable: 'Terjangkau',
  slow: 'Lambat',
  unreachable_all: 'Tidak Terjangkau',
  unknown: 'Belum Dicek',
};

interface DevicesViewProps {
  data: DevicesResponse | null;
  loading: boolean;
  userRole: UserRole;
  search: string;
  onSearchChange: (val: string) => void;
  statusFilter: string;
  onStatusFilterChange: (val: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (val: string) => void;
  switchTypeFilter: string;
  onSwitchTypeFilterChange: (val: string) => void;
  locationFilter: string;
  onLocationFilterChange: (val: string) => void;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  sortKey: DeviceSortKey | null;
  sortDir: 'asc' | 'desc';
  onSortChange: (key: DeviceSortKey | null, dir: 'asc' | 'desc') => void;
  onOpenAddModal: () => void;
  onEditDevice: (device: Device) => void;
  onDeleteDevice: (device: Device) => Promise<void>;
  onProbeSingle: (device: Device) => Promise<void>;
  onInspectDevice: (device: Device) => void;
  onSeedDemo: () => Promise<void>;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function DevicesView({
  data,
  loading,
  userRole,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  categoryFilter,
  onCategoryFilterChange,
  switchTypeFilter,
  onSwitchTypeFilterChange,
  locationFilter,
  onLocationFilterChange,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  sortKey,
  sortDir,
  onSortChange,
  onOpenAddModal,
  onEditDevice,
  onDeleteDevice,
  onProbeSingle,
  onInspectDevice,
  onSeedDemo,
  onNotify,
}: DevicesViewProps) {
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [probingId, setProbingId] = useState<number | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const tableCardRef = useRef<HTMLDivElement | null>(null);

  const rawDevices = data?.devices ?? [];
  const total = data?.summary.total ?? 0;
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize,
    total: 0,
    totalPages: 1,
  };
  const locationOptions = useMemo(() => {
    const names = (data?.summary.locationSummary ?? []).map((item) => item.location);
    if (
      locationFilter &&
      !names.some((name) => name.toLowerCase() === locationFilter.toLowerCase())
    ) {
      names.push(locationFilter);
    }
    return names;
  }, [data?.summary.locationSummary, locationFilter]);

  const hasActiveFilters =
    categoryFilter !== 'all' ||
    switchTypeFilter !== 'all' ||
    statusFilter !== 'all' ||
    Boolean(locationFilter) ||
    search.trim().length > 0;

  const handleResetFilters = () => {
    onCategoryFilterChange('all');
    onSwitchTypeFilterChange('all');
    onStatusFilterChange('all');
    onLocationFilterChange('');
    onSearchChange('');
  };

  const handlePageNav = (nextPage: number) => {
    onPageChange(nextPage);
    tableCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Sorting is handled by the server so it applies to the whole result set,
  // not just the current page.
  const devices = rawDevices;

  const toggleSort = (key: DeviceSortKey) => {
    if (sortKey === key) {
      if (sortDir === 'asc') {
        onSortChange(key, 'desc');
      } else {
        onSortChange(null, 'asc');
      }
    } else {
      onSortChange(key, 'asc');
    }
  };

  const renderSortIcon = (key: DeviceSortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="w-3 h-3 text-slate-400 dark:text-slate-500" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    );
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

  const handleDelete = async (device: Device) => {
    setDeletingId(device.id);
    try {
      await onDeleteDevice(device);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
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

  return (
    <div className="space-y-6">
      {/* Header action bar (Admin only — page title already in top bar) */}
      {userRole === 'admin' && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleSeed}
            disabled={seeding}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer whitespace-nowrap"
          >
            {seeding ? 'Membuat Contoh...' : 'Isi Contoh Lab'}
          </button>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tambah Perangkat</span>
          </button>
        </div>
      )}

      {/* Flat Hairline Category Matrix */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 dark:bg-white/[0.08] border border-slate-200 dark:border-white/[0.08] rounded-md overflow-hidden">
        {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => {
          const active = categoryFilter === cat;
          const Icon = CATEGORY_ICONS[cat];
          return (
            <button
              key={cat}
              type="button"
              onClick={() => onCategoryFilterChange(active ? 'all' : cat)}
              className={`group relative text-left px-4 py-3 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#EFF6FF] dark:bg-[#131B29] text-[#0A589C] dark:text-[#60A5FA]'
                  : 'bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-[#131922] text-slate-900 dark:text-[#F0F4F8]'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0A589C] dark:bg-[#2563EB]"
                />
              )}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      active
                        ? 'text-[#0A589C] dark:text-[#60A5FA]'
                        : 'text-slate-400 dark:text-slate-500 group-hover:text-slate-700 dark:group-hover:text-slate-300'
                    }`}
                  />
                  <p className="text-sm font-display font-semibold truncate">
                    {CATEGORY_LABELS[cat]}
                  </p>
                </div>
                {active && (
                  <span className="text-[11px] font-medium text-[#0A589C] dark:text-[#60A5FA] shrink-0">
                    Aktif
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Borderless Flush Devices Table Section */}
      <div ref={tableCardRef} className="scroll-mt-20">
        <div className="pb-3.5 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari nama, IP, atau lokasi..."
                aria-label="Cari perangkat jaringan"
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 w-full sm:w-60 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => onStatusFilterChange(e.target.value)}
              aria-label="Filter status perangkat"
              className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer"
            >
              <option value="all">Semua Status</option>
              <option value="reachable">Terjangkau</option>
              <option value="slow">Lambat</option>
              <option value="unreachable_all">Tidak Terjangkau</option>
              <option value="unknown">Belum Dicek</option>
            </select>

            <select
              value={locationFilter}
              onChange={(e) => onLocationFilterChange(e.target.value)}
              aria-label="Filter lokasi perangkat"
              className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer max-w-52"
            >
              <option value="">Semua Lokasi</option>
              {locationOptions.map((locName) => (
                <option key={locName} value={locName}>
                  {locName}
                </option>
              ))}
            </select>

            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              aria-label="Jumlah baris per halaman"
              className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 tabular-nums focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer"
              title="Baris per halaman"
            >
              <option value={25}>25 / hal</option>
              <option value={50}>50 / hal</option>
              <option value={100}>100 / hal</option>
            </select>

            {categoryFilter === 'switch' && (
              <div className="inline-flex items-center gap-0.5 p-0.5 bg-[#F8FAFC] dark:bg-[#0F141C] rounded-md border border-slate-200 dark:border-white/[0.1]">
                <button
                  type="button"
                  onClick={() => onSwitchTypeFilterChange('all')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    switchTypeFilter === 'all'
                      ? 'bg-white dark:bg-[#1A222D] text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Semua Switch
                </button>
                {(Object.keys(SWITCH_TYPE_LABELS) as SwitchType[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => onSwitchTypeFilterChange(st)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      switchTypeFilter === st
                        ? 'bg-white dark:bg-[#1A222D] text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {SWITCH_TYPE_LABELS[st]}
                  </button>
                ))}
              </div>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-[#F0F4F8] bg-slate-100 dark:bg-[#1A222D] hover:bg-slate-200/80 dark:hover:bg-[#232D3B] rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {hasActiveFilters ? (
              <>
                Cocok:{' '}
                <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  {pagination.total}
                </strong>{' '}
                dari {total} perangkat
              </>
            ) : (
              <>
                Total:{' '}
                <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  {total}
                </strong>{' '}
                perangkat
              </>
            )}
          </span>
        </div>

        {/* Active Filter Chips */}
        {hasActiveFilters && (
          <div className="py-2.5 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">
                Filter aktif:
              </span>
              {categoryFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onCategoryFilterChange('all')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                  aria-label="Hapus filter kategori"
                >
                  <span>
                    Kategori:{' '}
                    {CATEGORY_LABELS[categoryFilter as DeviceCategory] ?? categoryFilter}
                  </span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              {categoryFilter === 'switch' && switchTypeFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onSwitchTypeFilterChange('all')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                  aria-label="Hapus filter tipe switch"
                >
                  <span>
                    Tipe: {SWITCH_TYPE_LABELS[switchTypeFilter as SwitchType] ?? switchTypeFilter}
                  </span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              {statusFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onStatusFilterChange('all')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                  aria-label="Hapus filter status"
                >
                  <span>
                    Status: {INVENTORY_STATUS_FILTER_LABELS[statusFilter] ?? statusFilter}
                  </span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
              {locationFilter && (
                <button
                  type="button"
                  onClick={() => onLocationFilterChange('')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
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
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 rounded-md hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 transition-colors cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <span>Cari: &ldquo;{search.trim()}&rdquo;</span>
                  <X className="w-3 h-3 shrink-0" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset Semua</span>
            </button>
          </div>
        )}

        {loading && !data ? (
          <div className="py-6 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-10 bg-slate-100 dark:bg-white/[0.04] rounded-md animate-pulse"
              />
            ))}
          </div>
        ) : devices.length === 0 ? (
          <div className="py-14 text-center border-b border-slate-200 dark:border-white/[0.08]">
            <Router className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <h3 className="mt-3 text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
              {total === 0
                ? 'Belum ada perangkat jaringan terdaftar'
                : 'Tidak ada perangkat sesuai filter'}
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              {total === 0
                ? 'Tambahkan perangkat secara manual untuk mulai pemantauan.'
                : 'Ubah kategori, status, lokasi, atau kata kunci pencarian.'}
            </p>
            {total === 0 && userRole === 'admin' ? (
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
                  className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] rounded-md transition-colors cursor-pointer"
                >
                  {seeding ? 'Membuat Contoh...' : 'Isi Contoh Lab'}
                </button>
              </div>
            ) : (
              hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] rounded-md cursor-pointer"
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
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 pr-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer transition-colors"
                    >
                      <span>Nama</span>
                      {renderSortIcon('name')}
                    </button>
                  </th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('ip')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer transition-colors"
                    >
                      <span>IP</span>
                      {renderSortIcon('ip')}
                    </button>
                  </th>
                  <th className="py-3 px-4">Lokasi</th>
                  <th className="py-3 px-4">Kategori</th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer transition-colors"
                    >
                      <span>Status</span>
                      {renderSortIcon('status')}
                    </button>
                  </th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('latency')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer transition-colors"
                    >
                      <span>Latensi / Tegangan</span>
                      {renderSortIcon('latency')}
                    </button>
                  </th>
                  <th className="py-3 px-4">Terakhir Dicek</th>
                  <th className="py-3 px-4">Uptime</th>
                  <th className="py-3 pl-4 text-right">Kelola</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                {devices.map((device) => {
                  const isRouter = normalizeDeviceCategory(device.category) === 'router';
                  const isUps = normalizeDeviceCategory(device.category) === 'ups';
                  const displayAddress = isUps
                    ? `${device.ipAddress}:${device.snmpPort}`
                    : device.ipAddress;
                  return (
                    <tr
                      key={device.id}
                      onClick={() => onInspectDevice(device)}
                      className="group hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                    >
                      <td className="py-3 pr-4">
                        <p className="font-semibold text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                          {device.name}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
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
                        className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <span>{displayAddress}</span>
                          <button
                            type="button"
                            onClick={() => handleCopyIp(device)}
                            className="p-1 rounded text-slate-400 hover:text-[#0A589C] dark:hover:text-[#60A5FA] hover:bg-slate-100 dark:hover:bg-[#1A222D] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                            title="Salin alamat IP"
                            aria-label={`Salin alamat ${displayAddress}`}
                          >
                            {copiedId === device.id ? (
                              <Check className="w-3 h-3 text-[#16A34A] dark:text-[#2DD4BF]" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                        {device.location || '-'}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {getDeviceCategoryDisplay(device)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-col items-start gap-1">
                          <DeviceStatusIndicator
                            status={device.lastStatus}
                            upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                            latencyMs={device.lastLatencyMs}
                            latencyThresholdMs={device.latencyThresholdMs}
                          />
                          {((isRouter && device.monitorProfile === 'snmp') || isUps) && (
                            <>
                              <RouterSnmpBadge status={device.snmpStatus} />
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                v{device.snmpVersion} · Port {device.snmpPort}
                              </span>
                            </>
                          )}
                          {isUps && (
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              {device.upsTelemetryMissing?.includes('upsOutputSource')
                                ? '-'
                                : device.upsOutputSource ?? '-'}
                            </span>
                          )}
                          {isUps && device.snmpStatus !== 'ok' && device.snmpError && (
                            <span className="text-[10px] text-[#D97706] dark:text-[#D9822B] max-w-40">
                              {device.snmpError}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                        {isUps
                          ? device.upsTelemetryMissing?.includes('upsBatteryVoltage')
                            ? '-'
                            : device.upsBatteryVoltage ?? '-'
                          : device.lastLatencyMs !== null
                            ? `${device.lastLatencyMs} ms`
                            : '-'}
                      </td>
                      <td className="py-3 px-4 text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {formatDateTime(device.lastCheckedAt)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                        {isRouter || isUps
                          ? isUps && device.upsTelemetryMissing?.includes('sysUpTime')
                            ? '-'
                            : device.sysUptime ?? '-'
                          : '-'}
                      </td>
                      <td
                        className="py-3 pl-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleProbe(device)}
                            disabled={probingId === device.id}
                            className="p-1.5 rounded-md border border-slate-200 dark:border-white/[0.1] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8] hover:bg-slate-100 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                            title="Cek IP sekarang"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                probingId === device.id ? 'animate-spin' : ''
                              }`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => onInspectDevice(device)}
                            className="p-1.5 rounded-md border border-slate-200 dark:border-white/[0.1] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8] hover:bg-slate-100 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                            title="Lihat detail probe & riwayat"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {userRole === 'admin' && (
                            <>
                              <button
                                type="button"
                                onClick={() => onEditDevice(device)}
                                className="p-1.5 rounded-md border border-slate-200 dark:border-white/[0.1] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8] hover:bg-slate-100 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                                title="Edit perangkat"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              {confirmDeleteId === device.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(device)}
                                    disabled={deletingId === device.id}
                                    className="px-2 py-1 text-[11px] font-semibold bg-[#DC2626] hover:bg-[#B91C1C] dark:bg-[#BE123C] dark:hover:bg-[#9F1239] text-white rounded-md transition-colors cursor-pointer"
                                  >
                                    {deletingId === device.id ? '...' : 'Hapus'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-2 py-1 text-[11px] font-medium bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] text-slate-600 dark:text-slate-300 rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(device.id)}
                                  className="p-1.5 rounded-md border border-slate-200 dark:border-white/[0.1] text-[#DC2626] dark:text-[#E15370] hover:bg-[#DC2626]/10 dark:hover:bg-[#BE123C]/10 transition-colors cursor-pointer"
                                  title="Hapus perangkat"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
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
          <div className="pt-3.5 border-t border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
            <p className="tabular-nums">
              Menampilkan{' '}
              <span className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                {devices.length}
              </span>{' '}
              dari{' '}
              <span className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                {pagination.total}
              </span>{' '}
              perangkat · Hal {pagination.page}/{pagination.totalPages}
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => handlePageNav(page - 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-40 transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Sebelumnya</span>
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => handlePageNav(page + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-40 transition-colors cursor-pointer"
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
