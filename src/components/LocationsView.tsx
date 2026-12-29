import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BatteryCharging,
  Check,
  Copy,
  Eye,
  MapPin,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Router,
  Search,
  TicketPlus,
  Wifi,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  isReachableStatus,
  isUnreachableStatus,
  normalizeDeviceCategory,
  type Device,
  type DeviceCategory,
  type LocationSummary,
  type UserRole,
} from '../types/monitoring';
import { DeviceStatusIndicator } from './StatusIndicator';

interface LocationsViewProps {
  devices: Device[];
  locationSummary: LocationSummary[];
  loading: boolean;
  userRole: UserRole;
  onProbeSingle: (device: Device) => Promise<void>;
  onInspectDevice: (device: Device) => void;
  onCreateTicketFromDevice: (device: Device) => void;
  onOpenInDashboard: (location: string) => void;
  onOpenAddModal: () => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

interface LocationGroup {
  key: string;
  location: string;
  devices: Device[];
  total: number;
  reachable: number;
  healthy: number;
  slow: number;
  unreachable: number;
  unknown: number;
  isLocationDown: boolean;
}

const CATEGORY_ICONS: Record<DeviceCategory, typeof Router> = {
  router: Router,
  switch: Network,
  ap: Wifi,
  ups: BatteryCharging,
};

const STATUS_PRIORITY: Record<string, number> = {
  location_down: 0,
  unreachable: 1,
  slow: 2,
  ping_blocked: 3,
  up_unverified: 4,
  unknown: 5,
  up_verified: 6,
};

export function LocationsView({
  devices,
  locationSummary,
  loading,
  userRole,
  onProbeSingle,
  onInspectDevice,
  onCreateTicketFromDevice,
  onOpenInDashboard,
  onOpenAddModal,
  onNotify,
}: LocationsViewProps) {
  const [selectedLocationKey, setSelectedLocationKey] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [probingId, setProbingId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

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

  const summaryByKey = useMemo(() => {
    const map = new Map<string, LocationSummary>();
    for (const item of locationSummary) {
      map.set(item.location.trim().toLowerCase(), item);
    }
    return map;
  }, [locationSummary]);

  const allGroups = useMemo<LocationGroup[]>(() => {
    const grouped = new Map<string, { location: string; devices: Device[] }>();

    for (const device of devices) {
      const locName = (device.location ?? '').trim() || 'Tanpa Lokasi';
      const key = locName.toLowerCase();
      const existing = grouped.get(key);
      if (existing) {
        existing.devices.push(device);
      } else {
        grouped.set(key, { location: locName, devices: [device] });
      }
    }

    const result: LocationGroup[] = [];
    for (const [key, entry] of grouped.entries()) {
      const sortedDevices = [...entry.devices].sort((a, b) => {
        const ra = STATUS_PRIORITY[a.lastStatus] ?? 9;
        const rb = STATUS_PRIORITY[b.lastStatus] ?? 9;
        if (ra !== rb) return ra - rb;
        return a.name.localeCompare(b.name, 'id');
      });

      const fromSummary = summaryByKey.get(key);
      let reachable = 0;
      let slow = 0;
      let unreachable = 0;
      let unknown = 0;
      let hasLocationDownFlag = false;

      for (const d of sortedDevices) {
        if (d.lastStatus === 'slow') {
          slow++;
          reachable++;
        } else if (isReachableStatus(d.lastStatus)) {
          reachable++;
        } else if (isUnreachableStatus(d.lastStatus)) {
          unreachable++;
          if (d.lastStatus === 'location_down') hasLocationDownFlag = true;
        } else {
          unknown++;
        }
      }

      const total = fromSummary?.total ?? sortedDevices.length;
      const effReachable = fromSummary?.reachable ?? reachable;
      const effSlow = fromSummary?.slow ?? slow;
      const effUnreachable = fromSummary?.unreachable ?? unreachable;
      const effUnknown = fromSummary?.unknown ?? unknown;
      const healthy = Math.max(0, effReachable - effSlow);
      const isLocationDown =
        fromSummary?.isLocationDown ??
        (entry.location !== 'Tanpa Lokasi' &&
          (hasLocationDownFlag ||
            effUnreachable >= 2 ||
            (total >= 2 && effUnreachable === total)));

      result.push({
        key,
        location: entry.location,
        devices: sortedDevices,
        total,
        reachable: effReachable,
        healthy,
        slow: effSlow,
        unreachable: effUnreachable,
        unknown: effUnknown,
        isLocationDown,
      });
    }

    result.sort((a, b) => {
      if (a.isLocationDown !== b.isLocationDown) return a.isLocationDown ? -1 : 1;
      if (a.unreachable !== b.unreachable) return b.unreachable - a.unreachable;
      if (a.slow !== b.slow) return b.slow - a.slow;
      if (a.location === 'Tanpa Lokasi') return 1;
      if (b.location === 'Tanpa Lokasi') return -1;
      return a.location.localeCompare(b.location, 'id');
    });

    return result;
  }, [devices, summaryByKey]);

  const statusSummary = useMemo(() => {
    let down = 0;
    let partial = 0;
    let slow = 0;
    let healthy = 0;
    for (const g of allGroups) {
      if (g.isLocationDown) down++;
      else if (g.unreachable > 0) partial++;
      else if (g.slow > 0) slow++;
      else healthy++;
    }
    return { down, partial, slow, healthy };
  }, [allGroups]);

  const selectedGroup = useMemo(() => {
    if (!selectedLocationKey) return null;
    return allGroups.find((g) => g.key === selectedLocationKey) ?? null;
  }, [allGroups, selectedLocationKey]);

  // Clear selection if location no longer exists after deletion
  useEffect(() => {
    if (selectedLocationKey && allGroups.length > 0 && !selectedGroup) {
      setSelectedLocationKey(null);
    }
  }, [selectedLocationKey, allGroups.length, selectedGroup]);

  const trimmedSearch = search.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!trimmedSearch) return allGroups;
    return allGroups.filter((group) => {
      if (group.location.toLowerCase().includes(trimmedSearch)) return true;
      return group.devices.some(
        (d) =>
          d.name.toLowerCase().includes(trimmedSearch) ||
          d.ipAddress.toLowerCase().includes(trimmedSearch),
      );
    });
  }, [allGroups, trimmedSearch]);

  const selectedDevices = useMemo(() => {
    if (!selectedGroup) return [];
    const q = deviceSearch.trim().toLowerCase();
    return selectedGroup.devices.filter((d) => {
      if (categoryFilter !== 'all' && normalizeDeviceCategory(d.category) !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.ipAddress.toLowerCase().includes(q) ||
        getDeviceCategoryDisplay(d).toLowerCase().includes(q)
      );
    });
  }, [selectedGroup, deviceSearch, categoryFilter]);

  const handleOpenLocation = (group: LocationGroup) => {
    setSelectedLocationKey(group.key);
    setDeviceSearch('');
    setCategoryFilter('all');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToCards = () => {
    setSelectedLocationKey(null);
    setDeviceSearch('');
    setCategoryFilter('all');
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

  // Detail View: Devices inside the clicked location
  if (selectedGroup) {
    const hasDeviceFilter = Boolean(deviceSearch.trim()) || categoryFilter !== 'all';

    return (
      <div className="space-y-6">
        {/* Flat Location Detail Header */}
        <div className="pb-5 border-b border-slate-200 dark:border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleBackToCards}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Semua Lokasi</span>
            </button>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <h2 className="text-base sm:text-lg font-display font-semibold text-slate-900 dark:text-[#F0F4F8] truncate capitalize">
                  {selectedGroup.location}
                </h2>
                {selectedGroup.isLocationDown && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#DC2626] dark:text-[#E15370] whitespace-nowrap">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Lokasi terputus</span>
                  </span>
                )}
              </div>
              <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                <span>{selectedGroup.total} perangkat</span>
                <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#16A34A] dark:text-[#2DD4BF] font-medium">
                  {selectedGroup.reachable} terjangkau
                </span>
                {selectedGroup.slow > 0 && (
                  <>
                    <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#D97706] dark:text-[#D9822B] font-medium">
                      {selectedGroup.slow} lambat
                    </span>
                  </>
                )}
                {selectedGroup.unreachable > 0 && (
                  <>
                    <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#DC2626] dark:text-[#E15370] font-semibold">
                      {selectedGroup.unreachable} gagal
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenInDashboard(selectedGroup.location)}
            className="min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/10 border border-[#0A589C]/25 dark:border-[#3B82F6]/25 hover:bg-[#0A589C]/15 dark:hover:bg-[#2563EB]/15 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Buka di Dashboard</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Flush Full-Width Devices List */}
        <div>
          <div className="pb-4 border-b border-slate-200 dark:border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400 tabular-nums">
              Daftar Perangkat ({selectedDevices.length})
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-initial min-w-[190px]">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={deviceSearch}
                  onChange={(e) => setDeviceSearch(e.target.value)}
                  placeholder="Cari nama atau IP... (/)"
                  aria-label="Cari perangkat di lokasi ini"
                  className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md w-full sm:w-56 bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                />
                {deviceSearch && (
                  <button
                    type="button"
                    onClick={() => setDeviceSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    aria-label="Hapus pencarian"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="Filter jenis perangkat"
                className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <option value="all">Semua Jenis</option>
                {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>

              {hasDeviceFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setDeviceSearch('');
                    setCategoryFilter('all');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-white/[0.04] rounded-md cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          {selectedDevices.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
                Tidak ada perangkat yang sesuai
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Ubah kata kunci pencarian atau pilih jenis perangkat lainnya.
              </p>
            </div>
          ) : (
            <div>
              {/* Mobile Rows (< md) */}
              <div className="md:hidden divide-y divide-slate-200 dark:divide-white/[0.08]">
                {selectedDevices.map((device) => {
                  const isUps = normalizeDeviceCategory(device.category) === 'ups';
                  const displayAddress = isUps
                    ? `${device.ipAddress}:${device.snmpPort}`
                    : device.ipAddress;
                  const isUnreachable = isUnreachableStatus(device.lastStatus);
                  const upsBattery =
                    isUps && !device.upsTelemetryMissing?.includes('upsBatteryVoltage')
                      ? device.upsBatteryVoltage
                      : null;

                  return (
                    <div
                      key={device.id}
                      className={`py-4 space-y-2.5 ${isUnreachable ? 'bg-[#DC2626]/[0.04] dark:bg-[#BE123C]/[0.06] -mx-4 px-4' : ''}`}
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
                            {getDeviceCategoryDisplay(device)}
                            {device.lastLatencyMs !== null && (
                              <>
                                <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-mono tabular-nums">
                                  {device.lastLatencyMs} ms
                                </span>
                              </>
                            )}
                            {upsBattery && (
                              <>
                                <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-mono tabular-nums">{upsBattery}</span>
                              </>
                            )}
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

                      <div className="flex items-center justify-between gap-2 text-xs">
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
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {formatDateTime(device.lastCheckedAt)}
                        </span>
                      </div>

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
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table (>= md) */}
              <div className="hidden md:block overflow-x-auto smooth-scroll">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400">
                      <th className="py-3 pr-4 whitespace-nowrap">Perangkat</th>
                      <th className="py-3 px-4 whitespace-nowrap">Jenis</th>
                      <th className="py-3 px-4 whitespace-nowrap">IP</th>
                      <th className="py-3 px-4 whitespace-nowrap">Status</th>
                      <th className="py-3 px-4 whitespace-nowrap">Respon</th>
                      <th className="py-3 px-4 whitespace-nowrap">Terakhir Dicek</th>
                      <th className="py-3 pl-4 text-right whitespace-nowrap">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                    {selectedDevices.map((device) => {
                      const normalizedCat = normalizeDeviceCategory(device.category);
                      const CatIcon = CATEGORY_ICONS[normalizedCat];
                      const isUps = normalizedCat === 'ups';
                      const displayAddress = isUps
                        ? `${device.ipAddress}:${device.snmpPort}`
                        : device.ipAddress;
                      const isUnreachable = isUnreachableStatus(device.lastStatus);
                      const upsBattery =
                        isUps && !device.upsTelemetryMissing?.includes('upsBatteryVoltage')
                          ? device.upsBatteryVoltage
                          : null;

                      return (
                        <tr
                          key={device.id}
                          tabIndex={0}
                          onClick={() => onInspectDevice(device)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && e.target === e.currentTarget) {
                              onInspectDevice(device);
                            }
                          }}
                          className={`group hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer ${
                            isUnreachable ? 'bg-[#DC2626]/[0.03] dark:bg-[#BE123C]/[0.05]' : ''
                          }`}
                        >
                          <td className="py-3 pr-4 min-w-[180px]">
                            <p className="font-semibold text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                              {device.name}
                            </p>
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap text-slate-600 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1.5">
                              <CatIcon className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                              <span>{getDeviceCategoryDisplay(device)}</span>
                            </span>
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

                          <td className="py-3 px-4 min-w-[170px]">
                            <DeviceStatusIndicator
                              status={device.lastStatus}
                              upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                              latencyMs={device.lastLatencyMs}
                              latencyThresholdMs={device.latencyThresholdMs}
                            />
                          </td>

                          <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {isUps && upsBattery ? (
                              <div>
                                <p>{upsBattery}</p>
                                {device.lastLatencyMs !== null && (
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    {device.lastLatencyMs} ms
                                  </p>
                                )}
                              </div>
                            ) : (
                              <span>
                                {device.lastLatencyMs !== null
                                  ? `${device.lastLatencyMs} ms`
                                  : '-'}
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                            {formatDateTime(device.lastCheckedAt)}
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
                                title="Lihat detail perangkat"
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
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Main View: Flat Borderless Toolbar + Hairline Location Matrix
  const hasGridFilter = Boolean(trimmedSearch);

  return (
    <div className="space-y-6">
      {/* Flat Toolbar */}
      <div className="pb-4 border-b border-slate-200 dark:border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <MapPin className="w-4 h-4 text-[#0A589C] dark:text-[#60A5FA] shrink-0" />
          <span className="font-semibold text-slate-900 dark:text-[#F0F4F8] font-mono">
            {allGroups.length} Lokasi
          </span>
          {allGroups.length > 0 ? (
            <>
              {statusSummary.healthy > 0 && (
                <>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[#16A34A] dark:text-[#2DD4BF]">
                    {statusSummary.healthy} online
                  </span>
                </>
              )}
              {statusSummary.slow > 0 && (
                <>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[#D97706] dark:text-[#D9822B]">
                    {statusSummary.slow} lambat
                  </span>
                </>
              )}
              {statusSummary.partial > 0 && (
                <>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[#DC2626] dark:text-[#E15370]">
                    {statusSummary.partial} parsial
                  </span>
                </>
              )}
              {statusSummary.down > 0 && (
                <>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[#DC2626] dark:text-[#E15370]">
                    {statusSummary.down} terputus
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                ·
              </span>
              <span>Pilih lokasi untuk melihat perangkat</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:flex-initial min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari lokasi atau perangkat... (/)"
              aria-label="Cari lokasi atau perangkat"
              className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md w-full sm:w-64 bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Hapus pencarian"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {hasGridFilter && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-white/[0.04] rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Flat Location Tile Grid (No Empty Trailing Matrix Frame) */}
      {loading && devices.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-3">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="h-[144px] rounded-lg border border-slate-200 dark:border-white/[0.09] bg-white dark:bg-[#11161F] p-3.5 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="h-2.5 w-12 bg-slate-100 dark:bg-[#131922] rounded animate-pulse" />
                <div className="h-2.5 w-7 bg-slate-100 dark:bg-[#131922] rounded animate-pulse" />
              </div>
              <div className="space-y-2">
                <div className="h-6 w-12 bg-slate-100 dark:bg-[#131922] rounded animate-pulse" />
                <div className="h-3.5 w-24 bg-slate-100 dark:bg-[#131922] rounded animate-pulse" />
              </div>
              <div className="space-y-1.5">
                <div className="h-1 w-full bg-slate-100 dark:bg-[#131922] rounded-full animate-pulse" />
                <div className="h-2.5 w-16 bg-slate-100 dark:bg-[#131922] rounded animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="py-14 text-center">
          <MapPin className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <h2 className="mt-3 text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
            {allGroups.length === 0
              ? 'Belum ada lokasi'
              : 'Tidak ada lokasi yang sesuai'}
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
            {allGroups.length === 0
              ? 'Tambahkan perangkat beserta nama lokasinya agar daftar lokasi muncul di sini.'
              : 'Coba ubah kata kunci pencarian Anda.'}
          </p>
          {allGroups.length === 0 && userRole === 'admin' ? (
            <button
              type="button"
              onClick={onOpenAddModal}
              className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Perangkat</span>
            </button>
          ) : (
            hasGridFilter && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] rounded-md cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Tampilkan Semua Lokasi</span>
              </button>
            )
          )}
        </div>
      ) : (
        <motion.div
          layout
          className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-3"
        >
          <AnimatePresence initial={false} mode="popLayout">
            {filteredGroups.map((group, idx) => {
              const locAvailPct =
                group.total > 0 ? Math.round((group.reachable / group.total) * 100) : 0;
              const locHealthyPct = group.total > 0 ? (group.healthy / group.total) * 100 : 0;
              const locSlowPct = group.total > 0 ? (group.slow / group.total) * 100 : 0;
              const locDownPct = group.total > 0 ? (group.unreachable / group.total) * 100 : 0;

              const tone: 'down' | 'partial' | 'slow' | 'healthy' = group.isLocationDown
                ? 'down'
                : group.unreachable > 0
                  ? 'partial'
                  : group.slow > 0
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

              const cellSurfaceClass =
                tone === 'down'
                  ? 'border-[#DC2626]/30 dark:border-[#BE123C]/40 bg-[#DC2626]/[0.04] dark:bg-[#BE123C]/[0.08] hover:border-[#DC2626]/45 dark:hover:border-[#BE123C]/55 hover:bg-[#DC2626]/[0.07] dark:hover:bg-[#BE123C]/[0.12]'
                  : tone === 'partial'
                    ? 'border-[#DC2626]/25 dark:border-[#BE123C]/30 bg-white dark:bg-[#11161F] hover:border-[#DC2626]/40 dark:hover:border-[#BE123C]/45 hover:bg-slate-50 dark:hover:bg-[#161D28]'
                    : tone === 'slow'
                      ? 'border-[#D97706]/25 dark:border-[#C26D1F]/30 bg-white dark:bg-[#11161F] hover:border-[#D97706]/40 dark:hover:border-[#C26D1F]/45 hover:bg-slate-50 dark:hover:bg-[#161D28]'
                      : 'border-slate-200 dark:border-white/[0.09] bg-white dark:bg-[#11161F] hover:border-slate-300 dark:hover:border-white/[0.16] hover:bg-slate-50 dark:hover:bg-[#161D28]';

              return (
                <motion.button
                  key={group.key}
                  layout
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{
                    duration: 0.18,
                    delay: Math.min(idx * 0.02, 0.14),
                  }}
                  type="button"
                  onClick={() => handleOpenLocation(group)}
                  title={`${group.location}: ${group.reachable}/${group.total} terjangkau${group.slow > 0 ? `, ${group.slow} lambat` : ''}${group.unreachable > 0 ? `, ${group.unreachable} gagal` : ''}`}
                  className={`relative h-[144px] w-full p-3.5 rounded-lg border flex flex-col justify-between text-left transition-colors cursor-pointer overflow-hidden ${cellSurfaceClass}`}
                >
                  {/* Top Row: Live Status Dot + Availability % */}
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <span className="relative flex h-1.5 w-1.5 shrink-0" aria-hidden="true">
                        {tone === 'down' && (
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#DC2626] dark:bg-[#BE123C] opacity-60" />
                        )}
                        <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${dotColorClass}`} />
                      </span>
                      <span
                        className={`text-[10px] font-semibold uppercase tracking-[0.06em] truncate ${statusTextClass}`}
                      >
                        {statusLabel}
                      </span>
                    </span>
                    <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {locAvailPct}%
                    </span>
                  </div>

                  {/* Middle Row: Hero Unit Ratio + Site Name */}
                  <div>
                    <div className="flex items-baseline gap-0.5 tabular-nums leading-none">
                      <span className="text-2xl font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                        {group.reachable}
                      </span>
                      <span className="text-xs font-mono text-slate-400 dark:text-slate-500">
                        /{group.total}
                      </span>
                    </div>
                    <h2 className="mt-1.5 text-[13px] font-display font-semibold text-slate-800 dark:text-slate-200 truncate capitalize">
                      {group.location}
                    </h2>
                  </div>

                  {/* Bottom Row: Hairline Segmented Bar + Readout */}
                  <div className="space-y-1.5">
                    <div
                      className="h-1 w-full rounded-full bg-slate-200/80 dark:bg-white/[0.08] overflow-hidden flex gap-px"
                      aria-hidden="true"
                    >
                      {group.healthy > 0 && (
                        <span
                          style={{ width: `${locHealthyPct}%` }}
                          className="h-full bg-[#16A34A] dark:bg-[#0D9488]"
                        />
                      )}
                      {group.slow > 0 && (
                        <span
                          style={{ width: `${locSlowPct}%` }}
                          className="h-full bg-[#D97706] dark:bg-[#C26D1F]"
                        />
                      )}
                      {group.unreachable > 0 && (
                        <span
                          style={{ width: `${locDownPct}%` }}
                          className="h-full bg-[#DC2626] dark:bg-[#BE123C]"
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-1 text-[10.5px] font-mono tabular-nums leading-snug">
                      {group.unreachable > 0 ? (
                        <>
                          <span className="text-[#16A34A] dark:text-[#2DD4BF] truncate">
                            {group.reachable} ok
                          </span>
                          <span className="text-[#DC2626] dark:text-[#E15370] font-semibold shrink-0">
                            {group.unreachable} gagal
                          </span>
                        </>
                      ) : group.slow > 0 ? (
                        <>
                          <span className="text-[#16A34A] dark:text-[#2DD4BF] truncate">
                            {group.healthy} ok
                          </span>
                          <span className="text-[#D97706] dark:text-[#D9822B] font-semibold shrink-0">
                            {group.slow} lambat
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400 truncate">
                          {group.total} normal
                        </span>
                      )}
                    </div>
                  </div>
                </motion.button>
              );
            })}
          </AnimatePresence>
        </motion.div>
      )}
    </div>
  );
}
