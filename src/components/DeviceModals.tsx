import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BatteryCharging,
  Check,
  Copy,
  Cpu,
  RefreshCw,
  Search,
  Server,
  Upload,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  CATEGORY_LABELS,
  formatDateTime,
  getDeviceCategoryDisplay,
  normalizeDeviceCategory,
  SWITCH_TYPE_LABELS,
  type Device,
  type DeviceCategory,
  type DeviceLog,
  type MonitorProfile,
  type ProbeMode,
  type ProbeResult,
  type SwitchType,
} from '../types/monitoring';
import { DeviceStatusIndicator } from './StatusIndicator';

interface AddDeviceModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  editingDevice?: Device | null;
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
  const [snmpCommunity, setSnmpCommunity] = useState('public');
  const [snmpVersion, setSnmpVersion] = useState<'2c' | '1'>('2c');
  const [snmpPort, setSnmpPort] = useState(161);
  const [monitorProfile, setMonitorProfile] = useState<MonitorProfile>('snmp');
  const [internetUrl, setInternetUrl] = useState('https://www.google.com/generate_204');
  const [dnsTarget, setDnsTarget] = useState('google.com');
  const [probeMode, setProbeMode] = useState<ProbeMode>('live');
  const [upsThreshold, setUpsThreshold] = useState(25);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (editingDevice) {
      setName(editingDevice.name);
      setIpAddress(editingDevice.ipAddress);
      const normCat = normalizeDeviceCategory(editingDevice.category);
      setCategory(normCat);
      if (editingDevice.category === 'distri' || editingDevice.switchType === 'distri') {
        setSwitchType('distri');
      } else if (editingDevice.switchType === 'core') {
        setSwitchType('core');
      } else {
        setSwitchType('access');
      }
      setLocation(editingDevice.location);
      setSnmpCommunity(editingDevice.snmpCommunity);
      setSnmpVersion(editingDevice.snmpVersion === '1' ? '1' : '2c');
      setSnmpPort(editingDevice.snmpPort || 161);
      setMonitorProfile(
        editingDevice.probeMode === 'ip-only'
          ? 'ip-only'
          : editingDevice.monitorProfile ?? 'snmp',
      );
      setInternetUrl(editingDevice.internetUrl || 'https://www.google.com/generate_204');
      setDnsTarget(editingDevice.dnsTarget || 'google.com');
      setProbeMode(
        editingDevice.probeMode === 'ip-only' ? 'live' : editingDevice.probeMode,
      );
      setUpsThreshold(editingDevice.upsBatteryThreshold);
    } else {
      setName('');
      setIpAddress('');
      setCategory('router');
      setSwitchType('access');
      setLocation('');
      setSnmpCommunity('public');
      setSnmpVersion('2c');
      setSnmpPort(161);
      setMonitorProfile('snmp');
      setInternetUrl('https://www.google.com/generate_204');
      setDnsTarget('google.com');
      setProbeMode('live');
      setUpsThreshold(25);
    }
    setError(null);
  }, [editingDevice, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const url = editingDevice
        ? `/api/devices/${editingDevice.id}`
        : '/api/devices';
      const method = editingDevice ? 'PATCH' : 'POST';
      const res = await authFetch(url, {
        method,
        body: JSON.stringify({
          name,
          ipAddress,
          category,
          switchType: category === 'switch' ? switchType : null,
          location,
          snmpCommunity,
          snmpVersion,
          snmpPort: Number(snmpPort) || 161,
          monitorProfile,
          internetUrl,
          dnsTarget,
          probeMode,
          upsBatteryThreshold: Number(upsThreshold),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Gagal menyimpan perangkat.');
        return;
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan jaringan.');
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
                <h3 className="text-base font-display font-extrabold text-slate-900 tracking-tight">
                  {editingDevice ? 'Edit Perangkat IP' : 'Tambah Perangkat Melalui IP'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Dipantau otomatis setiap 60 detik via SNMP dan konektivitas IP.
                </p>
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
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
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
                        className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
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
                        onChange={(e) => setCategory(e.target.value as DeviceCategory)}
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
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
                          Jenis / Peran Switch
                        </label>
                        <select
                          value={switchType}
                          onChange={(e) => setSwitchType(e.target.value as SwitchType)}
                          className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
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
                          Lokasi / Gedung
                        </label>
                        <input
                          type="text"
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                          placeholder="Ruang Server NOC"
                          className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
                        />
                      </div>
                    )}
                  </div>

                  {category === 'switch' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Lokasi / Gedung
                      </label>
                      <input
                        type="text"
                        value={location}
                        onChange={(e) => setLocation(e.target.value)}
                        placeholder="Contoh: Rak Distribusi Lt. 2 / Loket Pelayanan"
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
                      />
                    </div>
                  )}
                </div>

                <div className="pt-4 border-t border-slate-200/80 space-y-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Konfigurasi SNMP & Pemantauan
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        SNMP Community
                      </label>
                      <input
                        type="text"
                        value={snmpCommunity}
                        onChange={(e) => setSnmpCommunity(e.target.value)}
                        placeholder="public"
                        className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Versi SNMP
                      </label>
                      <select
                        value={snmpVersion}
                        onChange={(e) => setSnmpVersion(e.target.value as '2c' | '1')}
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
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
                        className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 tabular-nums transition-colors"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Profil Monitoring
                      </label>
                      <select
                        value={monitorProfile}
                        onChange={(e) =>
                          setMonitorProfile(e.target.value as MonitorProfile)
                        }
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
                      >
                        <option value="ip-only">IP Only (tanpa SNMP)</option>
                        <option value="snmp">SNMP + IP</option>
                        <option value="internet">Internet / WAN</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Mode Eksekusi
                      </label>
                      <select
                        value={probeMode}
                        onChange={(e) => setProbeMode(e.target.value as ProbeMode)}
                        className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
                      >
                        <option value="live">Live SNMP Kantor</option>
                        <option value="simulation">Simulasi Lab (Demo)</option>
                      </select>
                    </div>

                    {monitorProfile === 'internet' && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            URL Internet Egress
                          </label>
                          <input
                            type="url"
                            value={internetUrl}
                            onChange={(e) => setInternetUrl(e.target.value)}
                            placeholder="https://www.google.com/generate_204"
                            className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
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
                            className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {category === 'ups' && (
                  <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200">
                    <label className="block text-xs font-semibold text-amber-900 mb-1.5">
                      Batas Alert Baterai UPS (%)
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={5}
                        max={95}
                        value={upsThreshold}
                        onChange={(e) => setUpsThreshold(Number(e.target.value))}
                        className="w-24 px-3 py-1.5 text-sm font-mono border border-amber-300 rounded-lg bg-white"
                      />
                      <span className="text-xs text-amber-800">
                        Kirim peringatan Telegram jika baterai turun ≤ {upsThreshold}%.
                      </span>
                    </div>
                  </div>
                )}

                <p className="text-xs text-slate-500 leading-relaxed">
                  Tip: Pilih profil <strong>IP Only</strong> untuk AP/switch tanpa SNMP, <strong>SNMP + IP</strong> untuk perangkat dengan SNMP, dan <strong>Internet/WAN</strong> untuk router atau Starlink.
                </p>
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
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 shadow-xs active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer whitespace-nowrap"
                >
                  {submitting
                    ? 'Menyimpan & Menguji IP...'
                    : editingDevice
                      ? 'Simpan Perubahan'
                      : 'Simpan & Cek IP'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface BulkImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

export function BulkImportModal({
  open,
  onClose,
  onImported,
}: BulkImportModalProps) {
  const [rawText, setRawText] = useState('');
  const [defaultCategory, setDefaultCategory] = useState<DeviceCategory>('switch');
  const [defaultSwitchType, setDefaultSwitchType] = useState<SwitchType>('access');
  const [snmpCommunity, setSnmpCommunity] = useState('public');
  const [monitorProfile, setMonitorProfile] = useState<MonitorProfile>('snmp');
  const [probeMode, setProbeMode] = useState<ProbeMode>('live');
  const [submitting, setSubmitting] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const lineCount = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#')).length;

  const handleImport = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResultMsg(null);
    setSubmitting(true);
    try {
      const res = await authFetch('/api/devices/bulk', {
        method: 'POST',
        body: JSON.stringify({
          rawText,
          defaultCategory,
          defaultSwitchType: defaultCategory === 'switch' ? defaultSwitchType : null,
          snmpCommunity,
          monitorProfile,
          probeMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Gagal mengimpor daftar IP.');
        return;
      }
      setResultMsg(
        `Berhasil menambahkan ${data.insertedCount} perangkat baru (${data.skippedDuplicates} duplikat dilewati, ${data.rejected?.length ?? 0} baris tidak valid).`,
      );
      onImported();
      if (data.insertedCount > 0 && (data.rejected?.length ?? 0) === 0) {
        setRawText('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghubungi server.');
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
            className="w-full max-w-2xl max-h-[90vh] bg-white border border-slate-200/90 rounded-2xl shadow-xl overflow-hidden flex flex-col"
          >
            <div className="px-6 py-4 border-b border-slate-200/80 flex items-center justify-between gap-4 shrink-0">
              <div>
                <h3 className="text-base font-display font-extrabold text-slate-900 tracking-tight">
                  Impor IP Massal (Hingga 500 Perangkat)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Tempel daftar IP dari Excel/CSV untuk memasukkan banyak perangkat sekaligus.
                </p>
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

            <form
              onSubmit={handleImport}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-5 overflow-y-auto smooth-scroll flex-1">
                {error && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                    {error}
                  </div>
                )}
                {resultMsg && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                    {resultMsg}
                  </div>
                )}

                <div
                  className={`grid grid-cols-1 gap-3.5 ${
                    defaultCategory === 'switch' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
                  }`}
                >
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Kategori Default
                    </label>
                    <select
                      value={defaultCategory}
                      onChange={(e) => setDefaultCategory(e.target.value as DeviceCategory)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    >
                      {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                  {defaultCategory === 'switch' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Jenis Switch Default
                      </label>
                      <select
                        value={defaultSwitchType}
                        onChange={(e) => setDefaultSwitchType(e.target.value as SwitchType)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      >
                        {Object.entries(SWITCH_TYPE_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      SNMP Community
                    </label>
                    <input
                      type="text"
                      value={snmpCommunity}
                      onChange={(e) => setSnmpCommunity(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Profil Monitoring
                    </label>
                    <select
                      value={monitorProfile}
                      onChange={(e) =>
                        setMonitorProfile(e.target.value as MonitorProfile)
                      }
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    >
                      <option value="ip-only">IP Only (tanpa SNMP)</option>
                      <option value="snmp">SNMP + IP</option>
                      <option value="internet">Internet / WAN</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Mode Eksekusi
                    </label>
                    <select
                      value={probeMode}
                      onChange={(e) => setProbeMode(e.target.value as ProbeMode)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    >
                      <option value="live">Live SNMP Kantor</option>
                      <option value="simulation">Simulasi Lab (Demo)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-slate-700">
                      Daftar IP (1 perangkat per baris)
                    </label>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {lineCount} baris terdeteksi
                    </span>
                  </div>
                  <textarea
                    rows={8}
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder={`Format: IP atau IP:PORT, Nama Perangkat, Kategori(router/switch/switch:distri/ap/ups), Lokasi\nContoh:\n10.10.1.1, Core Router Utama, router, Ruang NOC\n10.10.1.2, Switch Distribusi Lt.2, switch:distri, Rak Gedung A\n36.91.81.99:1611, UPS Cabang A, ups, Ruang Server\natau cukup tulis IP saja:\n10.10.4.21`}
                    className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
                  />
                </div>
              </div>

              <div className="px-6 py-4 border-t border-slate-200/80 bg-slate-50/60 flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="submit"
                  disabled={submitting || lineCount === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 shadow-xs active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Mengimpor...' : `Impor ${lineCount} Perangkat`}</span>
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface SnmpInspectorDrawerProps {
  device: Device | null;
  onClose: () => void;
  onProbe: (device: Device) => Promise<void>;
  onCreateTicket: (device: Device) => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

interface SnmpWalkResult {
  sysObjectId: string | null;
  usedVersion: string;
  entries: Array<{ oid: string; value: string }>;
  error: string | null;
}

export function SnmpInspectorDrawer({
  device,
  onClose,
  onProbe,
  onCreateTicket,
  onNotify,
}: SnmpInspectorDrawerProps) {
  const [logs, setLogs] = useState<DeviceLog[]>([]);
  const [probeResults, setProbeResults] = useState<ProbeResult[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [probing, setProbing] = useState(false);
  const [walking, setWalking] = useState(false);
  const [walkResult, setWalkResult] = useState<SnmpWalkResult | null>(null);
  const [oidFilter, setOidFilter] = useState('');
  const [copiedIp, setCopiedIp] = useState(false);

  useEffect(() => {
    setWalkResult(null);
    setOidFilter('');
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
    if (!device) return;
    let active = true;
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
    if (!device) return;
    let active = true;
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
    const text =
      device.snmpPort !== 161
        ? `${device.ipAddress}:${device.snmpPort}`
        : device.ipAddress;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIp(true);
      onNotify?.(`Alamat IP ${text} disalin.`, 'info');
      setTimeout(() => setCopiedIp(false), 1600);
    } catch {
      onNotify?.('Gagal menyalin IP ke clipboard.', 'error');
    }
  };

  const handleWalkSnmp = async () => {
    if (!device) return;
    setWalking(true);
    setWalkResult(null);
    setOidFilter('');
    try {
      const res = await authFetch(`/api/devices/${device.id}/snmp-walk`);
      const data = await res.json();
      if (!res.ok) {
        setWalkResult({
          sysObjectId: null,
          usedVersion: device.snmpVersion,
          entries: [],
          error: data.error ?? 'Gagal menjalankan scan OID SNMP.',
        });
      } else {
        setWalkResult(data);
      }
    } catch (err) {
      setWalkResult({
        sysObjectId: null,
        usedVersion: device.snmpVersion,
        entries: [],
        error: err instanceof Error ? err.message : 'Gagal menghubungi server.',
      });
    } finally {
      setWalking(false);
    }
  };

  const filteredEntries = walkResult
    ? walkResult.entries.filter((entry) => {
        const q = oidFilter.trim().toLowerCase();
        if (!q) return true;
        return (
          entry.oid.toLowerCase().includes(q) ||
          entry.value.toLowerCase().includes(q)
        );
      })
    : [];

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
                    className="inline-flex items-center gap-1 font-mono hover:text-blue-700 transition-colors cursor-pointer"
                  >
                    <span>
                      {device.ipAddress}
                      {device.snmpPort !== 161 ? `:${device.snmpPort}` : ''}
                    </span>
                    {copiedIp ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3 text-slate-400" />
                    )}
                  </button>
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
                    upsOutputSource={device.upsOutputSource}
                    upsBatteryCharge={device.upsBatteryCharge}
                    upsBatteryThreshold={device.upsBatteryThreshold}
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
                  <button
                    type="button"
                    onClick={() => onCreateTicket(device)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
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

              {probeResults.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 mb-3">
                    Hasil Probe Terpisah
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {probeResults.map((probe) => (
                      <div
                        key={probe.probeType}
                        className="p-3 rounded-lg border border-slate-200 bg-slate-50/60"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase text-slate-700">
                            {probe.probeType}
                          </span>
                          <span
                            className={
                              probe.status === 'ok'
                                ? 'text-xs text-emerald-700'
                                : probe.status === 'skipped'
                                  ? 'text-xs text-slate-500'
                                  : 'text-xs text-red-700'
                            }
                          >
                            {probe.status === 'ok'
                              ? 'OK'
                              : probe.status === 'skipped'
                                ? 'Dilewati'
                                : 'Gagal'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1 break-all">
                          {probe.target}
                        </p>
                        <p className="text-[11px] text-slate-600 mt-1">
                          {probe.latencyMs !== null
                            ? `${probe.latencyMs} ms`
                            : probe.errorDetail ?? 'Tidak ada latency'}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* UPS Battery Telemetry */}
              {device.category === 'ups' && (
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5 mb-3">
                    <BatteryCharging className="w-4 h-4 text-amber-600" />
                    <span>Telemetry Baterai UPS</span>
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/60">
                      <p className="text-[11px] text-slate-500">Kapasitas</p>
                      <p className="text-lg font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                        {device.upsBatteryCharge !== null
                          ? `${device.upsBatteryCharge}%`
                          : '-'}
                      </p>
                    </div>
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/60">
                      <p className="text-[11px] text-slate-500">Estimasi Backup</p>
                      <p className="text-lg font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                        {device.upsBatteryMinutes !== null
                          ? `${device.upsBatteryMinutes} mnt`
                          : '-'}
                      </p>
                    </div>
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/60">
                      <p className="text-[11px] text-slate-500">Tegangan</p>
                      <p className="text-lg font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                        {device.upsBatteryVoltage ?? '-'}
                      </p>
                    </div>
                    <div
                      className={`p-3 rounded-lg border ${
                        device.upsOutputSource === 'Baterai'
                          ? 'border-amber-300 bg-amber-50/80'
                          : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <p className="text-[11px] text-slate-500">Sumber Daya</p>
                      <p
                        className={`text-sm font-semibold mt-1 ${
                          device.upsOutputSource === 'Baterai'
                            ? 'text-amber-800'
                            : device.upsOutputSource === 'Normal (PLN)'
                              ? 'text-emerald-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {device.upsOutputSource === 'Baterai'
                          ? 'Backup (Baterai)'
                          : device.upsOutputSource ?? '-'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* SNMP MIB-2 Details + OID Walk Scanner */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <Cpu className="w-4 h-4 text-blue-700" />
                    <span>Pembacaan SNMP (MIB-2)</span>
                  </h4>
                  <button
                    type="button"
                    onClick={handleWalkSnmp}
                    disabled={walking}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 active:scale-[0.97] transition-all cursor-pointer disabled:opacity-60"
                  >
                    <Search className={`w-3 h-3 ${walking ? 'animate-spin' : ''}`} />
                    <span>{walking ? 'Memindai OID...' : 'Scan OID Perangkat'}</span>
                  </button>
                </div>
                <dl className="divide-y divide-slate-200 border border-slate-200 rounded-lg text-xs">
                  <div className="px-4 py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">sysName</dt>
                    <dd className="font-mono text-slate-900 text-right">
                      {device.sysName ?? '-'}
                    </dd>
                  </div>
                  <div className="px-4 py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">sysUpTime</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {device.sysUptime ?? '-'}
                    </dd>
                  </div>
                  <div className="px-4 py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">Latensi Respons</dt>
                    <dd className="font-mono text-slate-900 text-right tabular-nums">
                      {device.lastLatencyMs !== null ? `${device.lastLatencyMs} ms` : '-'}
                    </dd>
                  </div>
                  <div className="px-4 py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">SNMP Community / Versi</dt>
                    <dd className="font-mono text-slate-900 text-right">
                      {device.snmpCommunity} · v{device.snmpVersion} (Port {device.snmpPort})
                    </dd>
                  </div>
                </dl>

                <AnimatePresence>
                  {walkResult && (
                    <motion.div
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="mt-3 border border-slate-200 rounded-lg overflow-hidden"
                    >
                      <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-slate-700">
                          Hasil Scan OID (SNMP v{walkResult.usedVersion} · {walkResult.entries.length} OID)
                        </span>
                        {walkResult.sysObjectId && (
                          <span className="font-mono text-slate-500">
                            {walkResult.sysObjectId}
                          </span>
                        )}
                      </div>
                      {walkResult.error ? (
                        <p className="p-3 text-xs text-red-700 bg-red-50">{walkResult.error}</p>
                      ) : walkResult.entries.length === 0 ? (
                        <p className="p-3 text-xs text-slate-500">
                          Tidak ada OID yang terbaca.
                        </p>
                      ) : (
                        <>
                          <div className="px-3 py-2 bg-white border-b border-slate-100 relative">
                            <Search className="w-3 h-3 text-slate-400 absolute left-5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={oidFilter}
                              onChange={(e) => setOidFilter(e.target.value)}
                              placeholder="Filter OID atau nilai..."
                              className="w-full pl-6 pr-6 py-1 text-[11px] font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600/30 focus:border-blue-600"
                            />
                            {oidFilter && (
                              <button
                                type="button"
                                onClick={() => setOidFilter('')}
                                className="absolute right-5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                                aria-label="Hapus filter OID"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          <div className="max-h-56 overflow-y-auto smooth-scroll divide-y divide-slate-100 text-[11px] font-mono">
                            {filteredEntries.length === 0 ? (
                              <p className="p-3 text-xs font-sans text-slate-500 text-center">
                                Tidak ada OID yang cocok dengan "{oidFilter}".
                              </p>
                            ) : (
                              filteredEntries.map((entry) => (
                                <div
                                  key={entry.oid}
                                  className="px-3 py-1.5 flex items-start justify-between gap-3 hover:bg-slate-50 transition-colors"
                                >
                                  <span className="text-slate-500 shrink-0">{entry.oid}</span>
                                  <span className="text-slate-900 text-right break-all">
                                    {entry.value || '-'}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                        </>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Transition History */}
              <div>
                <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5 mb-3">
                  <Server className="w-4 h-4 text-slate-600" />
                  <span>Riwayat Perubahan Status</span>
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
                          <p className="text-slate-800 truncate">{log.message}</p>
                          <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                            {formatDateTime(log.checkedAt)}
                          </p>
                        </div>
                        <span className="font-mono text-[11px] text-slate-600 shrink-0 tabular-nums">
                          {log.latencyMs !== null ? `${log.latencyMs} ms` : log.status.toUpperCase()}
                        </span>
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
