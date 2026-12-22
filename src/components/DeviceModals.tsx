import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  BatteryCharging,
  Check,
  Copy,
  Eye,
  EyeOff,
  RefreshCw,
  Server,
  ShieldCheck,
  TrendingUp,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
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
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[90vh] bg-white border border-slate-200/90 rounded-2xl shadow-xl overflow-hidden flex flex-col"
          >
            <div className="px-6 py-4 border-b border-slate-200/80 flex items-center justify-between gap-4 shrink-0">
              <div>
                <h3 className="text-base font-display font-bold text-slate-900 tracking-tight">
                  {editingDevice ? 'Edit Perangkat' : 'Tambah Perangkat'}
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                aria-label="Tutup modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {savedProbeSummary ? (
              <div className="flex flex-col flex-1 min-h-0">
                <div className="p-6 space-y-5 overflow-y-auto smooth-scroll flex-1">
                  <div className="p-4 rounded-xl bg-[#EDF7F1] border border-[#A7DFC0] dark:bg-[#112B20] dark:border-[#276E4A] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-slate-900">
                          {savedProbeSummary.device.name} ({savedProbeSummary.device.ipAddress}
                          {savedProbeSummary.device.category === 'ups'
                            ? `:${savedProbeSummary.device.snmpPort}`
                            : ''}
                          )
                        </p>
                        <p className="text-[11px] text-slate-600 mt-0.5">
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
                      />
                    </div>
                    {savedProbeSummary.device.lastError && (
                      <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        Penyebab / Catatan: {savedProbeSummary.device.lastError}
                      </p>
                    )}
                    {savedProbeSummary.device.category === 'router' &&
                      savedProbeSummary.device.monitorProfile === 'snmp' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                          <span className="text-slate-600">
                            Status SNMP Router:{' '}
                            <RouterSnmpBadge status={savedProbeSummary.device.snmpStatus} />
                          </span>
                          <span className="font-mono text-slate-700">
                            Uptime: {savedProbeSummary.device.sysUptime ?? '-'}
                          </span>
                        </div>
                      )}
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-slate-800">
                      Rincian Hasil Tiap Probe
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {savedProbeSummary.probes.map((p) => (
                        <div
                          key={p.probeType}
                          className="p-3 rounded-lg border border-slate-200 bg-slate-50/60"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold uppercase text-slate-700">
                              {p.probeType}
                            </span>
                            <span
                              className={`text-xs font-semibold ${
                                p.status === 'ok'
                                  ? 'text-emerald-700'
                                  : p.status === 'skipped'
                                    ? 'text-slate-500'
                                    : 'text-red-700'
                              }`}
                            >
                              {p.status === 'ok'
                                ? 'Berhasil'
                                : p.status === 'skipped'
                                  ? 'Dilewati'
                                  : 'Gagal'}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-slate-500 mt-1 break-all">
                            {p.target}
                          </p>
                          <p className="text-[11px] text-slate-700 mt-1">
                            {p.errorDetail
                              ? p.errorDetail
                              : p.latencyMs !== null
                                ? `Latensi ${p.latencyMs} ms`
                                : '-'}
                          </p>
                          {savedProbeSummary.device.category === 'ups' &&
                            p.probeType === 'icmp' && (
                              <p className="text-[11px] text-slate-600 mt-1">
                                ICMP berlaku per IP
                              </p>
                            )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="px-6 py-4 border-t border-slate-200/80 bg-slate-50/60 flex items-center justify-end gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] rounded-lg transition-all cursor-pointer"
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
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                      {error}
                    </div>
                  )}

                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Nama Perangkat
                        </label>
                        <input
                          type="text"
                          required
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="Contoh: Router Core Lt. 1"
                          className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Alamat IP (IPv4)
                        </label>
                        <input
                          type="text"
                          required
                          value={ipAddress}
                          onChange={(e) => setIpAddress(e.target.value)}
                          placeholder="10.10.1.1"
                          className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Kategori Perangkat
                        </label>
                        <select
                          value={category}
                          onChange={(e) => handleCategoryChange(e.target.value as DeviceCategory)}
                          className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                        >
                          {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                            <option key={key} value={key}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {category === 'switch' ? (
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Jenis Switch
                          </label>
                          <select
                            value={switchType}
                            onChange={(e) => setSwitchType(e.target.value as SwitchType)}
                            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                          >
                            {Object.entries(SWITCH_TYPE_LABELS).map(([key, label]) => (
                              <option key={key} value={key}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Lokasi
                          </label>
                          <input
                            type="text"
                            value={location}
                            onChange={(e) => setLocation(e.target.value)}
                            placeholder="Contoh: Ruang Server NOC"
                            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                          />
                        </div>
                      )}
                    </div>

                    {category === 'switch' && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Lokasi
                        </label>
                        <input
                          type="text"
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                          placeholder="Contoh: Rak Distribusi Lt. 2"
                          className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Profil Monitoring
                        </label>
                        {isRouter ? (
                          <select
                            value={monitorProfile}
                            onChange={(e) =>
                              setMonitorProfile(e.target.value as MonitorProfile)
                            }
                            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                          >
                            <option value="snmp">SNMP + IP (Pantau Uptime Router)</option>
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
                            className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg bg-slate-100 text-slate-600 cursor-not-allowed"
                          />
                        )}
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Ambang Latensi Lambat (ms)
                        </label>
                        <input
                          type="number"
                          min={10}
                          max={5000}
                          value={latencyThresholdMs}
                          onChange={(e) => setLatencyThresholdMs(Number(e.target.value))}
                          className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Mode Eksekusi
                      </label>
                      <select
                        value={probeMode}
                        onChange={(e) => setProbeMode(e.target.value as ProbeMode)}
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                      >
                        <option value="live">Live Monitoring Kantor</option>
                        <option value="simulation">Simulasi Lab (Demo)</option>
                      </select>
                    </div>
                  </div>

                  {showSnmpConfig && (
                    <div className="pt-4 border-t border-slate-200/80 space-y-4">
                      <p className="text-xs font-semibold text-slate-700">
                        {isUps ? 'Konfigurasi SNMP UPS' : 'Konfigurasi SNMP Router'}
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="sm:col-span-1">
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Community SNMP
                          </label>
                          <div className="relative">
                            <input
                              type={showSnmpCommunity ? 'text' : 'password'}
                              value={snmpCommunity}
                              onChange={(e) => setSnmpCommunity(e.target.value)}
                              placeholder={
                                probeMode === 'simulation'
                                  ? 'Opsional untuk mode Simulasi Lab'
                                  : editingDevice?.category === 'ups' &&
                                      !editingDevice.hasSnmpCommunity
                                    ? 'Community SNMP wajib diisi'
                                    : editingDevice
                                      ? 'Kosongkan untuk mempertahankan'
                                      : 'Masukkan community SNMP'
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
                              className="w-full px-3.5 py-2 pr-10 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                            />
                            <button
                              type="button"
                              onClick={() => setShowSnmpCommunity((visible) => !visible)}
                              className="absolute inset-y-0 right-0 px-3 text-slate-500 hover:text-slate-700 cursor-pointer"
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
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Versi SNMP
                          </label>
                          <select
                            value={snmpVersion}
                            onChange={(e) => setSnmpVersion(e.target.value as '2c' | '1')}
                            className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
                          >
                            <option value="2c">SNMP v2c</option>
                            <option value="1">SNMP v1</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Port SNMP
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={65535}
                            value={snmpPort}
                            onChange={(e) => setSnmpPort(Number(e.target.value))}
                            placeholder="161"
                            className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] tabular-nums transition-colors"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {isRouter && monitorProfile === 'internet' && (
                    <div className="pt-4 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          URL Internet Egress
                        </label>
                        <input
                          type="url"
                          value={internetUrl}
                          onChange={(e) => setInternetUrl(e.target.value)}
                          placeholder="https://www.google.com/generate_204"
                          className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Target DNS
                        </label>
                        <input
                          type="text"
                          value={dnsTarget}
                          onChange={(e) => setDnsTarget(e.target.value)}
                          placeholder="google.com"
                          className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705]"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="px-6 py-4 border-t border-slate-200/80 bg-slate-50/60 flex items-center justify-end gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] shadow-xs active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer whitespace-nowrap"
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

  return (
    <AnimatePresence>
      {device && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-slate-900/35 backdrop-blur-[1px] flex justify-end"
        >
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-white h-full border-l border-slate-200 shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>{getDeviceCategoryDisplay(device)}</span>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={handleCopyIp}
                    title="Salin alamat IP"
                    className="inline-flex items-center gap-1 font-mono hover:text-[#1B6B3A] dark:hover:text-[#4ADE80] transition-colors cursor-pointer"
                  >
                    <span>{displayedAddress}</span>
                    {copiedIp ? (
                      <Check className="w-3 h-3 text-[#16A34A] dark:text-[#4ADE80]" />
                    ) : (
                      <Copy className="w-3 h-3 text-slate-400" />
                    )}
                  </button>
                  {device.location && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{device.location}</span>
                    </>
                  )}
                </div>
                <h3 className="text-base font-display font-bold text-slate-900 mt-0.5 truncate">
                  {device.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                aria-label="Tutup panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto smooth-scroll p-6 space-y-6">
              {/* Status & Quick Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-slate-200">
                <div className="space-y-1">
                  <DeviceStatusIndicator
                    status={device.lastStatus}
                    upsSnmpStatus={isUps ? device.snmpStatus : undefined}
                  />
                  <p className="text-xs text-slate-500 tabular-nums">
                    Cek terakhir: {formatDateTime(device.lastCheckedAt)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleProbe}
                    disabled={probing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
                    <span>{probing ? 'Memeriksa...' : 'Cek IP Sekarang'}</span>
                  </button>
                  {isRouter && onViewTraffic && (
                    <button
                      type="button"
                      onClick={() => onViewTraffic(device)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1B6B3A] bg-[#EDF7F1] border border-[#A7DFC0] hover:bg-[#DCF2E4] dark:text-[#4ADE80] dark:bg-[#112B20] dark:border-[#276E4A] dark:hover:bg-[#163829] active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                    >
                      <TrendingUp className="w-3.5 h-3.5" />
                      <span>Grafik Traffic</span>
                    </button>
                  )}
                  {isUps && onViewUpsTelemetry && (
                    <button
                      type="button"
                      onClick={() => onViewUpsTelemetry(device)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0A589C] bg-[#EFF6FF] border border-[#BFDBFE] hover:bg-[#DBEAFE] dark:text-[#60A5FA] dark:bg-[#10243C] dark:border-[#1E3A5F] dark:hover:bg-[#163150] active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                    >
                      <BatteryCharging className="w-3.5 h-3.5" />
                      <span>Grafik Voltase</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onCreateTicket(device)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                  >
                    Buat Tiket
                  </button>
                </div>
              </div>

              {device.lastError && (
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  {device.lastError}
                </div>
              )}

              {/* Probe Results */}
              {probeResults.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-[#1E293B] flex items-center gap-1.5 mb-3">
                    <Activity className="w-4 h-4 text-[#1B6B3A] dark:text-[#4ADE80]" />
                    <span>Hasil Probe</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {probeResults.map((probe) => (
                      <div
                        key={probe.id}
                        className="p-3 rounded-lg border border-slate-200 bg-slate-50/60"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase text-slate-700">
                            {probe.probeType}
                          </span>
                          <span
                            className={
                              probe.status === 'ok'
                                ? 'text-xs font-semibold text-emerald-700'
                                : probe.status === 'skipped'
                                  ? 'text-xs text-slate-500'
                                  : 'text-xs font-semibold text-red-700'
                            }
                          >
                            {probe.status === 'ok'
                              ? 'OK'
                              : probe.status === 'skipped'
                                ? 'Dilewati'
                                : 'Gagal'}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-slate-500 mt-1 break-all">
                          {probe.target}
                        </p>
                        <p className="text-[11px] text-slate-700 mt-1">
                          {probe.errorDetail
                            ? probe.errorDetail
                            : probe.latencyMs !== null
                              ? `${probe.latencyMs} ms`
                              : '-'}
                        </p>
                        {isUps && probe.probeType === 'icmp' && (
                          <p className="text-[11px] text-slate-600 mt-1">
                            ICMP berlaku per IP
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Router/UPS monitoring details or the IP-only summary */}
              {isRouter ? (
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5 mb-3">
                    <ShieldCheck className="w-4 h-4 text-[#0A589C] dark:text-[#60A5FA]" />
                    <span>Uptime &amp; Status SNMP Router</span>
                  </h4>
                  <dl className="divide-y divide-slate-200 border border-slate-200 rounded-lg text-xs">
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Uptime (sysUpTime)</dt>
                      <dd className="font-mono font-semibold text-slate-900 text-right tabular-nums">
                        {device.sysUptime ?? '-'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Nama perangkat (sysName)</dt>
                      <dd className="font-semibold text-slate-900 text-right">
                        {device.snmpStatus === 'ok'
                          ? device.sysName
                            ? `${device.name} (${device.sysName})`
                            : 'Tidak diatur di perangkat'
                          : '-'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4 items-center">
                      <dt className="text-slate-500">Status SNMP (Terpisah)</dt>
                      <dd className="text-right">
                        {device.monitorProfile === 'snmp' ? (
                          <RouterSnmpBadge status={device.snmpStatus} />
                        ) : (
                          <span className="text-slate-500">Profil Internet/WAN</span>
                        )}
                      </dd>
                    </div>
                    {device.snmpStatus !== 'ok' && device.snmpStatus !== 'disabled' && (
                      <div className="px-4 py-2.5 flex justify-between gap-4 bg-amber-50/70">
                        <dt className="text-amber-800 shrink-0">Error SNMP</dt>
                        <dd className="text-amber-900 text-right">
                          {device.snmpError ??
                            SNMP_STATUS_LABELS[device.snmpStatus] ??
                            'SNMP gagal'}
                        </dd>
                      </div>
                    )}
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Konfigurasi SNMP</dt>
                      <dd className="font-mono text-slate-800 text-right">
                        {device.monitorProfile === 'snmp'
                          ? `${device.hasSnmpCommunity ? '****' : 'Belum diatur'} · v${device.snmpVersion} (Port ${device.snmpPort})`
                          : 'Nonaktif'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Latensi &amp; Ambang Lambat</dt>
                      <dd className="font-mono text-slate-900 text-right tabular-nums">
                        {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '-'} (batas{' '}
                        {device.latencyThresholdMs} ms)
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : isUps ? (
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5 mb-3">
                    <ShieldCheck className="w-4 h-4 text-[#0A589C] dark:text-[#60A5FA]" />
                    <span>Telemetri SNMP UPS</span>
                  </h4>
                  <dl className="divide-y divide-slate-200 border border-slate-200 rounded-lg text-xs">
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Nama perangkat (sysName)</dt>
                      <dd className="font-semibold text-slate-900 text-right">
                        {isUpsTelemetryMissing(device, 'sysName') ? '-' : device.sysName ?? '-'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Uptime (hari/jam/menit)</dt>
                      <dd className="font-mono font-semibold text-slate-900 text-right tabular-nums">
                        {isUpsTelemetryMissing(device, 'sysUpTime') ? '-' : device.sysUptime ?? '-'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Tegangan baterai</dt>
                      <dd className="font-mono font-semibold text-slate-900 text-right">
                        {isUpsTelemetryMissing(device, 'upsBatteryVoltage')
                          ? '-'
                          : device.upsBatteryVoltage ?? '-'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Sumber daya</dt>
                      <dd className="font-semibold text-slate-900 text-right">
                        {isUpsTelemetryMissing(device, 'upsOutputSource')
                          ? '-'
                          : device.upsOutputSource ?? '-'}
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Estimasi backup</dt>
                      <dd className="font-mono font-semibold text-slate-900 text-right tabular-nums">
                        {isUpsTelemetryMissing(device, 'upsBackupMinutes') ||
                        device.upsBackupMinutes === null
                          ? '-'
                          : `${device.upsBackupMinutes} menit`}
                      </dd>
                    </div>
                    {getUpsTelemetryMissingMessage(device) && (
                      <div className="px-4 py-2.5 flex justify-between gap-4 bg-amber-50/70">
                        <dt className="text-amber-800 shrink-0">Data OID</dt>
                        <dd className="text-amber-900 text-right">
                          {getUpsTelemetryMissingMessage(device)}
                        </dd>
                      </div>
                    )}
                    <div className="px-4 py-2.5 flex justify-between gap-4 items-center">
                      <dt className="text-slate-500">Status SNMP</dt>
                      <dd className="text-right">
                        <RouterSnmpBadge status={device.snmpStatus} />
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Latensi &amp; Ambang Lambat</dt>
                      <dd className="font-mono text-slate-900 text-right tabular-nums">
                        {device.lastLatencyMs !== null
                          ? `${device.lastLatencyMs} ms (${device.snmpStatus === 'ok' ? 'SNMP' : 'ICMP'})`
                          : '-'}{' '}
                        (batas {device.latencyThresholdMs} ms, dihitung dari ICMP)
                      </dd>
                    </div>
                    {device.snmpStatus !== 'ok' && device.snmpStatus !== 'disabled' && (
                      <div className="px-4 py-2.5 flex justify-between gap-4 bg-amber-50/70">
                        <dt className="text-amber-800 shrink-0">Penyebab</dt>
                        <dd className="text-amber-900 text-right">
                          {device.snmpError ??
                            SNMP_STATUS_LABELS[device.snmpStatus] ??
                            'SNMP gagal'}
                        </dd>
                      </div>
                    )}
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Konfigurasi SNMP</dt>
                      <dd className="font-mono text-slate-800 text-right">
                        {`${device.hasSnmpCommunity ? '****' : 'Belum diatur'} · v${device.snmpVersion} (Port ${device.snmpPort})`}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5 mb-3">
                    <ShieldCheck className="w-4 h-4 text-[#0A589C] dark:text-[#60A5FA]" />
                    <span>Informasi Pemantauan (IP Only)</span>
                  </h4>
                  <dl className="divide-y divide-slate-200 border border-slate-200 rounded-lg text-xs">
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Metode Probe</dt>
                      <dd className="font-mono text-slate-900 text-right">
                        ICMP (4 paket) + TCP (Port 80/443)
                      </dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Uptime</dt>
                      <dd className="text-slate-500 text-right">-</dd>
                    </div>
                    <div className="px-4 py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Latensi &amp; Ambang Lambat</dt>
                      <dd className="font-mono text-slate-900 text-right tabular-nums">
                        {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '-'} (batas{' '}
                        {device.latencyThresholdMs} ms)
                      </dd>
                    </div>
                  </dl>
                </div>
              )}

              {/* Status History */}
              <div>
                <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5 mb-3">
                  <Server className="w-4 h-4 text-slate-600" />
                  <span>Riwayat Status</span>
                </h4>
                {loadingLogs ? (
                  <p className="text-xs text-slate-500">Memuat riwayat...</p>
                ) : logs.length === 0 ? (
                  <p className="text-xs text-slate-500">Belum ada riwayat pemeriksaan.</p>
                ) : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {logs.map((log) => (
                      <div
                        key={log.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/70 transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-slate-800 break-words">
                            {formatDeviceLogMessage(
                              log,
                              device.latencyThresholdMs,
                              isUps,
                            )}
                          </p>
                          <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                            {formatDateTime(log.checkedAt)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
