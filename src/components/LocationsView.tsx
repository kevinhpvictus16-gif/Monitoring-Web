import { useEffect, useMemo, useRef, useState } from 'react';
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
      <div className="space-y-5">
        {/* Location Header Bar */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleBackToCards}
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Semua Lokasi</span>
            </button>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <h2 className="text-base sm:text-lg font-display font-bold text-[#1E293B] truncate">
                  {selectedGroup.location}
                </h2>
                {selectedGroup.isLocationDown && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#DC2626] whitespace-nowrap">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Lokasi terputus</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                <span>{selectedGroup.total} perangkat</span>
                <span className="mx-1.5 text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#1B6B3A] font-medium">
                  {selectedGroup.reachable} terjangkau
                </span>
                {selectedGroup.slow > 0 && (
                  <>
                    <span className="mx-1.5 text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#D97706] font-medium">
                      {selectedGroup.slow} lambat
                    </span>
                  </>
                )}
                {selectedGroup.unreachable > 0 && (
                  <>
                    <span className="mx-1.5 text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#DC2626] font-semibold">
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
            className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] hover:bg-[#DBEAFE] dark:text-[#93C5FD] dark:bg-[#142845] dark:border-[#2D5185] dark:hover:bg-[#1B365D] rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Buka di Dashboard</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Devices Container */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="p-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs font-semibold text-slate-700 tabular-nums">
              Daftar Perangkat ({selectedDevices.length})
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-initial min-w-[190px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={deviceSearch}
                  onChange={(e) => setDeviceSearch(e.target.value)}
                  placeholder="Cari nama atau IP... (/)"
                  aria-label="Cari perangkat di lokasi ini"
                  className="pl-8 pr-7 py-2 text-xs border border-slate-300 rounded-lg w-full sm:w-56 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6] transition-shadow"
                />
                {deviceSearch && (
                  <button
                    type="button"
                    onClick={() => setDeviceSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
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
                className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-700 cursor-pointer"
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
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-lg cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          {selectedDevices.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-display font-bold text-[#1E293B]">
                Tidak ada perangkat yang sesuai
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Ubah kata kunci pencarian atau pilih jenis perangkat lainnya.
              </p>
            </div>
          ) : (
            <div>
              {/* Mobile Rows (< md) */}
              <div className="md:hidden divide-y divide-slate-200/80">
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
                      className={`p-4 space-y-2.5 ${isUnreachable ? 'bg-red-50/30' : ''}`}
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
                            {getDeviceCategoryDisplay(device)}
                            {device.lastLatencyMs !== null && (
                              <>
                                <span className="mx-1.5 text-slate-300" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-mono tabular-nums">
                                  {device.lastLatencyMs} ms
                                </span>
                              </>
                            )}
                            {upsBattery && (
                              <>
                                <span className="mx-1.5 text-slate-300" aria-hidden="true">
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
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs">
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
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {formatDateTime(device.lastCheckedAt)}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => handleProbe(device)}
                          disabled={probingId === device.id}
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 active:scale-[0.98] cursor-pointer"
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
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 active:scale-[0.98] cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Detail</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onCreateTicketFromDevice(device)}
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0A589C] bg-[#FEF9E7] border border-[#E5980A]/65 rounded-lg hover:bg-[#FDF1C4] dark:text-[#F2B705] dark:bg-[#262011] dark:border-[#8A6212] dark:hover:bg-[#332A15] active:scale-[0.98] cursor-pointer"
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
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                      <th className="py-3 px-5 whitespace-nowrap">Perangkat</th>
                      <th className="py-3 px-4 whitespace-nowrap">Jenis</th>
                      <th className="py-3 px-4 whitespace-nowrap">IP</th>
                      <th className="py-3 px-4 whitespace-nowrap">Status</th>
                      <th className="py-3 px-4 whitespace-nowrap">Respon</th>
                      <th className="py-3 px-4 whitespace-nowrap">Terakhir Dicek</th>
                      <th className="py-3 px-5 text-right whitespace-nowrap">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 text-xs">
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
                          className={`group hover:bg-[#EFF6FF]/75 dark:hover:bg-[#182840] transition-colors duration-150 cursor-pointer ${
                            isUnreachable ? 'bg-red-50/30' : ''
                          }`}
                        >
                          <td className="py-3 px-5 min-w-[180px]">
                            <p className="font-semibold text-[#1E293B] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                              {device.name}
                            </p>
                          </td>

                          <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                            <span className="inline-flex items-center gap-1.5">
                              <CatIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{getDeviceCategoryDisplay(device)}</span>
                            </span>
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

                          <td className="py-3 px-4 min-w-[170px]">
                            <DeviceStatusIndicator
                              status={device.lastStatus}
                              upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                            />
                          </td>

                          <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap text-slate-700">
                            {isUps && upsBattery ? (
                              <div>
                                <p>{upsBattery}</p>
                                {device.lastLatencyMs !== null && (
                                  <p className="text-[11px] text-slate-500 mt-0.5">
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

                          <td className="py-3 px-4 whitespace-nowrap tabular-nums text-[11px] text-slate-500">
                            {formatDateTime(device.lastCheckedAt)}
                          </td>

                          <td
                            className="py-3 px-5 text-right whitespace-nowrap"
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
                                title="Lihat detail perangkat"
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
            </div>
          )}
        </div>
      </div>
    );
  }

  // Main View: Clean Square Grid of Location Cards
  const hasGridFilter = Boolean(trimmedSearch);

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-600 tabular-nums">
          <MapPin className="w-4 h-4 text-[#0A589C] dark:text-[#60A5FA] shrink-0" />
          <span className="font-semibold text-[#1E293B]">
            {allGroups.length} Lokasi
          </span>
          <span className="text-slate-300" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-500">Pilih kotak lokasi untuk melihat perangkat</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:flex-initial min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari lokasi atau perangkat... (/)"
              aria-label="Cari lokasi atau perangkat"
              className="pl-8 pr-7 py-2 text-xs border border-slate-300 rounded-lg w-full sm:w-64 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6] transition-shadow"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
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
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Square Location Cards Grid */}
      {loading && devices.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div
              key={idx}
              className="aspect-square bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col items-center justify-center gap-3"
            >
              <div className="w-10 h-10 bg-slate-100 rounded-xl animate-pulse" />
              <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
              <div className="h-3 w-16 bg-slate-100 rounded animate-pulse" />
            </div>
          ))}
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-12 text-center">
          <MapPin className="w-9 h-9 text-slate-300 mx-auto" />
          <h2 className="mt-3 text-sm font-display font-bold text-[#1E293B]">
            {allGroups.length === 0
              ? 'Belum ada lokasi'
              : 'Tidak ada lokasi yang sesuai'}
          </h2>
          <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
            {allGroups.length === 0
              ? 'Tambahkan perangkat beserta nama lokasinya agar daftar lokasi muncul di sini.'
              : 'Coba ubah kata kunci pencarian Anda.'}
          </p>
          {allGroups.length === 0 && userRole === 'admin' ? (
            <button
              type="button"
              onClick={onOpenAddModal}
              className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] active:scale-[0.98] rounded-lg transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Perangkat</span>
            </button>
          ) : (
            hasGridFilter && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Tampilkan Semua Lokasi</span>
              </button>
            )
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {filteredGroups.map((group) => (
            <button
              key={group.key}
              type="button"
              onClick={() => handleOpenLocation(group)}
              className="group aspect-square text-center bg-white border border-[#E2E8F0] hover:border-[#0A589C]/50 dark:hover:border-[#60A5FA]/50 rounded-xl p-4 sm:p-5 flex flex-col items-center justify-center gap-3 transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl bg-[#EFF6FF] text-[#0A589C] dark:text-[#60A5FA] flex items-center justify-center group-hover:scale-105 transition-transform shrink-0">
                <MapPin className="w-5 h-5" />
              </div>

              <div className="min-w-0 w-full space-y-1">
                <h2 className="text-sm font-display font-bold text-[#1E293B] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors line-clamp-2">
                  {group.location}
                </h2>
                <p className="text-xs text-slate-500 tabular-nums">
                  {group.total} perangkat
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
