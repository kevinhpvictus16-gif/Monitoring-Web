import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertCircle,
  BatteryCharging,
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  MapPin,
  RefreshCw,
  TicketPlus,
  TrendingUp,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  isReachableStatus,
  isUnreachableStatus,
  normalizeDeviceCategory,
  STATUS_LABELS,
  SNMP_STATUS_LABELS,
  SWITCH_TYPE_LABELS,
  type Device,
  type DeviceCategory,
  type DeviceLog,
  type MonitorProfile,
  type ProbeMode,
  type ProbeResult,
  type SwitchType,
} from '../types/monitoring';
import { DeviceStatusIndicator, RouterSnmpBadge } from './StatusIndicator';

interface AddDeviceModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  editingDevice?: Device | null;
}

interface SavedProbeSummary {
  device: Device;
  probes: Array<{
    probeType: string;
    status: string;
    latencyMs: number | null;
    target: string;
    errorDetail: string | null;
  }>;
}

const UPS_TELEMETRY_LABELS: Record<string, string> = {
  sysName: 'nama perangkat (sysName)',
  sysUpTime: 'uptime (sysUpTime)',
  upsBatteryVoltage: 'tegangan baterai',
  upsOutputSource: 'sumber daya',
  upsBackupMinutes: 'estimasi backup',
};

function isUpsTelemetryMissing(device: Device, field: string): boolean {
  return (device.upsTelemetryMissing ?? []).includes(field);
}

function getUpsTelemetryMissingMessage(device: Device): string | null {
  const missingCodes = device.upsTelemetryMissing ?? [];
  const missing = missingCodes
    .map((field) => UPS_TELEMETRY_LABELS[field])
    .filter((label): label is string => Boolean(label));
  const messages = missing.length
    ? [`OID untuk ${missing.join(', ')} tidak tersedia atau tidak dijawab oleh perangkat.`]
    : [];
  if (missingCodes.includes('vendorProfile')) {
    messages.push(
      'Profil OID vendor belum dapat dipastikan dari sysObjectID; OID vendor tidak dicoba.',
    );
  }
  return messages.length ? messages.join(' ') : null;
}

function formatDeviceLogMessage(
  log: DeviceLog,
  latencyThresholdMs: number,
  isUps: boolean,
): string {
  const message = log.message.trim();
  if (
    message.startsWith('SNMP Router Error') ||
    message.startsWith('SNMP UPS Error') ||
    message.startsWith('Sumber daya UPS:') ||
    message.startsWith('Router restart')
  ) {
    return message;
  }

  if (isUps && log.status === 'ping_blocked') {
    return 'Terjangkau, ping diblokir';
  }
  if (isUps && log.status === 'up_unverified' && message.startsWith('SNMP UPS tidak menjawab:')) {
    return `Terjangkau, SNMP tidak menjawab: ${message.slice('SNMP UPS tidak menjawab:'.length).trim()}`;
  }

  if (log.status === 'slow' && message.startsWith('Lambat (')) {
    return message.replace(/latensi (?=\d+ ms > ambang)/i, '');
  }

  if (
    (log.status === 'slow' || log.status === 'warning' || log.status === 'degraded') &&
    log.latencyMs !== null &&
    log.latencyMs > latencyThresholdMs
  ) {
    return `Lambat (${log.latencyMs} ms > ambang ${latencyThresholdMs} ms)`;
  }

  const labels: Record<string, string> = {
    up: 'Terjangkau',
    up_verified: 'Terjangkau',
    up_unverified: 'Terjangkau',
    ping_blocked: 'Terjangkau',
    down: 'Tidak terjangkau',
    unreachable: 'Tidak terjangkau',
    location_down: 'Tidak terjangkau',
    warning: STATUS_LABELS.slow,
    degraded: STATUS_LABELS.slow,
    slow: STATUS_LABELS.slow,
    unknown: STATUS_LABELS.unknown,
  };
  const label = labels[log.status];
  if (label === 'Terjangkau' && log.latencyMs !== null) {
    return `Terjangkau (${log.latencyMs} ms)`;
  }
  return label ?? (message || log.status);
}

export function AddDeviceModal({
  open,
  onClose,
  onSaved,
  editingDevice,
}: AddDeviceModalProps) {
  const [name, setName] = useState('');
  const [ipAddress, setIpAddress] = useState('');
  const [category, setCategory] = useState<DeviceCategory>('router');
  const [switchType, setSwitchType] = useState<SwitchType>('access');
  const [location, setLocation] = useState('');
  const [snmpCommunity, setSnmpCommunity] = useState('');
  const [showSnmpCommunity, setShowSnmpCommunity] = useState(false);
  const [snmpVersion, setSnmpVersion] = useState<'2c' | '1'>('2c');
  const [snmpPort, setSnmpPort] = useState(161);
  const [monitorProfile, setMonitorProfile] = useState<MonitorProfile>('snmp');
  const [internetUrl, setInternetUrl] = useState('https://www.google.com/generate_204');
  const [dnsTarget, setDnsTarget] = useState('google.com');
  const [probeMode, setProbeMode] = useState<ProbeMode>('live');
  const [latencyThresholdMs, setLatencyThresholdMs] = useState(100);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedProbeSummary, setSavedProbeSummary] = useState<SavedProbeSummary | null>(null);

  useEffect(() => {
    if (editingDevice) {
      const normCat = normalizeDeviceCategory(editingDevice.category);
      setName(editingDevice.name);
      setIpAddress(editingDevice.ipAddress);
      setCategory(normCat);
      if (editingDevice.switchType === 'distri') setSwitchType('distri');
      else if (editingDevice.switchType === 'core') setSwitchType('core');
      else setSwitchType('access');
      setLocation(editingDevice.location);
      setSnmpCommunity('');
      setShowSnmpCommunity(false);
      setSnmpVersion(editingDevice.snmpVersion === '1' ? '1' : '2c');
      setSnmpPort(editingDevice.snmpPort || 161);
      setMonitorProfile(
        normCat === 'router'
          ? editingDevice.monitorProfile === 'internet'
            ? 'internet'
            : 'snmp'
          : normCat === 'ups'
            ? 'snmp'
            : 'ip-only',
      );
      setInternetUrl(editingDevice.internetUrl || 'https://www.google.com/generate_204');
      setDnsTarget(editingDevice.dnsTarget || 'google.com');
      setProbeMode(editingDevice.probeMode === 'simulation' ? 'simulation' : 'live');
      setLatencyThresholdMs(editingDevice.latencyThresholdMs ?? 100);
    } else {
      setName('');
      setIpAddress('');
      setCategory('router');
      setSwitchType('access');
      setLocation('');
      setSnmpCommunity('');
      setShowSnmpCommunity(false);
      setSnmpVersion('2c');
      setSnmpPort(161);
      setMonitorProfile('snmp');
      setInternetUrl('https://www.google.com/generate_204');
      setDnsTarget('google.com');
      setProbeMode('live');
      setLatencyThresholdMs(100);
    }
    setError(null);
    setSavedProbeSummary(null);
  }, [editingDevice, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleCategoryChange = (nextCategory: DeviceCategory) => {
    setCategory(nextCategory);
    if (nextCategory === 'router') {
      setMonitorProfile((prev) => (prev === 'internet' ? 'internet' : 'snmp'));
    } else if (nextCategory === 'ups') {
      setMonitorProfile('snmp');
    } else {
      setMonitorProfile('ip-only');
    }
    setSnmpCommunity('');
    setShowSnmpCommunity(false);
  };

  const isRouter = category === 'router';
  const isUps = category === 'ups';
  const showSnmpConfig = (isRouter && monitorProfile === 'snmp') || isUps;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedProbeSummary(null);

    const ipv4Regex = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
    const match = ipv4Regex.exec(ipAddress.trim());
    if (!match || match.slice(1, 5).some((o) => Number(o) < 0 || Number(o) > 255)) {
      setError('Format Alamat IP harus IPv4 yang valid (contoh: 10.10.1.1).');
      return;
    }
    if (
      isUps &&
      probeMode === 'live' &&
      !snmpCommunity.trim() &&
      !(editingDevice?.category === 'ups' && editingDevice.hasSnmpCommunity)
    ) {
      setError('Community SNMP wajib diisi untuk perangkat UPS mode Live.');
      return;
    }

    setSubmitting(true);
    try {
      const url = editingDevice
        ? `/api/devices/${editingDevice.id}`
        : '/api/devices';
      const method = editingDevice ? 'PATCH' : 'POST';
      const effectiveProfile: MonitorProfile = isRouter
        ? monitorProfile === 'internet'
          ? 'internet'
          : 'snmp'
        : isUps
          ? 'snmp'
          : 'ip-only';

      const res = await authFetch(url, {
        method,
        body: JSON.stringify({
          name,
          ipAddress: ipAddress.trim(),
          category,
          switchType: category === 'switch' ? switchType : null,
          location,
          snmpCommunity: showSnmpConfig ? snmpCommunity : '',
          snmpVersion: showSnmpConfig ? snmpVersion : '2c',
          snmpPort: showSnmpConfig ? Number(snmpPort) || 161 : 161,
          monitorProfile: effectiveProfile,
          internetUrl,
          dnsTarget,
          probeMode,
          latencyThresholdMs: Number(latencyThresholdMs) || 100,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Gagal menyimpan perangkat.');
        return;
      }
      onSaved();
      setSavedProbeSummary({
        device: data.device,
        probes: Array.isArray(data.probes) ? data.probes : [],
      });
    } catch {
      setError('Gagal terhubung ke server. Periksa koneksi lalu coba lagi.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[90vh] rounded-2xl liquid-glass-drawer overflow-hidden flex flex-col"
          >
            <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between gap-4 shrink-0">
              <div>
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                  {editingDevice ? 'Edit Perangkat' : 'Tambah Perangkat'}
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-900/[0.06] dark:hover:text-[#F0F4F8] dark:hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0"
                aria-label="Tutup modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {savedProbeSummary ? (
              <div className="flex flex-col flex-1 min-h-0">
                <div className="p-6 space-y-5 overflow-y-auto smooth-scroll flex-1">
                  <div className="p-4 rounded-md bg-[#16A34A]/[0.07] border border-[#16A34A]/25 dark:bg-[#0D9488]/[0.08] dark:border-[#0D9488]/25 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-[#F0F4F8] tabular-nums">
                          {savedProbeSummary.device.name} ({savedProbeSummary.device.ipAddress}
                          {savedProbeSummary.device.category === 'ups'
                            ? `:${savedProbeSummary.device.snmpPort}`
                            : ''}
                          )
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                          Hasil pemeriksaan awal (probe pertama) selesai dijalankan:
                        </p>
                      </div>
                      <DeviceStatusIndicator
                        status={savedProbeSummary.device.lastStatus}
                        upsSnmpStatus={
                          savedProbeSummary.device.category === 'ups'
                            ? savedProbeSummary.device.snmpStatus
                            : undefined
                        }
                        latencyMs={savedProbeSummary.device.lastLatencyMs}
                        latencyThresholdMs={savedProbeSummary.device.latencyThresholdMs}
                      />
                    </div>
                    {savedProbeSummary.device.lastError && (
                      <p className="text-xs text-[#D97706] dark:text-[#D9822B] bg-[#D97706]/[0.08] dark:bg-[#C26D1F]/[0.1] border border-[#D97706]/25 dark:border-[#C26D1F]/25 rounded-md px-3 py-2">
                        Penyebab / Catatan: {savedProbeSummary.device.lastError}
                      </p>
                    )}
                    {savedProbeSummary.device.category === 'router' &&
                      savedProbeSummary.device.monitorProfile === 'snmp' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                          <span className="text-slate-600 dark:text-slate-400 inline-flex items-center gap-1.5">
                            <span>Status SNMP Router:</span>
                            <RouterSnmpBadge status={savedProbeSummary.device.snmpStatus} />
                          </span>
                          <span className="font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                            Uptime: {savedProbeSummary.device.sysUptime ?? '-'}
                          </span>
                        </div>
                      )}
                  </div>

                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Rincian Hasil Tiap Probe
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {savedProbeSummary.probes.map((p) => (
                        <div
                          key={p.probeType}
                          className="p-3 rounded-lg border border-slate-900/[0.09] dark:border-white/[0.1] bg-white/40 dark:bg-[#0D1117]/28"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold uppercase text-slate-700 dark:text-slate-200">
                              {p.probeType}
                            </span>
                            <span
                              className={`text-xs font-semibold ${
                                p.status === 'ok'
                                  ? 'text-[#16A34A] dark:text-[#2DD4BF]'
                                  : p.status === 'skipped'
                                    ? 'text-slate-500 dark:text-slate-400'
                                    : 'text-[#DC2626] dark:text-[#E15370]'
                              }`}
                            >
                              {p.status === 'ok'
                                ? 'Berhasil'
                                : p.status === 'skipped'
                                  ? 'Dilewati'
                                  : 'Gagal'}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1 break-all tabular-nums">
                            {p.target}
                          </p>
                          <p className="text-[11px] text-slate-700 dark:text-slate-300 mt-1 tabular-nums">
                            {p.errorDetail
                              ? p.errorDetail
                              : p.latencyMs !== null
                                ? `Latensi ${p.latencyMs} ms`
                                : '-'}
                          </p>
                          {savedProbeSummary.device.category === 'ups' &&
                            p.probeType === 'icmp' && (
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                                ICMP berlaku per IP
                              </p>
                            )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="px-6 py-3.5 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-end gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-lg transition-colors cursor-pointer"
                  >
                    Selesai &amp; Tutup
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="flex flex-col flex-1 min-h-0"
              >
                <div className="p-6 space-y-5 overflow-y-auto smooth-scroll flex-1">

                  {error && (
                    <div className="p-3 rounded-md bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/[0.1] border border-[#DC2626]/25 dark:border-[#BE123C]/25 text-xs text-[#DC2626] dark:text-[#E15370]">
                      {error}
                    </div>
                  )}

                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Nama Perangkat
                        </label>
                        <input
                          type="text"
                          required
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="Contoh: Router Core Lt. 1"
                          className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Alamat IP (IPv4)
                        </label>
                        <input
                          type="text"
                          required
                          value={ipAddress}
                          onChange={(e) => setIpAddress(e.target.value)}
                          placeholder="10.10.1.1"
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Kategori Perangkat
                      </label>
                      <div
                        className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                        role="group"
                        aria-label="Kategori perangkat"
                      >
                        {(Object.entries(CATEGORY_LABELS) as [DeviceCategory, string][]).map(
                          ([key, label]) => {
                            const active = category === key;
                            return (
                              <button
                                key={key}
                                type="button"
                                aria-pressed={active}
                                onClick={() => handleCategoryChange(key)}
                                className={`py-2 px-2.5 text-xs rounded-lg border transition-colors cursor-pointer ${
                                  active
                                    ? 'border-[#0A589C]/45 dark:border-[#3B82F6]/50 bg-[#0A589C]/[0.1] dark:bg-[#2563EB]/20 text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                                    : 'border-slate-900/[0.09] dark:border-white/[0.12] bg-white/45 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-white/75 dark:hover:bg-white/[0.08]'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          },
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      {category === 'switch' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Jenis Switch
                          </label>
                          <select
                            value={switchType}
                            onChange={(e) => setSwitchType(e.target.value as SwitchType)}
                            className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors cursor-pointer"
                          >
                            {Object.entries(SWITCH_TYPE_LABELS).map(([key, label]) => (
                              <option key={key} value={key}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className={category === 'switch' ? '' : 'sm:col-span-2'}>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Lokasi
                        </label>
                        <input
                          type="text"
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                          placeholder={
                            category === 'switch'
                              ? 'Contoh: Rak Distribusi Lt. 2'
                              : 'Contoh: Ruang Server NOC'
                          }
                          className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Profil Monitoring
                        </label>
                        {isRouter ? (
                          <select
                            value={monitorProfile}
                            onChange={(e) =>
                              setMonitorProfile(e.target.value as MonitorProfile)
                            }
                            className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors cursor-pointer"
                          >
                            <option value="snmp">SNMP + IP (Uptime Router)</option>
                            <option value="internet">Internet / WAN</option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            readOnly
                            disabled
                            value={
                              isUps
                                ? 'SNMP + ICMP (tanpa TCP)'
                                : 'IP Only (ICMP + TCP 80/443)'
                            }
                            className="w-full px-3 py-2 text-sm border border-slate-900/[0.08] dark:border-white/[0.09] rounded-lg bg-slate-900/[0.04] dark:bg-white/[0.03] text-slate-500 dark:text-slate-400 cursor-not-allowed"
                          />
                        )}
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Ambang Latensi Lambat (ms)
                        </label>
                        <input
                          type="number"
                          min={10}
                          max={5000}
                          value={latencyThresholdMs}
                          onChange={(e) => setLatencyThresholdMs(Number(e.target.value))}
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Mode Eksekusi
                      </label>
                      <div
                        className="grid grid-cols-2 gap-2"
                        role="group"
                        aria-label="Mode eksekusi"
                      >
                        {(
                          [
                            { value: 'live', label: 'Live Monitoring' },
                            { value: 'simulation', label: 'Simulasi Lab' },
                          ] as const
                        ).map((opt) => {
                          const active = probeMode === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setProbeMode(opt.value)}
                              className={`py-2 px-3 text-xs rounded-lg border transition-colors cursor-pointer ${
                                active
                                  ? 'border-[#0A589C]/45 dark:border-[#3B82F6]/50 bg-[#0A589C]/[0.1] dark:bg-[#2563EB]/20 text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                                  : 'border-slate-900/[0.09] dark:border-white/[0.12] bg-white/45 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-white/75 dark:hover:bg-white/[0.08]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {showSnmpConfig && (
                    <div className="pt-4 border-t border-slate-900/[0.08] dark:border-white/[0.09] space-y-3.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
                        {isUps ? 'Konfigurasi SNMP UPS' : 'Konfigurasi SNMP Router'}
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Community SNMP
                          </label>
                          <div className="relative">
                            <input
                              type={showSnmpCommunity ? 'text' : 'password'}
                              value={snmpCommunity}
                              onChange={(e) => setSnmpCommunity(e.target.value)}
                              placeholder={
                                probeMode === 'simulation'
                                  ? 'Opsional untuk Simulasi Lab'
                                  : editingDevice?.category === 'ups' &&
                                      !editingDevice.hasSnmpCommunity
                                    ? 'Wajib diisi'
                                    : editingDevice
                                      ? 'Kosongkan jika tetap'
                                      : 'Masukkan community'
                              }
                              required={
                                isUps &&
                                probeMode === 'live' &&
                                !(
                                  editingDevice?.category === 'ups' &&
                                  editingDevice.hasSnmpCommunity
                                )
                              }
                              autoComplete="new-password"
                              className="w-full px-3 py-2 pr-10 text-sm font-mono border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                            />
                            <button
                              type="button"
                              onClick={() => setShowSnmpCommunity((visible) => !visible)}
                              className="absolute inset-y-0 right-0 px-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                              aria-label={
                                showSnmpCommunity
                                  ? 'Sembunyikan community yang diketik'
                                  : 'Lihat community yang diketik'
                              }
                              title={
                                showSnmpCommunity
                                  ? 'Sembunyikan teks yang diketik'
                                  : 'Lihat teks yang diketik'
                              }
                            >
                              {showSnmpCommunity ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Versi SNMP
                          </label>
                          <select
                            value={snmpVersion}
                            onChange={(e) => setSnmpVersion(e.target.value as '2c' | '1')}
                            className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors cursor-pointer"
                          >
                            <option value="2c">v2c</option>
                            <option value="1">v1</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Port SNMP
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={65535}
                            value={snmpPort}
                            onChange={(e) => setSnmpPort(Number(e.target.value))}
                            placeholder="161"
                            className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {isRouter && monitorProfile === 'internet' && (
                    <div className="pt-4 border-t border-slate-900/[0.08] dark:border-white/[0.09] grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          URL Internet Egress
                        </label>
                        <input
                          type="url"
                          value={internetUrl}
                          onChange={(e) => setInternetUrl(e.target.value)}
                          placeholder="https://www.google.com/generate_204"
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Target DNS
                        </label>
                        <input
                          type="text"
                          value={dnsTarget}
                          onChange={(e) => setDnsTarget(e.target.value)}
                          placeholder="google.com"
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="px-6 py-3.5 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {submitting
                      ? 'Menyimpan & Menguji IP...'
                      : editingDevice
                        ? 'Simpan & Cek Ulang IP'
                        : 'Simpan & Cek IP'}
                  </button>
                </div>
              </form>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface DeviceDetailDrawerProps {
  device: Device | null;
  onClose: () => void;
  onProbe: (device: Device) => Promise<void>;
  onCreateTicket: (device: Device) => void;
  onViewTraffic?: (device: Device) => void;
  onViewUpsTelemetry?: (device: Device) => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function DeviceDetailDrawer({
  device,
  onClose,
  onProbe,
  onCreateTicket,
  onViewTraffic,
  onViewUpsTelemetry,
  onNotify,
}: DeviceDetailDrawerProps) {
  const [logs, setLogs] = useState<DeviceLog[]>([]);
  const [probeResults, setProbeResults] = useState<ProbeResult[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [probing, setProbing] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);

  useEffect(() => {
    setCopiedIp(false);
  }, [device?.id]);

  useEffect(() => {
    if (!device) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [device, onClose]);

  useEffect(() => {
    if (!device) {
      setLogs([]);
      return;
    }
    let active = true;
    setLogs([]);
    setLoadingLogs(true);
    authFetch(`/api/devices/${device.id}/logs`)
      .then((res) => res.json())
      .then((data) => {
        if (active && Array.isArray(data.logs)) {
          setLogs(data.logs);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingLogs(false);
      });
    return () => {
      active = false;
    };
  }, [device?.id, device?.lastCheckedAt]);

  useEffect(() => {
    if (!device) {
      setProbeResults([]);
      return;
    }
    let active = true;
    setProbeResults([]);
    authFetch(`/api/devices/${device.id}/probes`)
      .then((res) => res.json())
      .then((data) => {
        if (active && Array.isArray(data.probes)) {
          setProbeResults(data.probes);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [device?.id, device?.lastCheckedAt]);

  const handleProbe = async () => {
    if (!device) return;
    setProbing(true);
    try {
      await onProbe(device);
    } finally {
      setProbing(false);
    }
  };

  const handleCopyIp = async () => {
    if (!device) return;
    try {
      await navigator.clipboard.writeText(displayedAddress);
      setCopiedIp(true);
      onNotify?.(`Alamat ${displayedAddress} disalin.`, 'info');
      setTimeout(() => setCopiedIp(false), 1600);
    } catch {
      onNotify?.('Gagal menyalin IP ke clipboard.', 'error');
    }
  };

  const isRouter = device ? normalizeDeviceCategory(device.category) === 'router' : false;
  const isUps = device ? normalizeDeviceCategory(device.category) === 'ups' : false;
  const displayedAddress = device
    ? isUps
      ? `${device.ipAddress}:${device.snmpPort}`
      : device.ipAddress
    : '';

  const statusAccentBar = !device
    ? 'bg-slate-400'
    : isUnreachableStatus(device.lastStatus)
      ? 'bg-red-500'
      : device.lastStatus === 'slow'
        ? 'bg-amber-500'
        : isReachableStatus(device.lastStatus)
          ? 'bg-emerald-500'
          : 'bg-slate-400';

  const snmpProbeHasError = probeResults.some(
    (p) => p.probeType === 'snmp' && Boolean(p.errorDetail),
  );
  const showInlineSnmpError =
    Boolean(device) &&
    device!.snmpStatus !== 'ok' &&
    device!.snmpStatus !== 'disabled' &&
    !snmpProbeHasError;

  const upsMissingMessage = device && isUps ? getUpsTelemetryMissingMessage(device) : null;

  return (
    <AnimatePresence>
      {device && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-black/25 flex justify-end p-2.5"
        >
          <motion.div
            initial={{ x: '100%', opacity: 0.6 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '100%', opacity: 0.6 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[540px] h-full rounded-2xl liquid-glass-drawer flex flex-col overflow-hidden"
          >
            {/* Semantic 2px solid top hairline */}
            <div className={`h-[2px] w-full shrink-0 ${statusAccentBar}`} aria-hidden="true" />

            {/* Liquid Glass Drawer Header */}
            <div className="px-6 pt-5 pb-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] shrink-0 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="px-2 py-0.5 rounded bg-slate-900/[0.06] dark:bg-white/[0.08] text-slate-700 dark:text-slate-200 font-medium">
                      {getDeviceCategoryDisplay(device)}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyIp}
                      title="Salin alamat IP"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] font-mono text-slate-700 dark:text-slate-200 hover:border-[#0A589C] dark:hover:border-[#3B82F6] transition-colors cursor-pointer"
                    >
                      <span>{displayedAddress}</span>
                      {copiedIp ? (
                        <Check className="w-3 h-3 text-[#16A34A] dark:text-[#2DD4BF]" />
                      ) : (
                        <Copy className="w-3 h-3 text-slate-400" />
                      )}
                    </button>
                    {device.location && (
                      <span className="inline-flex items-center gap-1 truncate text-slate-500 dark:text-slate-400">
                        <MapPin className="w-3 h-3 shrink-0 text-slate-400" />
                        <span className="truncate">{device.location}</span>
                      </span>
                    )}
                  </div>
                  <h3 className="text-lg font-display font-semibold text-slate-900 dark:text-[#F0F4F8] tracking-tight truncate">
                    {device.name}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-[#F0F4F8] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0"
                  aria-label="Tutup panel"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Status + Action Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <DeviceStatusIndicator
                    status={device.lastStatus}
                    upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                    latencyMs={device.lastLatencyMs}
                    latencyThresholdMs={device.latencyThresholdMs}
                  />
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {formatDateTime(device.lastCheckedAt)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleProbe}
                    disabled={probing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-md hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA] ${probing ? 'animate-spin' : ''}`}
                    />
                    <span>{probing ? 'Memeriksa...' : 'Cek'}</span>
                  </button>
                  {isRouter && onViewTraffic && (
                    <button
                      type="button"
                      onClick={() => onViewTraffic(device)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-md hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                    >
                      <TrendingUp className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
                      <span>Traffic</span>
                    </button>
                  )}
                  {isUps && onViewUpsTelemetry && (
                    <button
                      type="button"
                      onClick={() => onViewUpsTelemetry(device)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-md hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                    >
                      <BatteryCharging className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
                      <span>Voltase</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onCreateTicket(device)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
                  >
                    <TicketPlus className="w-3.5 h-3.5" />
                    <span>Tiket</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto smooth-scroll p-6 space-y-6">
              {/* Flat Left-Accent Diagnostic Callout */}
              {device.lastError && (
                <div
                  className={`flex items-start gap-2.5 px-3.5 py-2.5 rounded-md border-l-2 text-xs leading-relaxed ${
                    isUnreachableStatus(device.lastStatus)
                      ? 'border-l-[#DC2626] dark:border-l-[#BE123C] bg-[#DC2626]/10 dark:bg-[#BE123C]/10 text-[#DC2626] dark:text-[#E15370] border border-[#DC2626]/20 dark:border-[#BE123C]/20'
                      : 'border-l-[#D97706] dark:border-l-[#C26D1F] bg-[#D97706]/10 dark:bg-[#C26D1F]/10 text-[#D97706] dark:text-[#D9822B] border border-[#D97706]/20 dark:border-[#C26D1F]/20'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{device.lastError}</span>
                </div>
              )}

              {/* Flat Hairline Key Telemetry Matrix */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
                    {isUps ? 'Telemetri UPS' : isRouter ? 'Ringkasan Router' : 'Ringkasan Pemantauan'}
                  </h4>
                  {(isRouter || isUps) && (
                    <div className="flex items-center gap-2">
                      {isRouter && device.monitorProfile !== 'snmp' ? (
                        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          Profil Internet/WAN
                        </span>
                      ) : (
                        <RouterSnmpBadge status={device.snmpStatus} />
                      )}
                    </div>
                  )}
                </div>

                {isUps ? (
                  <>
                    <div className="grid grid-cols-2 gap-px bg-slate-900/[0.08] dark:bg-white/[0.09] border border-slate-900/[0.08] dark:border-white/[0.09] rounded-lg overflow-hidden">
                      <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Tegangan Baterai
                        </p>
                        <p className="mt-1 text-base font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8] tabular-nums">
                          {isUpsTelemetryMissing(device, 'upsBatteryVoltage')
                            ? '—'
                            : device.upsBatteryVoltage ?? '—'}
                        </p>
                      </div>
                      <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Sumber Daya
                        </p>
                        <p className="mt-1 text-base font-display font-bold text-slate-900 dark:text-[#F0F4F8] truncate">
                          {isUpsTelemetryMissing(device, 'upsOutputSource')
                            ? '—'
                            : device.upsOutputSource ?? '—'}
                        </p>
                      </div>
                      <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Estimasi Backup
                        </p>
                        <p className="mt-1 text-base font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8] tabular-nums">
                          {isUpsTelemetryMissing(device, 'upsBackupMinutes') ||
                          device.upsBackupMinutes === null
                            ? '—'
                            : `${device.upsBackupMinutes} mnt`}
                        </p>
                      </div>
                      <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Uptime</p>
                        <p className="mt-1 text-sm font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8] tabular-nums truncate">
                          {isUpsTelemetryMissing(device, 'sysUpTime')
                            ? '—'
                            : device.sysUptime ?? '—'}
                        </p>
                      </div>
                    </div>

                    <div className="pt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      <span className="tabular-nums">
                        Latensi:{' '}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '—'}
                        </strong>{' '}
                        <span className="opacity-70">(batas {device.latencyThresholdMs} ms)</span>
                      </span>
                      <span>
                        SNMP v{device.snmpVersion} · Port {device.snmpPort}
                        {!isUpsTelemetryMissing(device, 'sysName') && device.sysName
                          ? ` · ${device.sysName}`
                          : ''}
                      </span>
                    </div>

                    {upsMissingMessage && (
                      <p className="text-[11px] text-[#D97706] dark:text-[#D9822B]">
                        {upsMissingMessage}
                      </p>
                    )}
                  </>
                ) : isRouter ? (
                  <>
                    <div className="grid grid-cols-2 gap-px bg-slate-900/[0.08] dark:bg-white/[0.09] border border-slate-900/[0.08] dark:border-white/[0.09] rounded-lg overflow-hidden">
                      <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Uptime</p>
                        <p className="mt-1 text-sm font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8] tabular-nums truncate">
                          {device.sysUptime ?? '—'}
                        </p>
                      </div>
                      <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Latensi</p>
                        <p className="mt-1 text-base font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8] tabular-nums">
                          {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '—'}
                          <span className="ml-1.5 text-[11px] font-normal text-slate-400">
                            / {device.latencyThresholdMs} ms
                          </span>
                        </p>
                      </div>
                    </div>
                    <div className="pt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      <span className="truncate">
                        sysName:{' '}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {device.snmpStatus === 'ok' ? device.sysName || 'Tidak diatur' : '—'}
                        </strong>
                      </span>
                      <span>
                        {device.monitorProfile === 'snmp'
                          ? `SNMP v${device.snmpVersion} · Port ${device.snmpPort}`
                          : 'SNMP Nonaktif'}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-px bg-slate-900/[0.08] dark:bg-white/[0.09] border border-slate-900/[0.08] dark:border-white/[0.09] rounded-lg overflow-hidden">
                    <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Latensi</p>
                      <p className="mt-1 text-base font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8] tabular-nums">
                        {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '—'}
                        <span className="ml-1.5 text-[11px] font-normal text-slate-400">
                          / {device.latencyThresholdMs} ms
                        </span>
                      </p>
                    </div>
                    <div className="p-3.5 bg-white/40 dark:bg-[#0D1117]/28">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Metode Probe
                      </p>
                      <p className="mt-1 text-sm font-display font-bold font-mono text-slate-900 dark:text-[#F0F4F8]">
                        ICMP · TCP 80/443
                      </p>
                    </div>
                  </div>
                )}

                {showInlineSnmpError && (
                  <p className="text-[11px] text-[#D97706] dark:text-[#D9822B]">
                    {device.snmpError ?? SNMP_STATUS_LABELS[device.snmpStatus] ?? 'SNMP gagal'}
                  </p>
                )}
              </section>

              {/* Flat Probe Results */}
              {probeResults.length > 0 && (
                <section className="pt-5 border-t border-slate-900/[0.08] dark:border-white/[0.09] space-y-3">
                  <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
                    <span>Hasil Probe</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {probeResults.map((probe) => {
                      const isOk = probe.status === 'ok';
                      const isSkipped = probe.status === 'skipped';
                      return (
                        <div
                          key={probe.id}
                          className="p-3.5 rounded-lg border border-slate-900/[0.09] dark:border-white/[0.1] bg-white/40 dark:bg-[#0D1117]/28 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold uppercase text-slate-900 dark:text-[#F0F4F8]">
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  isOk
                                    ? 'bg-[#16A34A] dark:bg-[#0D9488]'
                                    : isSkipped
                                      ? 'bg-slate-400'
                                      : 'bg-[#DC2626] dark:bg-[#BE123C]'
                                }`}
                                aria-hidden="true"
                              />
                              {probe.probeType}
                            </span>
                            <span
                              className={`text-[11px] font-mono font-semibold tabular-nums ${
                                isOk
                                  ? 'text-[#16A34A] dark:text-[#2DD4BF]'
                                  : isSkipped
                                    ? 'text-slate-500 dark:text-slate-400'
                                    : 'text-[#DC2626] dark:text-[#E15370]'
                              }`}
                            >
                              {isOk
                                ? probe.latencyMs !== null
                                  ? `${probe.latencyMs} ms`
                                  : 'OK'
                                : isSkipped
                                  ? 'Dilewati'
                                  : 'Gagal'}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            {probe.target}
                          </p>
                          {probe.errorDetail && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed pt-0.5">
                              {probe.errorDetail}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Vertical Timeline: Riwayat Status */}
              <section className="pt-5 border-t border-slate-200 dark:border-white/[0.08] space-y-3">
                <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  <span>Riwayat Status</span>
                </h4>
                {loadingLogs ? (
                  <div className="space-y-2.5">
                    {Array.from({ length: 3 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="h-10 rounded-md bg-slate-100 dark:bg-[#0D1117] animate-pulse"
                      />
                    ))}
                  </div>
                ) : logs.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                    Belum ada riwayat pemeriksaan.
                  </p>
                ) : (
                  <ol className="relative border-l border-slate-200 dark:border-white/[0.1] ml-2 space-y-3.5">
                    {logs.map((log) => {
                      const dotColor = isUnreachableStatus(log.status)
                        ? 'bg-[#DC2626] dark:bg-[#BE123C]'
                        : log.status === 'slow'
                          ? 'bg-[#D97706] dark:bg-[#C26D1F]'
                          : isReachableStatus(log.status)
                            ? 'bg-[#16A34A] dark:bg-[#0D9488]'
                            : 'bg-slate-400';
                      return (
                        <li key={log.id} className="pl-4 relative">
                          <span
                            className={`absolute -left-[4.5px] top-1.5 w-2 h-2 rounded-full ring-2 ring-white dark:ring-[#131922] ${dotColor}`}
                            aria-hidden="true"
                          />
                          <p className="text-xs text-slate-800 dark:text-slate-200 leading-snug break-words">
                            {formatDeviceLogMessage(
                              log,
                              device.latencyThresholdMs,
                              isUps,
                            )}
                          </p>
                          <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums mt-0.5">
                            {formatDateTime(log.checkedAt)}
                          </p>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
