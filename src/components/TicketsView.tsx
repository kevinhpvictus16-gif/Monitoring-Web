import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ClipboardList,
  FileText,
  ImagePlus,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  CATEGORY_LABELS,
  formatDateTime,
  formatFileSize,
  normalizeDeviceCategory,
  PRIORITY_LABELS,
  type Device,
  type DeviceCategory,
  type Ticket,
  type TicketAction,
  type TicketAttachment,
  type TicketPriority,
  type TicketStatus,
  type UserRole,
} from '../types/monitoring';
import { TicketStatusIndicator } from './StatusIndicator';
import { AuthedImage, useAuthedBlobUrl } from './AuthedImage';

function AttachmentDownloadLink({ url, fileName }: { url: string; fileName: string }) {
  const blobUrl = useAuthedBlobUrl(url);
  const className =
    'h-24 bg-[#F8FAFC] dark:bg-[#0F141C] flex items-center justify-center gap-2 text-xs font-medium text-[#0A589C] dark:text-[#60A5FA] hover:bg-slate-100 dark:hover:bg-[#1A222D] transition-colors';
  if (!blobUrl) {
    return (
      <span className={className}>
        <FileText className="w-5 h-5" />
        <span>Unduh Dokumen PDF</span>
      </span>
    );
  }
  return (
    <a href={blobUrl} download={fileName} className={className}>
      <FileText className="w-5 h-5" />
      <span>Unduh Dokumen PDF</span>
    </a>
  );
}

interface CreateTicketModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
  devices: Device[];
  preselectedDevice?: Device | null;
}

export function CreateTicketModal({
  open,
  onClose,
  onCreated,
  devices,
  preselectedDevice,
}: CreateTicketModalProps) {
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [locationFilter, setLocationFilter] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [manualName, setManualName] = useState('');
  const [manualIp, setManualIp] = useState('');
  const [title, setTitle] = useState('');
  const [cause, setCause] = useState('');
  const [initialAction, setInitialAction] = useState('');
  const [status, setStatus] = useState<TicketStatus>('open');
  const [priority, setPriority] = useState<TicketPriority>('high');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const devicesRef = useRef(devices);
  devicesRef.current = devices;

  const locationOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of devices) {
      const loc = (d.location || '').trim();
      if (!loc) continue;
      counts.set(loc, (counts.get(loc) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0], 'id'))
      .map(([location, count]) => ({ location, count }));
  }, [devices]);

  const categoryCounts = useMemo(() => {
    const locNorm = locationFilter.trim().toLowerCase();
    const counts: Record<DeviceCategory, number> = {
      router: 0,
      switch: 0,
      ap: 0,
      ups: 0,
    };
    for (const d of devices) {
      if (locNorm && (d.location || '').trim().toLowerCase() !== locNorm) continue;
      counts[normalizeDeviceCategory(d.category)] += 1;
    }
    return counts;
  }, [devices, locationFilter]);

  const filteredDevices = useMemo(() => {
    const locNorm = locationFilter.trim().toLowerCase();
    return devices.filter((d) => {
      if (locNorm && (d.location || '').trim().toLowerCase() !== locNorm) {
        return false;
      }
      if (categoryFilter !== 'all' && normalizeDeviceCategory(d.category) !== categoryFilter) {
        return false;
      }
      return true;
    });
  }, [devices, locationFilter, categoryFilter]);

  const prevOpenRef = useRef(false);
  const prevPreselectedIdRef = useRef<number | null>(null);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    const preselectedId = preselectedDevice?.id ?? null;
    const preselectedChanged = open && preselectedId !== prevPreselectedIdRef.current;

    prevOpenRef.current = open;
    prevPreselectedIdRef.current = open ? preselectedId : null;

    if (!justOpened && !preselectedChanged) return;

    const currentDevices = devicesRef.current;
    if (preselectedDevice) {
      setLocationFilter((preselectedDevice.location || '').trim());
      setCategoryFilter(normalizeDeviceCategory(preselectedDevice.category));
      setSelectedDeviceId(String(preselectedDevice.id));
      setManualName(preselectedDevice.name);
      setManualIp(preselectedDevice.ipAddress);
      setTitle(
        preselectedDevice.lastStatus === 'slow'
          ? `Koneksi lambat pada ${preselectedDevice.name}`
          : `Gangguan koneksi pada ${preselectedDevice.name}`,
      );
      setCause(preselectedDevice.lastError ?? '');
    } else {
      setLocationFilter('');
      setCategoryFilter('all');
      setSelectedDeviceId(currentDevices[0] ? String(currentDevices[0].id) : '');
      setManualName('');
      setManualIp('');
      setTitle('');
      setCause('');
    }
    setInitialAction('');
    setStatus('open');
    setPriority('high');
    setError(null);
  }, [open, preselectedDevice]);

  // If the modal opened before devices finished loading, fill only selectedDeviceId without resetting user input.
  useEffect(() => {
    if (!open || preselectedDevice) return;
    if (selectedDeviceId === '' && devices.length > 0) {
      setSelectedDeviceId(String(devices[0].id));
    }
  }, [open, preselectedDevice, selectedDeviceId, devices]);

  const syncSelectedAfterFilter = (nextLoc: string, nextCat: string) => {
    if (selectedDeviceId === 'manual') return;
    const locNorm = nextLoc.trim().toLowerCase();
    const nextList = devices.filter((d) => {
      if (locNorm && (d.location || '').trim().toLowerCase() !== locNorm) return false;
      if (nextCat !== 'all' && normalizeDeviceCategory(d.category) !== nextCat) return false;
      return true;
    });
    if (!nextList.some((d) => String(d.id) === selectedDeviceId)) {
      setSelectedDeviceId(nextList[0] ? String(nextList[0].id) : '');
    }
  };

  const handleLocationFilterChange = (nextLoc: string) => {
    setLocationFilter(nextLoc);
    syncSelectedAfterFilter(nextLoc, categoryFilter);
  };

  const handleCategoryFilterChange = (nextCat: string) => {
    setCategoryFilter(nextCat);
    syncSelectedAfterFilter(locationFilter, nextCat);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const isManual = selectedDeviceId === 'manual' || devices.length === 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isManual && !selectedDeviceId) {
      setError(
        'Pilih perangkat terkait terlebih dahulu, ubah filter, atau gunakan Input Perangkat Manual.',
      );
      return;
    }
    if (status === 'resolved' && !initialAction.trim()) {
      setError('Isi tindakan penyelesaian jika tiket langsung ditandai Selesai.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = isManual
        ? {
            deviceName: manualName,
            deviceIp: manualIp,
            title,
            cause,
            initialAction,
            status,
            priority,
          }
        : {
            deviceId: Number(selectedDeviceId),
            title,
            cause,
            initialAction,
            status,
            priority,
          };

      const res = await authFetch('/api/tickets', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Gagal membuat tiket.');
        return;
      }
      onCreated();
      onClose();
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
          className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 8 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[90vh] rounded-2xl liquid-glass-drawer overflow-hidden flex flex-col"
          >
            <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between gap-3 shrink-0">
              <div>
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                  Buat Tiket Baru
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#F0F4F8] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                aria-label="Tutup modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSubmit}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="px-6 py-5 space-y-5 overflow-y-auto smooth-scroll flex-1">
                {error && (
                  <div className="p-3 rounded-lg bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/[0.1] border border-[#DC2626]/25 dark:border-[#BE123C]/25 text-xs text-[#DC2626] dark:text-[#E15370]">
                    {error}
                  </div>
                )}

                {/* Section 1: Perangkat Terkait */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
                      Perangkat Terkait
                    </p>
                    {devices.length > 0 && (
                      <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                        {filteredDevices.length} unit
                      </span>
                    )}
                  </div>

                  {devices.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="sr-only">Filter Lokasi</label>
                        <select
                          value={locationFilter}
                          onChange={(e) => handleLocationFilterChange(e.target.value)}
                          aria-label="Filter lokasi perangkat"
                          className="w-full px-3 py-2 text-xs border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors cursor-pointer"
                        >
                          <option value="">Semua Lokasi ({devices.length})</option>
                          {locationOptions.map((opt) => (
                            <option key={opt.location} value={opt.location}>
                              {opt.location} ({opt.count})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="sr-only">Filter Perangkat</label>
                        <select
                          value={categoryFilter}
                          onChange={(e) => handleCategoryFilterChange(e.target.value)}
                          aria-label="Filter kategori perangkat"
                          className="w-full px-3 py-2 text-xs border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors cursor-pointer"
                        >
                          <option value="all">Semua Kategori</option>
                          {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => (
                            <option key={cat} value={cat}>
                              {CATEGORY_LABELS[cat]} ({categoryCounts[cat]})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  <select
                    value={selectedDeviceId}
                    onChange={(e) => setSelectedDeviceId(e.target.value)}
                    required={!isManual}
                    aria-label="Pilih perangkat terkait"
                    className="w-full px-3 py-2.5 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors cursor-pointer"
                  >
                    {filteredDevices.length === 0 && devices.length > 0 && (
                      <option value="" disabled>
                        Tidak ada perangkat cocok dengan filter
                      </option>
                    )}
                    {filteredDevices.map((d) => (
                      <option key={d.id} value={String(d.id)}>
                        {d.name} ({d.ipAddress})
                        {d.location ? ` · ${d.location}` : ''}
                      </option>
                    ))}
                    <option value="manual">Input Perangkat Manual...</option>
                  </select>

                  {isManual && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Nama Perangkat
                        </label>
                        <input
                          type="text"
                          required
                          value={manualName}
                          onChange={(e) => setManualName(e.target.value)}
                          placeholder="Switch Ruang Rapat"
                          className="w-full px-3 py-2 text-xs border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          IP Perangkat
                        </label>
                        <input
                          type="text"
                          required
                          value={manualIp}
                          onChange={(e) => setManualIp(e.target.value)}
                          placeholder="10.10.2.50"
                          className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Section 2: Detail Gangguan */}
                <div className="pt-4 border-t border-slate-900/[0.08] dark:border-white/[0.09] space-y-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
                    Detail Gangguan
                  </p>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Judul Keluhan / Gangguan
                    </label>
                    <input
                      type="text"
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Contoh: Koneksi Switch Lt. 2 terputus"
                      className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                  </div>

                  {/* Status Awal: Segmented Pill */}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Status Awal
                    </label>
                    <div
                      className="grid grid-cols-3 gap-2"
                      role="group"
                      aria-label="Status awal tiket"
                    >
                      {(
                        [
                          {
                            value: 'open',
                            label: 'Menunggu',
                            dot: 'bg-[#DC2626] dark:bg-[#BE123C]',
                            activeClass:
                              'border-[#DC2626]/40 dark:border-[#BE123C]/50 bg-[#DC2626]/[0.08] dark:bg-[#BE123C]/15 text-[#DC2626] dark:text-[#E15370] font-semibold',
                          },
                          {
                            value: 'in_progress',
                            label: 'Ditangani',
                            dot: 'bg-[#D97706] dark:bg-[#C26D1F]',
                            activeClass:
                              'border-[#D97706]/40 dark:border-[#C26D1F]/50 bg-[#D97706]/[0.08] dark:bg-[#C26D1F]/15 text-[#D97706] dark:text-[#D9822B] font-semibold',
                          },
                          {
                            value: 'resolved',
                            label: 'Selesai',
                            dot: 'bg-[#16A34A] dark:bg-[#0D9488]',
                            activeClass:
                              'border-[#16A34A]/40 dark:border-[#0D9488]/50 bg-[#16A34A]/[0.08] dark:bg-[#0D9488]/15 text-[#1B6B3A] dark:text-[#2DD4BF] font-semibold',
                          },
                        ] as const
                      ).map((opt) => {
                        const active = status === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setStatus(opt.value)}
                            className={`flex items-center justify-center gap-2 py-2 px-2.5 text-xs rounded-lg border transition-colors cursor-pointer ${
                              active
                                ? opt.activeClass
                                : 'border-slate-900/[0.09] dark:border-white/[0.12] bg-white/45 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-white/75 dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${opt.dot}`}
                              aria-hidden="true"
                            />
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Prioritas: Segmented Pill */}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Prioritas
                    </label>
                    <div
                      className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                      role="group"
                      aria-label="Prioritas tiket"
                    >
                      {(Object.entries(PRIORITY_LABELS) as [TicketPriority, string][]).map(
                        ([key, label]) => {
                          const active = priority === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setPriority(key)}
                              className={`py-1.5 px-2.5 text-xs rounded-lg border transition-colors cursor-pointer ${
                                active
                                  ? 'border-[#0A589C]/45 dark:border-[#3B82F6]/50 bg-[#0A589C]/[0.08] dark:bg-[#2563EB]/15 text-[#0A589C] dark:text-[#60A5FA] font-semibold'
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

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        Penyebab Awal
                      </label>
                      <textarea
                        rows={3}
                        value={cause}
                        onChange={(e) => setCause(e.target.value)}
                        placeholder="Kabel UTP longgar, adaptor PoE rusak..."
                        className="w-full px-3 py-2 text-xs border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors resize-none"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                        {status === 'resolved'
                          ? 'Tindakan Penyelesaian'
                          : 'Tindakan Awal (Opsional)'}
                      </label>
                      <textarea
                        rows={3}
                        required={status === 'resolved'}
                        value={initialAction}
                        onChange={(e) => setInitialAction(e.target.value)}
                        placeholder={
                          status === 'resolved'
                            ? 'Jelaskan solusi yang sudah dilakukan...'
                            : status === 'in_progress'
                              ? 'Langkah yang sedang dikerjakan...'
                              : 'Catatan tindak lanjut awal...'
                        }
                        className="w-full px-3 py-2 text-xs border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors resize-none"
                      />
                    </div>
                  </div>
                </div>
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
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {submitting
                    ? 'Menyimpan...'
                    : status === 'resolved'
                      ? 'Simpan & Selesaikan'
                      : 'Simpan Tiket'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface TicketsViewProps {
  devices: Device[];
  userRole?: UserRole;
  refreshKey?: number;
  onOpenCreateModal: () => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function TicketsView({
  devices,
  userRole = 'technician',
  refreshKey = 0,
  onOpenCreateModal,
  onNotify,
}: TicketsViewProps) {
  const isAdmin = userRole === 'admin';
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [locationFilter, setLocationFilter] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const deviceLookup = useMemo(() => {
    const byId = new Map<number, Device>();
    const byIp = new Map<string, Device>();
    for (const d of devices) {
      byId.set(d.id, d);
      if (d.ipAddress) byIp.set(d.ipAddress, d);
    }
    return { byId, byIp };
  }, [devices]);

  const locationOptions = useMemo(() => {
    const set = new Set<string>();
    for (const d of devices) {
      const loc = (d.location || '').trim();
      if (loc) set.add(loc);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [devices]);

  const filteredTickets = useMemo(() => {
    const locNorm = locationFilter.trim().toLowerCase();
    return tickets.filter((t) => {
      const matchedDevice =
        (t.deviceId !== null ? deviceLookup.byId.get(t.deviceId) : undefined) ??
        deviceLookup.byIp.get(t.deviceIp);
      if (locNorm) {
        const ticketLoc = (matchedDevice?.location || '').trim().toLowerCase();
        if (ticketLoc !== locNorm) return false;
      }
      if (categoryFilter !== 'all') {
        const ticketCat = normalizeDeviceCategory(
          matchedDevice?.category ?? t.deviceCategory,
        );
        if (ticketCat !== categoryFilter) return false;
      }
      return true;
    });
  }, [tickets, locationFilter, categoryFilter, deviceLookup]);

  const hasExtraFilters = Boolean(locationFilter) || categoryFilter !== 'all';

  // Selected ticket workspace drawer
  const [activeTicket, setActiveTicket] = useState<Ticket | null>(null);
  const [actions, setActions] = useState<TicketAction[]>([]);
  const [attachments, setAttachments] = useState<TicketAttachment[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Cause editor
  const [causeDraft, setCauseDraft] = useState('');
  const [savingCause, setSavingCause] = useState(false);

  // Add Action row form
  const [actionNote, setActionNote] = useState('');
  const [statusAfter, setStatusAfter] = useState<TicketStatus>('in_progress');
  const [addingAction, setAddingAction] = useState(false);

  // Upload documentation photo
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadCaption, setUploadCaption] = useState('');
  const [uploading, setUploading] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingTicket, setDeletingTicket] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  // Ignore out-of-order responses when the search/filter or drawer changes.
  const ticketsFetchSeqRef = useRef(0);
  const ticketDetailSeqRef = useRef(0);

  const loadTickets = async () => {
    const seq = ++ticketsFetchSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await authFetch(`/api/tickets?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== ticketsFetchSeqRef.current) return;
      if (res.ok && Array.isArray(data.tickets)) {
        setTickets(data.tickets);
      } else if (!res.ok) {
        onNotify?.(data.error ?? 'Gagal memuat daftar tiket.', 'error');
      }
    } catch {
      if (seq === ticketsFetchSeqRef.current) {
        onNotify?.('Gagal terhubung ke server saat memuat tiket.', 'error');
      }
    } finally {
      if (seq === ticketsFetchSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadTickets();
  }, [statusFilter, search, refreshKey]);

  const closeTicketDetail = () => {
    ticketDetailSeqRef.current++;
    setActiveTicket(null);
  };

  useEffect(() => {
    if (!activeTicket && !previewUrl && !deleteConfirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewUrl) {
          setPreviewUrl(null);
        } else if (deleteConfirmOpen) {
          setDeleteConfirmOpen(false);
        } else {
          closeTicketDetail();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTicket, previewUrl, deleteConfirmOpen]);

  const handleDeleteTicket = async () => {
    if (!activeTicket || !isAdmin || deletingTicket) return;
    setDeletingTicket(true);
    try {
      const ticketNumber = activeTicket.ticketNumber;
      const res = await authFetch(`/api/tickets/${activeTicket.id}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify?.(data.error ?? 'Gagal menghapus tiket.', 'error');
        return;
      }
      setDeleteConfirmOpen(false);
      closeTicketDetail();
      setActions([]);
      setAttachments([]);
      await loadTickets();
      onNotify?.(`Tiket ${ticketNumber} berhasil dihapus beserta lampirannya.`, 'info');
    } catch {
      onNotify?.('Gagal menghapus tiket.', 'error');
    } finally {
      setDeletingTicket(false);
    }
  };

  const openTicketDetail = async (ticketId: number) => {
    const seq = ++ticketDetailSeqRef.current;
    setLoadingDetail(true);
    setUploadError(null);
    try {
      const res = await authFetch(`/api/tickets/${ticketId}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== ticketDetailSeqRef.current) return;
      if (!res.ok || !data.ticket) {
        onNotify?.(data.error ?? 'Gagal memuat detail tiket.', 'error');
        return;
      }
      setActiveTicket(data.ticket);
      setCauseDraft(data.ticket.cause ?? '');
      setStatusAfter(data.ticket.status === 'resolved' ? 'resolved' : 'in_progress');
      setActions(data.actions ?? []);
      setAttachments(data.attachments ?? []);
    } catch {
      if (seq === ticketDetailSeqRef.current) {
        onNotify?.('Gagal memuat detail tiket.', 'error');
      }
    } finally {
      if (seq === ticketDetailSeqRef.current) setLoadingDetail(false);
    }
  };

  const handleSaveCause = async () => {
    if (!activeTicket) return;
    const seq = ticketDetailSeqRef.current;
    setSavingCause(true);
    try {
      const res = await authFetch(`/api/tickets/${activeTicket.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ cause: causeDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== ticketDetailSeqRef.current) return;
      if (!res.ok || !data.ticket) {
        onNotify?.(data.error ?? 'Gagal menyimpan cause.', 'error');
        return;
      }
      setActiveTicket(data.ticket);
      await loadTickets();
      onNotify?.('Cause (penyebab gangguan) disimpan.', 'success');
    } catch {
      onNotify?.('Gagal menyimpan cause.', 'error');
    } finally {
      setSavingCause(false);
    }
  };

  const handleAddAction = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTicket || !actionNote.trim()) return;
    const seq = ticketDetailSeqRef.current;
    setAddingAction(true);
    try {
      const res = await authFetch(`/api/tickets/${activeTicket.id}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          actionNote: actionNote.trim(),
          causeUpdate: causeDraft.trim() !== activeTicket.cause ? causeDraft.trim() : undefined,
          statusAfter,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== ticketDetailSeqRef.current) return;
      if (!res.ok || !data.action) {
        onNotify?.(data.error ?? 'Gagal menambahkan tindakan.', 'error');
        return;
      }
      setActions((prev) => [...prev, data.action]);
      setActiveTicket(data.ticket);
      setActionNote('');
      await loadTickets();
      onNotify?.('Baris baru ditambahkan ke Tabel Action.', 'success');
    } catch {
      onNotify?.('Gagal menambahkan tindakan.', 'error');
    } finally {
      setAddingAction(false);
    }
  };

  const uploadFile = async (file: File) => {
    if (!activeTicket) return;
    const seq = ticketDetailSeqRef.current;
    setUploadError(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (uploadCaption.trim()) {
        formData.append('caption', uploadCaption.trim());
      }
      const res = await authFetch(`/api/tickets/${activeTicket.id}/attachments`, {
        method: 'POST',
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== ticketDetailSeqRef.current) return;
      if (!res.ok) {
        const msg = data.error ?? 'Gagal mengunggah file dokumentasi.';
        setUploadError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      setAttachments((prev) => [data.attachment, ...prev]);
      setUploadCaption('');
      await loadTickets();
      onNotify?.('Dokumentasi berhasil diunggah.', 'success');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal mengunggah dokumentasi.';
      setUploadError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadFile(file);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await uploadFile(file);
  };

  const handleDeleteAttachment = async (attachmentId: number) => {
    if (!activeTicket) return;
    try {
      const res = await authFetch(
        `/api/tickets/${activeTicket.id}/attachments/${attachmentId}`,
        { method: 'DELETE' },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify?.(data.error ?? 'Gagal menghapus lampiran.', 'error');
        return;
      }
      setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
      await loadTickets();
      onNotify?.('Lampiran dihapus.', 'info');
    } catch {
      onNotify?.('Gagal menghapus lampiran.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Borderless Flush Ticket Table Section */}
      <div>
        <div className="pb-3.5 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-0.5 p-0.5 bg-[#F8FAFC] dark:bg-[#0F141C] border border-slate-200 dark:border-white/[0.1] rounded-md">
              {[
                { id: 'all', label: 'Semua' },
                { id: 'open', label: 'Menunggu' },
                { id: 'in_progress', label: 'Ditangani' },
                { id: 'resolved', label: 'Selesai' },
              ].map((tab) => {
                const active = statusFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`relative px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="ticketStatusPill"
                        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 bg-white dark:bg-[#1A222D] rounded"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onOpenCreateModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Buat Tiket</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {locationOptions.length > 0 && (
              <select
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
                aria-label="Filter tiket berdasarkan lokasi"
                className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer max-w-44"
              >
                <option value="">Semua Lokasi</option>
                {locationOptions.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            )}

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter tiket berdasarkan jenis perangkat"
              className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer"
            >
              <option value="all">Semua Perangkat</option>
              {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nomor tiket, IP, cause..."
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 w-56 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {hasExtraFilters && (
              <button
                type="button"
                onClick={() => {
                  setLocationFilter('');
                  setCategoryFilter('all');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-[#F0F4F8] bg-slate-100 dark:bg-[#1A222D] rounded-md transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="py-6 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-10 bg-slate-100 dark:bg-white/[0.04] rounded-md animate-pulse"
              />
            ))}
          </div>
        ) : filteredTickets.length === 0 ? (
          <div className="py-14 text-center border-b border-slate-200 dark:border-white/[0.08]">
            <ClipboardList className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <h3 className="mt-3 text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
              {hasExtraFilters
                ? 'Tidak ada tiket sesuai filter lokasi/perangkat'
                : 'Belum ada tiket gangguan'}
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {hasExtraFilters
                ? 'Ubah atau reset filter lokasi dan perangkat untuk melihat tiket lainnya.'
                : 'Klik "Buat Tiket" untuk mencatat gangguan perangkat.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto smooth-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 pr-4">Nomor Tiket</th>
                  <th className="py-3 px-4">Perangkat &amp; IP</th>
                  <th className="py-3 px-4">Penyebab</th>
                  <th className="py-3 px-4">Tindakan Terbaru</th>
                  <th className="py-3 px-4">Dokumentasi</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 pl-4 text-right">Kelola</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                {filteredTickets.map((ticket) => (
                  <tr
                    key={ticket.id}
                    onClick={() => openTicketDetail(ticket.id)}
                    className="group hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                  >
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <p className="font-mono font-semibold text-[#0A589C] dark:text-[#60A5FA] tabular-nums">
                        {ticket.ticketNumber}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                        {formatDateTime(ticket.createdAt)}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                        {ticket.deviceName}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                        {ticket.deviceIp}
                      </p>
                    </td>
                    <td className="py-3 px-4 max-w-[220px]">
                      <p className="text-slate-700 dark:text-slate-300 line-clamp-2">
                        {ticket.cause || (
                          <span className="text-slate-400 dark:text-slate-500 italic">
                            Belum diisi
                          </span>
                        )}
                      </p>
                    </td>
                    <td className="py-3 px-4 max-w-[240px]">
                      <p className="text-slate-800 dark:text-slate-200 line-clamp-2">
                        {ticket.actionSummary || '-'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        {ticket.actionsCount ?? 0} tindakan
                      </p>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 tabular-nums">
                        <ImagePlus className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                        <span>{ticket.attachmentsCount ?? 0} file/foto</span>
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <TicketStatusIndicator status={ticket.status} />
                    </td>
                    <td className="py-3 pl-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openTicketDetail(ticket.id);
                        }}
                        className="px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:border-[#0A589C]/50 dark:hover:border-[#3B82F6]/50 hover:text-[#0A589C] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                      >
                        Buka &amp; + Foto
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Ticket Detail & Tabel Action Drawer */}
      <AnimatePresence>
        {activeTicket && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => closeTicketDetail()}
            className="fixed inset-0 z-50 bg-black/25 flex justify-end p-2.5"
          >
            <motion.div
              initial={{ x: '100%', opacity: 0.6 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: '100%', opacity: 0.6 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-3xl h-full rounded-2xl liquid-glass-drawer flex flex-col overflow-hidden"
            >
              {/* Drawer Header */}
              <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between gap-4 shrink-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-bold text-[#0A589C] dark:text-[#60A5FA] tabular-nums">
                      {activeTicket.ticketNumber}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{activeTicket.deviceIp}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{activeTicket.deviceName}</span>
                  </div>
                  <h3 className="text-sm font-display font-bold text-slate-900 dark:text-[#F0F4F8] mt-0.5 truncate">
                    {activeTicket.title}
                  </h3>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <TicketStatusIndicator status={activeTicket.status} />
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setDeleteConfirmOpen(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-[#DC2626] dark:text-[#E15370] bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/[0.1] border border-[#DC2626]/25 dark:border-[#BE123C]/25 rounded-md hover:bg-[#DC2626]/15 dark:hover:bg-[#BE123C]/20 transition-colors cursor-pointer"
                      title="Hapus tiket (khusus Admin)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Hapus</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => closeTicketDetail()}
                    className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                    aria-label="Tutup drawer tiket"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {loadingDetail ? (
                <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                  Memuat detail tiket...
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto smooth-scroll p-6 space-y-6">
                  {/* Cause Section */}
                  <div className="pb-6 border-b border-slate-200 dark:border-white/[0.08] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Penyebab Gangguan
                      </label>
                      <button
                        type="button"
                        onClick={handleSaveCause}
                        disabled={savingCause}
                        className="px-3 py-1 text-[11px] font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
                      >
                        {savingCause ? 'Menyimpan...' : 'Simpan'}
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={causeDraft}
                      onChange={(e) => setCauseDraft(e.target.value)}
                      placeholder="Jelaskan akar penyebab gangguan (contoh: modul SFP port 4 rusak / PLN padam)"
                      className="w-full px-3 py-2 text-xs bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-white/[0.1] rounded-md focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                  </div>

                  {/* Riwayat Tindakan */}
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Riwayat Tindakan
                      </h4>
                      <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {actions.length} tindakan
                      </span>
                    </div>

                    <div className="border-y border-slate-200 dark:border-white/[0.08] overflow-x-auto smooth-scroll">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            <th className="py-2.5 pr-3 w-10">No</th>
                            <th className="py-2.5 px-3">Tindakan</th>
                            <th className="py-2.5 px-3">Teknisi</th>
                            <th className="py-2.5 px-3">Status</th>
                            <th className="py-2.5 pl-3 text-right">Waktu</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                          {actions.length === 0 ? (
                            <tr>
                              <td
                                colSpan={5}
                                className="py-6 text-center text-slate-400 dark:text-slate-500"
                              >
                                Belum ada tindakan. Tambahkan tindakan pertama di bawah.
                              </td>
                            </tr>
                          ) : (
                            actions.map((act) => (
                              <tr
                                key={act.id}
                                className="hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors"
                              >
                                <td className="py-2.5 pr-3 font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                  {act.stepNumber}
                                </td>
                                <td className="py-2.5 px-3 text-slate-800 dark:text-slate-200">
                                  {act.actionNote}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                  {act.technicianName}
                                </td>
                                <td className="py-2.5 px-3">
                                  <TicketStatusIndicator status={act.statusAfter} />
                                </td>
                                <td className="py-2.5 pl-3 text-right text-[11px] text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                  {formatDateTime(act.createdAt)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Form Tambah Baris Tabel Action */}
                    <form onSubmit={handleAddAction} className="space-y-3 pt-1">
                      <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Tambah Tindakan
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                        <div className="sm:col-span-3">
                          <input
                            type="text"
                            required
                            value={actionNote}
                            onChange={(e) => setActionNote(e.target.value)}
                            placeholder="Tulis tindakan teknisi (misal: Ganti patch cord FO dan uji ping)"
                            className="w-full px-3 py-2 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                          />
                        </div>
                        <select
                          value={statusAfter}
                          onChange={(e) => setStatusAfter(e.target.value as TicketStatus)}
                          className="px-3 py-2 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                        >
                          <option value="open">Status: Menunggu</option>
                          <option value="in_progress">Status: Ditangani</option>
                          <option value="resolved">Status: Selesai</option>
                        </select>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={addingAction || !actionNote.trim()}
                          className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
                        >
                          {addingAction ? 'Menyimpan...' : 'Simpan Tindakan'}
                        </button>
                      </div>
                    </form>
                  </div>

                  {/* Dokumentasi / Foto Section */}
                  <div className="space-y-3 pt-6 border-t border-slate-200 dark:border-white/[0.08]">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Dokumentasi Lapangan
                        </h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          JPG, PNG, WEBP, atau PDF (maks. 5 MB)
                        </p>
                      </div>
                    </div>

                    {uploadError && (
                      <div className="p-3 rounded-md bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/[0.1] border border-[#DC2626]/25 dark:border-[#BE123C]/25 text-xs text-[#DC2626] dark:text-[#E15370]">
                        {uploadError}
                      </div>
                    )}

                    <div
                      onDragOver={handleDragOver}
                      onDragLeave={handleDragLeave}
                      onDrop={handleDrop}
                      className={`flex flex-wrap items-center gap-2.5 p-3.5 rounded-md border border-dashed transition-colors ${
                        dragActive
                          ? 'border-[#0A589C] bg-[#0A589C]/[0.06] dark:border-[#3B82F6] dark:bg-[#2563EB]/[0.08]'
                          : 'border-slate-300 dark:border-white/[0.14] bg-[#F8FAFC] dark:bg-[#0F141C]'
                      }`}
                    >
                      <input
                        type="text"
                        value={uploadCaption}
                        onChange={(e) => setUploadCaption(e.target.value)}
                        placeholder="Keterangan foto (opsional, misal: Kondisi rak sesudah dirapikan)"
                        className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-white dark:bg-[#131922] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-white/[0.1] rounded-md focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
                      />
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        onChange={handleFileSelected}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={uploading}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>
                          {uploading
                            ? 'Mengunggah...'
                            : dragActive
                              ? 'Lepaskan File di Sini'
                              : 'Tambah Foto / Dokumentasi'}
                        </span>
                      </button>
                    </div>

                    {attachments.length === 0 ? (
                      <p className="text-xs text-slate-400 dark:text-slate-500 py-2">
                        Belum ada foto atau file dokumentasi yang dilampirkan.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {attachments.map((att) => {
                          const isImage = att.mimeType.startsWith('image/');
                          return (
                            <div
                              key={att.id}
                              className="border border-slate-200 dark:border-white/[0.08] rounded-md overflow-hidden bg-white dark:bg-[#0F141C] flex flex-col hover:border-slate-300 dark:hover:border-white/[0.16] transition-colors"
                            >
                              {isImage ? (
                                <button
                                  type="button"
                                  onClick={() => setPreviewUrl(att.fileUrl)}
                                  className="block w-full h-40 bg-slate-100 dark:bg-[#0D1117] overflow-hidden cursor-pointer"
                                >
                                  <AuthedImage
                                    src={att.fileUrl}
                                    alt={att.caption || att.originalName}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover hover:scale-[1.02] transition-transform duration-200"
                                  />
                                </button>
                              ) : (
                                <AttachmentDownloadLink url={att.fileUrl} fileName={att.originalName} />
                              )}
                              <div className="p-3 flex items-start justify-between gap-2 border-t border-slate-200 dark:border-white/[0.08]">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-800 dark:text-[#F0F4F8] truncate">
                                    {att.caption || att.originalName}
                                  </p>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                                    {att.uploadedByName} · {formatFileSize(att.fileSize)}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAttachment(att.id)}
                                  className="p-1.5 text-slate-400 hover:text-[#DC2626] dark:hover:text-[#E15370] rounded-md hover:bg-[#DC2626]/10 dark:hover:bg-[#BE123C]/10 transition-colors cursor-pointer shrink-0"
                                  title="Hapus lampiran"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Ticket Confirmation Modal (Admin Only) */}
      <AnimatePresence>
        {deleteConfirmOpen && activeTicket && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => !deletingTicket && setDeleteConfirmOpen(false)}
            className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 6 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-ticket-dialog-title"
              className="w-full max-w-sm bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-lg overflow-hidden"
            >
              <div className="p-5 space-y-2.5">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-md bg-[#DC2626]/10 dark:bg-[#BE123C]/15 text-[#DC2626] dark:text-[#E15370] flex items-center justify-center shrink-0">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="delete-ticket-dialog-title"
                      className="text-sm font-display font-bold text-slate-900 dark:text-[#F0F4F8]"
                    >
                      Hapus Tiket Permanen?
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Tiket{' '}
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                        {activeTicket.ticketNumber}
                      </span>{' '}
                      ({activeTicket.title}) beserta seluruh catatan tindakan dan file lampirannya akan dihapus permanen.
                    </p>
                  </div>
                </div>
              </div>
              <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#0F141C] border-t border-slate-200 dark:border-white/[0.08] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingTicket}
                  onClick={() => setDeleteConfirmOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={deletingTicket}
                  onClick={handleDeleteTicket}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] dark:bg-[#BE123C] dark:hover:bg-[#9F1239] disabled:opacity-60 rounded-md transition-colors cursor-pointer"
                >
                  {deletingTicket ? 'Menghapus...' : 'Ya, Hapus Tiket'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* In-app Image Lightbox Preview */}
      <AnimatePresence>
        {previewUrl && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setPreviewUrl(null)}
            className="fixed inset-0 z-[60] bg-black/85 flex items-center justify-center p-6"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="relative max-w-4xl max-h-[85vh] bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.12] rounded-lg overflow-hidden"
            >
              <button
                type="button"
                onClick={() => setPreviewUrl(null)}
                className="absolute top-3 right-3 p-1.5 rounded-md bg-black/75 text-white hover:bg-black transition-colors cursor-pointer"
                aria-label="Tutup pratinjau"
              >
                <X className="w-4 h-4" />
              </button>
              <AuthedImage
                src={previewUrl}
                alt="Pratinjau Dokumentasi"
                referrerPolicy="no-referrer"
                className="max-h-[82vh] w-auto object-contain"
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
