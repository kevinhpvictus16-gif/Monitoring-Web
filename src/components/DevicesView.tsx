import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BatteryCharging,
  Check,
  Copy,
  Cpu,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Router,
  Search,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  getSnmpDisplayInfo,
  SWITCH_TYPE_LABELS,
  type Device,
  type DeviceCategory,
  type DevicesResponse,
  type SwitchType,
  type UserRole,
} from '../types/monitoring';
import { DeviceStatusIndicator } from './StatusIndicator';

const CATEGORY_ICONS: Record<DeviceCategory, typeof Router> = {
  router: Router,
  switch: Network,
  ap: Wifi,
  ups: BatteryCharging,
};

type DeviceSortKey = 'name' | 'ip' | 'status';

function ipToNumber(ip: string): number {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return 0;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

const STATUS_RANK: Record<string, number> = {
  down: 0,
  warning: 1,
  unknown: 2,
  up: 3,
};

interface DevicesViewProps {
  data: DevicesResponse | null;
  loading: boolean;
  userRole: UserRole;
  search: string;
  onSearchChange: (val: string) => void;
  categoryFilter: string;
  onCategoryFilterChange: (val: string) => void;
  switchTypeFilter: string;
  onSwitchTypeFilterChange: (val: string) => void;
  onOpenAddModal: () => void;
  onOpenBulkModal: () => void;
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
  categoryFilter,
  onCategoryFilterChange,
  switchTypeFilter,
  onSwitchTypeFilterChange,
  onOpenAddModal,
  onOpenBulkModal,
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
  const [sortKey, setSortKey] = useState<DeviceSortKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const rawDevices = data?.devices ?? [];
  const total = data?.summary.total ?? 0;
  const hasActiveFilters =
    categoryFilter !== 'all' || switchTypeFilter !== 'all' || search.trim().length > 0;

  const devices = useMemo(() => {
    if (!sortKey) return rawDevices;
    const copy = [...rawDevices];
    copy.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') {
        cmp = a.name.localeCompare(b.name, 'id');
      } else if (sortKey === 'ip') {
        cmp = ipToNumber(a.ipAddress) - ipToNumber(b.ipAddress);
      } else if (sortKey === 'status') {
        cmp = (STATUS_RANK[a.lastStatus] ?? 9) - (STATUS_RANK[b.lastStatus] ?? 9);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rawDevices, sortKey, sortDir]);

  const toggleSort = (key: DeviceSortKey) => {
    if (sortKey === key) {
      if (sortDir === 'asc') {
        setSortDir('desc');
      } else {
        setSortKey(null);
      }
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const renderSortIcon = (key: DeviceSortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="w-3 h-3 text-slate-400" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-blue-700" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-700" />
    );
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

  return (
    <div className="space-y-6">
      {/* Header action bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-display font-extrabold text-slate-900 tracking-tight">
            Inventaris Perangkat IP & SNMP
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Kelola perangkat Router, Switch, Access Point, dan Baterai UPS yang dipantau otomatis setiap 60 detik.
          </p>
        </div>

        {userRole === 'admin' && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSeed}
              disabled={seeding}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200/90 shadow-xs rounded-lg hover:bg-slate-50 hover:border-slate-300 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            >
              {seeding ? 'Membuat Contoh...' : 'Isi Contoh Lab'}
            </button>
            <button
              type="button"
              onClick={onOpenBulkModal}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200/90 shadow-xs rounded-lg hover:bg-slate-50 hover:border-slate-300 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Impor IP Massal</span>
            </button>
            <button
              type="button"
              onClick={onOpenAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 shadow-xs active:scale-[0.98] rounded-lg transition-all cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Perangkat IP</span>
            </button>
          </div>
        )}
      </div>

      {/* Category summary filter cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => {
          const active = categoryFilter === cat;
          const Icon = CATEGORY_ICONS[cat];
          return (
            <button
              key={cat}
              type="button"
              onClick={() => onCategoryFilterChange(active ? 'all' : cat)}
              className={`group text-left p-3.5 rounded-xl border transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer ${
                active
                  ? 'bg-blue-50/80 border-blue-500 shadow-xs text-blue-950'
                  : 'bg-white border-slate-200/90 shadow-xs hover:bg-slate-50/70 hover:border-slate-300 text-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`w-7 h-7 rounded-lg flex items-center justify-center border transition-colors ${
                    active
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-600 group-hover:text-blue-700 group-hover:border-blue-200 group-hover:bg-blue-50/60'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </span>
                {active && (
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-blue-700">
                    Aktif
                  </span>
                )}
              </div>
              <p className="text-xs font-display font-bold mt-2.5 truncate">
                {CATEGORY_LABELS[cat]}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                {active
                  ? 'Klik lagi untuk tampilkan semua'
                  : cat === 'switch'
                    ? 'Akses, Distribusi & Core'
                    : 'Saring kategori'}
              </p>
            </button>
          );
        })}
      </div>

      {/* Devices table */}
      <div className="bg-white border border-slate-200/90 shadow-xs rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari nama perangkat atau IP..."
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded-lg w-64 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-shadow"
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
            {categoryFilter === 'switch' && (
              <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg border border-slate-200/70">
                <button
                  type="button"
                  onClick={() => onSwitchTypeFilterChange('all')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    switchTypeFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Semua Switch
                </button>
                {(Object.keys(SWITCH_TYPE_LABELS) as SwitchType[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => onSwitchTypeFilterChange(st)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      switchTypeFilter === st
                        ? 'bg-white text-blue-700 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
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
                onClick={() => {
                  onCategoryFilterChange('all');
                  onSwitchTypeFilterChange('all');
                  onSearchChange('');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Filter</span>
              </button>
            )}
          </div>
          <span className="text-xs text-slate-500 tabular-nums">
            Total terdaftar: <strong className="font-semibold text-slate-800">{total}</strong> perangkat
          </span>
        </div>

        {loading && !data ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : devices.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            Belum ada perangkat yang cocok dengan filter saat ini.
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
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer transition-colors"
                    >
                      <span>Nama & Lokasi</span>
                      {renderSortIcon('name')}
                    </button>
                  </th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('ip')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer transition-colors"
                    >
                      <span>Alamat IP</span>
                      {renderSortIcon('ip')}
                    </button>
                  </th>
                  <th className="py-3 px-4">Tipe & SNMP</th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer transition-colors"
                    >
                      <span>Status</span>
                      {renderSortIcon('status')}
                    </button>
                  </th>
                  <th className="py-3 px-4">Info SNMP / UPS</th>
                  <th className="py-3 px-4 text-right">Kelola</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 text-xs">
                {devices.map((device) => (
                  <tr
                    key={device.id}
                    onClick={() => onInspectDevice(device)}
                    className="group hover:bg-blue-50/35 transition-colors duration-150 cursor-pointer"
                  >
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                        {device.name}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {device.location || '-'} ·{' '}
                        {device.probeMode === 'simulation'
                          ? 'Simulasi Lab'
                          : device.monitorProfile === 'internet'
                            ? 'Internet / WAN'
                            : device.monitorProfile === 'ip-only' ||
                                device.probeMode === 'ip-only'
                              ? 'IP Only'
                              : 'SNMP + IP'}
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
                    <td className="py-3 px-4">
                      <p className="text-slate-800 font-medium">
                        {getDeviceCategoryDisplay(device)}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {device.monitorProfile === 'ip-only' ||
                        device.probeMode === 'ip-only'
                          ? 'SNMP dinonaktifkan'
                          : `v${device.snmpVersion} · ${device.snmpCommunity} · Port ${device.snmpPort}`}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <DeviceStatusIndicator
                        status={device.lastStatus}
                        upsOutputSource={device.upsOutputSource}
                        upsBatteryCharge={device.upsBatteryCharge}
                        upsBatteryThreshold={device.upsBatteryThreshold}
                      />
                      <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                        {formatDateTime(device.lastCheckedAt)}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      {device.category === 'ups' ? (
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5 font-mono text-slate-800 tabular-nums">
                            <BatteryCharging
                              className={`w-3.5 h-3.5 ${
                                device.upsOutputSource === 'Baterai'
                                  ? 'text-amber-600'
                                  : 'text-emerald-600'
                              }`}
                            />
                            <span className="font-semibold">
                              {device.upsBatteryCharge !== null
                                ? `${device.upsBatteryCharge}%`
                                : '-'}
                            </span>
                            <span className="text-slate-400">·</span>
                            <span
                              className={`font-sans text-[11px] ${
                                device.upsOutputSource === 'Baterai'
                                  ? 'text-amber-700 font-semibold'
                                  : 'text-slate-600'
                              }`}
                            >
                              {device.upsOutputSource ?? 'Belum terbaca'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 font-mono truncate max-w-[200px]">
                            {getSnmpDisplayInfo(device).label} ·{' '}
                            {device.upsBatteryVoltage ?? '-'}
                          </p>
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-600">
                          <p className="font-mono truncate max-w-[200px]">
                            {getSnmpDisplayInfo(device).label}
                          </p>
                          <p className="text-slate-400 tabular-nums">
                            Uptime: {device.sysUptime ?? '-'}
                          </p>
                        </div>
                      )}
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
                          className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 active:scale-[0.95] transition-all cursor-pointer"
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
                          className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 active:scale-[0.95] transition-all cursor-pointer"
                          title="Inspeksi OID SNMP"
                        >
                          <Cpu className="w-3.5 h-3.5" />
                        </button>
                        {userRole === 'admin' && (
                          <>
                            <button
                              type="button"
                              onClick={() => onEditDevice(device)}
                              className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 active:scale-[0.95] transition-all cursor-pointer"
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
                                  className="px-2 py-1 text-[11px] font-semibold bg-red-600 text-white rounded-md hover:bg-red-700 cursor-pointer"
                                >
                                  {deletingId === device.id ? '...' : 'Hapus'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-200 text-slate-600 rounded-md hover:bg-slate-50 cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(device.id)}
                                className="p-1.5 rounded-md border border-slate-200 text-red-600 hover:bg-red-50 active:scale-[0.95] transition-all cursor-pointer"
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
