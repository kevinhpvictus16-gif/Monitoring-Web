import {
  useEffect,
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
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  formatDateTime,
  formatFileSize,
  PRIORITY_LABELS,
  type Device,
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
    'h-24 bg-slate-50 flex items-center justify-center gap-2 text-xs font-medium text-[#0A589C] dark:text-[#60A5FA] hover:bg-slate-100 transition-colors';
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
  const [manualName, setManualName] = useState('');
  const [manualIp, setManualIp] = useState('');
  const [title, setTitle] = useState('');
  const [cause, setCause] = useState('');
  const [initialAction, setInitialAction] = useState('');
  const [priority, setPriority] = useState<TicketPriority>('high');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const devicesRef = useRef(devices);
  devicesRef.current = devices;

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
      setSelectedDeviceId(currentDevices[0] ? String(currentDevices[0].id) : '');
      setManualName('');
      setManualIp('');
      setTitle('');
      setCause('');
    }
    setInitialAction('');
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
    setSubmitting(true);
    try {
      const payload = isManual
        ? {
            deviceName: manualName,
            deviceIp: manualIp,
            title,
            cause,
            initialAction,
            priority,
          }
        : {
            deviceId: Number(selectedDeviceId),
            title,
            cause,
            initialAction,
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
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden flex flex-col"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-base font-display font-bold text-slate-900">
                  Buat Tiket Baru
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Isi detail gangguan dan perangkat terkait.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                aria-label="Tutup modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSubmit}
              className="p-6 space-y-4 overflow-y-auto smooth-scroll"
            >
              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Pilih Perangkat Terkait
                </label>
                <select
                  value={selectedDeviceId}
                  onChange={(e) => setSelectedDeviceId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {devices.map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.name} ({d.ipAddress})
                    </option>
                  ))}
                  <option value="manual">Input Perangkat Manual...</option>
                </select>
              </div>

              {isManual && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Nama Perangkat
                    </label>
                    <input
                      type="text"
                      required
                      value={manualName}
                      onChange={(e) => setManualName(e.target.value)}
                      placeholder="Switch Ruang Rapat"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      IP Perangkat
                    </label>
                    <input
                      type="text"
                      required
                      value={manualIp}
                      onChange={(e) => setManualIp(e.target.value)}
                      placeholder="10.10.2.50"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Judul Keluhan / Gangguan
                  </label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Contoh: Koneksi Switch Lt. 2 terputus"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Prioritas
                  </label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as TicketPriority)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {Object.entries(PRIORITY_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Penyebab Awal
                </label>
                <textarea
                  rows={2}
                  value={cause}
                  onChange={(e) => setCause(e.target.value)}
                  placeholder="Contoh: Kabel UTP uplink longgar / adaptor PoE rusak"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Tindakan Awal (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={initialAction}
                  onChange={(e) => setInitialAction(e.target.value)}
                  placeholder="Contoh: Teknisi menuju lokasi untuk pengecekan fisik"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2.5">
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
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer"
                >
                  {submitting ? 'Membuat Tiket...' : 'Simpan Tiket'}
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
  devices: _devices,
  userRole = 'technician',
  refreshKey = 0,
  onOpenCreateModal,
  onNotify,
}: TicketsViewProps) {
  const isAdmin = userRole === 'admin';
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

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
      {/* Main Ticket Table Card */}
      <div className="bg-white border border-[#E2E8F0] shadow-xs rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {[
                { id: 'all', label: 'Semua' },
                { id: 'open', label: 'Terbuka' },
                { id: 'in_progress', label: 'Ditangani' },
                { id: 'resolved', label: 'Selesai' },
              ].map((tab) => {
                const active = statusFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`relative px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      active ? 'text-[#0A589C] dark:text-white font-semibold' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="ticketStatusPill"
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
            <button
              type="button"
              onClick={onOpenCreateModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] shadow-xs active:scale-[0.98] rounded-lg transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Buat Tiket</span>
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nomor tiket, IP, cause..."
              className="pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded-lg w-60 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6] transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Hapus pencarian"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : tickets.length === 0 ? (
          <div className="p-12 text-center">
            <ClipboardList className="w-9 h-9 text-slate-300 mx-auto" />
            <h3 className="mt-3 text-sm font-display font-semibold text-slate-900">
              Belum ada tiket gangguan
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Klik "Buat Tiket Baru" untuk mencatat gangguan perangkat.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto smooth-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                  <th className="py-3 px-4">Nomor Tiket</th>
                  <th className="py-3 px-4">Perangkat & IP</th>
                  <th className="py-3 px-4">Penyebab</th>
                  <th className="py-3 px-4">Tindakan Terbaru</th>
                  <th className="py-3 px-4">Dokumentasi</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Kelola</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {tickets.map((ticket) => (
                  <tr
                    key={ticket.id}
                    onClick={() => openTicketDetail(ticket.id)}
                    className="hover:bg-[#EFF6FF]/75 dark:hover:bg-[#182840] transition-colors cursor-pointer"
                  >
                    <td className="py-3 px-4 whitespace-nowrap">
                      <p className="font-mono font-semibold text-[#0A589C] dark:text-[#60A5FA] tabular-nums">
                        {ticket.ticketNumber}
                      </p>
                      <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                        {formatDateTime(ticket.createdAt)}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900">{ticket.deviceName}</p>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {ticket.deviceIp}
                      </p>
                    </td>
                    <td className="py-3 px-4 max-w-[220px]">
                      <p className="text-slate-700 line-clamp-2">
                        {ticket.cause || (
                          <span className="text-slate-400 italic">Belum diisi</span>
                        )}
                      </p>
                    </td>
                    <td className="py-3 px-4 max-w-[240px]">
                      <p className="text-slate-800 line-clamp-2">
                        {ticket.actionSummary || '-'}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                        {ticket.actionsCount ?? 0} tindakan
                      </p>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-slate-700 tabular-nums">
                        <ImagePlus className="w-3.5 h-3.5 text-slate-400" />
                        <span>{ticket.attachmentsCount ?? 0} file/foto</span>
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <TicketStatusIndicator status={ticket.status} />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openTicketDetail(ticket.id);
                        }}
                        className="px-3 py-1.5 text-[11px] font-semibold text-[#0A589C] bg-[#FEF9E7] border border-[#E5980A]/65 rounded-md hover:bg-[#FDF1C4] dark:text-[#F2B705] dark:bg-[#262011] dark:border-[#8A6212] dark:hover:bg-[#332A15] active:scale-[0.97] transition-all cursor-pointer"
                      >
                        Buka & + Foto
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
            transition={{ duration: 0.18 }}
            onClick={() => closeTicketDetail()}
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex justify-end"
          >
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-3xl bg-white h-full border-l border-slate-200 shadow-2xl flex flex-col overflow-hidden"
            >
              {/* Drawer Header */}
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-bold text-[#0A589C] dark:text-[#60A5FA]">
                      {activeTicket.ticketNumber}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{activeTicket.deviceIp}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{activeTicket.deviceName}</span>
                  </div>
                  <h3 className="text-base font-display font-bold text-slate-900 mt-0.5 truncate">
                    {activeTicket.title}
                  </h3>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <TicketStatusIndicator status={activeTicket.status} />
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setDeleteConfirmOpen(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-red-600 dark:text-red-400 bg-red-50/70 dark:bg-red-500/10 border border-red-200/80 dark:border-red-500/25 rounded-lg hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors cursor-pointer"
                      title="Hapus tiket (khusus Admin)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Hapus</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => closeTicketDetail()}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                    aria-label="Tutup drawer tiket"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {loadingDetail ? (
                <div className="p-6 text-xs text-slate-500">Memuat detail tiket...</div>
              ) : (
                <div className="flex-1 overflow-y-auto smooth-scroll p-6 space-y-6">
                  {/* Cause Section */}
                  <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-900">
                        Penyebab Gangguan
                      </label>
                      <button
                        type="button"
                        onClick={handleSaveCause}
                        disabled={savingCause}
                        className="px-3 py-1 text-[11px] font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] rounded-md transition-all cursor-pointer"
                      >
                        {savingCause ? 'Menyimpan...' : 'Simpan'}
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={causeDraft}
                      onChange={(e) => setCauseDraft(e.target.value)}
                      placeholder="Jelaskan akar penyebab gangguan (contoh: modul SFP port 4 rusak / PLN padam)"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6] transition-colors"
                    />
                  </div>

                  {/* Riwayat Tindakan */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-display font-bold text-slate-900">
                        Riwayat Tindakan
                      </h4>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {actions.length} tindakan
                      </span>
                    </div>

                    <div className="border border-slate-200 rounded-xl overflow-x-auto smooth-scroll">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                            <th className="py-2.5 px-3 w-10">No</th>
                            <th className="py-2.5 px-3">Tindakan</th>
                            <th className="py-2.5 px-3">Teknisi</th>
                            <th className="py-2.5 px-3">Status</th>
                            <th className="py-2.5 px-3">Waktu</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 text-xs">
                          {actions.length === 0 ? (
                            <tr>
                              <td
                                colSpan={5}
                                className="py-6 text-center text-slate-400"
                              >
                                Belum ada tindakan. Tambahkan tindakan pertama di bawah.
                              </td>
                            </tr>
                          ) : (
                            actions.map((act) => (
                              <tr key={act.id} className="hover:bg-slate-50/60 transition-colors">
                                <td className="py-2.5 px-3 font-mono text-slate-500 tabular-nums">
                                  {act.stepNumber}
                                </td>
                                <td className="py-2.5 px-3 text-slate-800">
                                  {act.actionNote}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                                  {act.technicianName}
                                </td>
                                <td className="py-2.5 px-3">
                                  <TicketStatusIndicator status={act.statusAfter} />
                                </td>
                                <td className="py-2.5 px-3 text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                                  {formatDateTime(act.createdAt)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Form Tambah Baris Tabel Action */}
                    <form
                      onSubmit={handleAddAction}
                      className="p-4 rounded-xl border border-slate-200 bg-white space-y-3"
                    >
                      <p className="text-xs font-semibold text-slate-800">
                        Tambah Tindakan
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                        <div className="sm:col-span-3">
                          <input
                            type="text"
                            required
                            value={actionNote}
                            onChange={(e) => setActionNote(e.target.value)}
                            placeholder="Tulis tindakan teknisi (misal: Ganti patch cord FO dan uji ping)"
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                          />
                        </div>
                        <select
                          value={statusAfter}
                          onChange={(e) => setStatusAfter(e.target.value as TicketStatus)}
                          className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="open">Status: Terbuka</option>
                          <option value="in_progress">Status: Ditangani</option>
                          <option value="resolved">Status: Selesai</option>
                        </select>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={addingAction || !actionNote.trim()}
                          className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] disabled:opacity-50 rounded-lg transition-all cursor-pointer"
                        >
                          {addingAction ? 'Menyimpan...' : 'Simpan Tindakan'}
                        </button>
                      </div>
                    </form>
                  </div>

                  {/* Dokumentasi / Foto Section */}
                  <div className="space-y-3 pt-2 border-t border-slate-200">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h4 className="text-sm font-display font-bold text-slate-900">
                          Dokumentasi Lapangan
                        </h4>
                        <p className="text-xs text-slate-500">
                          JPG, PNG, WEBP, atau PDF (maks. 5 MB)
                        </p>
                      </div>
                    </div>

                    {uploadError && (
                      <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                        {uploadError}
                      </div>
                    )}

                    <div
                      onDragOver={handleDragOver}
                      onDragLeave={handleDragLeave}
                      onDrop={handleDrop}
                      className={`flex flex-wrap items-center gap-2.5 p-3.5 rounded-xl border border-dashed transition-colors ${
                        dragActive
                          ? 'border-[#1B6B3A] bg-[#EDF7F1] dark:border-[#276E4A] dark:bg-[#112B20]'
                          : 'border-slate-300 bg-slate-50/70'
                      }`}
                    >
                      <input
                        type="text"
                        value={uploadCaption}
                        onChange={(e) => setUploadCaption(e.target.value)}
                        placeholder="Keterangan foto (opsional, misal: Kondisi rak sesudah dirapikan)"
                        className="flex-1 min-w-[200px] px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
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
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer whitespace-nowrap"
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
                      <p className="text-xs text-slate-400 py-2">
                        Belum ada foto atau file dokumentasi yang dilampirkan.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {attachments.map((att) => {
                          const isImage = att.mimeType.startsWith('image/');
                          return (
                            <div
                              key={att.id}
                              className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col hover:border-slate-300 transition-colors"
                            >
                              {isImage ? (
                                <button
                                  type="button"
                                  onClick={() => setPreviewUrl(att.fileUrl)}
                                  className="block w-full h-40 bg-slate-100 overflow-hidden cursor-pointer"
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
                              <div className="p-3 flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-800 truncate">
                                    {att.caption || att.originalName}
                                  </p>
                                  <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                                    {att.uploadedByName} · {formatFileSize(att.fileSize)}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAttachment(att.id)}
                                  className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors cursor-pointer shrink-0"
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
            className="fixed inset-0 z-[60] bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-ticket-dialog-title"
              className="w-full max-w-sm bg-white dark:bg-[#132033] border border-slate-200 dark:border-[#1E2F47] rounded-xl shadow-xl overflow-hidden"
            >
              <div className="p-5 space-y-2.5">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-lg bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="delete-ticket-dialog-title"
                      className="text-sm font-display font-bold text-slate-900 dark:text-slate-50"
                    >
                      Hapus Tiket Permanen?
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Tiket{' '}
                      <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                        {activeTicket.ticketNumber}
                      </span>{' '}
                      ({activeTicket.title}) beserta seluruh catatan tindakan dan file lampirannya akan dihapus permanen.
                    </p>
                  </div>
                </div>
              </div>
              <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#0D1A2B] border-t border-slate-200 dark:border-[#1E2F47] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deletingTicket}
                  onClick={() => setDeleteConfirmOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#182840] border border-slate-200 dark:border-[#1E2F47] rounded-lg hover:bg-slate-100 dark:hover:bg-[#1E314D] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={deletingTicket}
                  onClick={handleDeleteTicket}
                  className="px-3.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer"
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
            className="fixed inset-0 z-[60] bg-slate-950/80 backdrop-blur-[2px] flex items-center justify-center p-6"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="relative max-w-4xl max-h-[85vh] bg-white rounded-xl overflow-hidden shadow-2xl"
            >
              <button
                type="button"
                onClick={() => setPreviewUrl(null)}
                className="absolute top-3 right-3 p-2 rounded-full bg-slate-900/70 text-white hover:bg-slate-900 transition-colors cursor-pointer"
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
