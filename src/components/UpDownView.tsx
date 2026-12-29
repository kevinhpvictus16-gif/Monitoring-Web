import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  CATEGORY_LABELS,
  formatDurationCompact,
  formatIsoDateTimeWib,
  type Device,
  type DeviceCategory,
  type UpDownEventItem,
  type UpDownEventType,
  type UpDownEventsResponse,
} from '../types/monitoring';

type UpDownSortBy = 'host' | 'deviceName' | 'occurredAt' | 'eventType';
type TimePresetKey = 'all' | '1h' | '6h' | '24h' | 'today' | 'yesterday' | '7d' | '30d' | 'custom';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function toWibDateTimeLocal(ms: number): string {
  const d = new Date(ms + WIB_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function toWibDateOnly(ms: number): string {
  const d = new Date(ms + WIB_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function formatRangeBadgeLabel(fromParam: string, toParam: string): string {
  const fmt = (raw: string, fallbackTime: string) => {
    if (!raw) return null;
    const hasTime = raw.includes('T');
    const dt = new Date(
      hasTime ? `${raw}:00+07:00` : `${raw}T${fallbackTime}:00+07:00`,
    );
    if (Number.isNaN(dt.getTime())) return raw;
    return dt.toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };
  const a = fmt(fromParam, '00:00');
  const b = fmt(toParam, '23:59');
  if (a && b) return `${a} s/d ${b} WIB`;
  if (a) return `Sejak ${a} WIB`;
  if (b) return `Hingga ${b} WIB`;
  return 'Semua waktu';
}

const TIME_PRESETS: Array<{ id: Exclude<TimePresetKey, 'custom'>; label: string }> = [
  { id: 'all', label: 'Semua' },
  { id: '1h', label: '1 Jam' },
  { id: '6h', label: '6 Jam' },
  { id: '24h', label: '24 Jam' },
  { id: 'today', label: 'Hari Ini' },
  { id: 'yesterday', label: 'Kemarin' },
  { id: '7d', label: '7 Hari' },
  { id: '30d', label: '30 Hari' },
];

interface UpDownViewProps {
  devices: Device[];
  refreshKey: number;
  onInspectDevice?: (device: Device) => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function getPageNumbers(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);

  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p++) {
    pages.push(p);
  }
  if (end < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

function getEventMeta(eventType: UpDownEventType): { label: string; textClass: string } {
  switch (eventType) {
    case 'DOWN':
      return { label: 'DOWN', textClass: 'text-[#DC2626] dark:text-[#E15370]' };
    case 'SNMP_DOWN':
      return { label: 'SNMP DOWN', textClass: 'text-[#D97706] dark:text-[#D9822B]' };
    case 'SNMP_UP':
      return { label: 'SNMP UP', textClass: 'text-[#0A589C] dark:text-[#60A5FA]' };
    default:
      return { label: 'UP', textClass: 'text-[#16A34A] dark:text-[#2DD4BF]' };
  }
}

function formatEventDuration(event: UpDownEventItem, nowMs: number): string {
  if (event.eventType === 'UP' && event.durationSeconds !== null) {
    return `Pulih setelah ${formatDurationCompact(event.durationSeconds)}`;
  }
  if (event.eventType === 'SNMP_UP' && event.durationSeconds !== null) {
    return `SNMP pulih setelah ${formatDurationCompact(event.durationSeconds)}`;
  }
  const ongoing =
    (event.eventType === 'DOWN' && event.isOngoingDown) ||
    (event.eventType === 'SNMP_DOWN' && event.isOngoingSnmpDown);
  if (ongoing) {
    const startMs = new Date(event.occurredAt).getTime();
    if (Number.isFinite(startMs)) {
      const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
      return `Berlangsung ${formatDurationCompact(elapsedSec)}`;
    }
    return event.eventType === 'SNMP_DOWN' ? 'Masih SNMP down' : 'Masih down';
  }
  return '-';
}

export function UpDownView({
  devices,
  refreshKey,
  onInspectDevice,
  onNotify,
}: UpDownViewProps) {
  // Unified date & time draft inputs (YYYY-MM-DDTHH:mm WIB)
  const [activePreset, setActivePreset] = useState<TimePresetKey>('all');
  const [draftFromDateTime, setDraftFromDateTime] = useState('');
  const [draftToDateTime, setDraftToDateTime] = useState('');

  // Applied filters (fromDate / toDate accept YYYY-MM-DD or YYYY-MM-DDTHH:mm WIB)
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | DeviceCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | UpDownEventType>('all');

  // Table toolbar state
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [pageSize, setPageSize] = useState<number>(10);
  const [page, setPage] = useState<number>(1);
  const [sortBy, setSortBy] = useState<UpDownSortBy>('occurredAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Data state
  const [data, setData] = useState<UpDownEventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copiedDone, setCopiedDone] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const abortRef = useRef<AbortController | null>(null);
  const tableCardRef = useRef<HTMLDivElement | null>(null);
  // Mirror of `data` so silent background refreshes can tell whether a
  // previous page of rows exists and should stay visible on transient errors.
  const dataRef = useRef<UpDownEventsResponse | null>(null);

  const deviceById = useMemo(() => {
    const map = new Map<number, Device>();
    for (const dev of devices) {
      map.set(dev.id, dev);
    }
    return map;
  }, [devices]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const ticker = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(ticker);
  }, []);

  const buildQueryParams = useCallback(
    (override?: { exportAll?: boolean; page?: number; pageSize?: number }) => {
      const params = new URLSearchParams({
        page: String(override?.page ?? page),
        pageSize: String(override?.pageSize ?? pageSize),
        sortBy,
        sortDir,
      });
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (override?.exportAll) params.set('exportAll', '1');
      return params;
    },
    [
      page,
      pageSize,
      sortBy,
      sortDir,
      fromDate,
      toDate,
      categoryFilter,
      statusFilter,
      debouncedSearch,
    ],
  );

  const loadEvents = useCallback(
    async (silent = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (!silent) {
        setLoading(true);
        setError(null);
      }

      try {
        const params = buildQueryParams();
        const res = await authFetch(`/api/updown-events?${params.toString()}`, {
          signal: controller.signal,
        });
        const payload = await res.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!res.ok) {
          // A failed silent refresh must not hide rows already on screen.
          if (!silent || !dataRef.current) {
            setError(payload.error ?? 'Gagal memuat riwayat event UP/Down.');
          }
          return;
        }
        setError(null);
        dataRef.current = payload as UpDownEventsResponse;
        setData(payload as UpDownEventsResponse);
        // Clamp the active page when the result set shrinks (e.g. after a
        // silent refresh or data deletion) so the table never goes empty.
        const totalPages = Math.max(
          1,
          Number((payload as UpDownEventsResponse)?.pagination?.totalPages) || 1,
        );
        setPage((p) => (p > totalPages ? totalPages : p));
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (!silent || !dataRef.current) {
          setError('Gagal terhubung ke server saat memuat riwayat UP/Down.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [buildQueryParams],
  );

  useEffect(() => {
    loadEvents(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadEvents]);

  // Only refetch when the parent signals a new poll cycle. Depending on
  // `loadEvents` alone would refetch again on every filter/page change,
  // duplicating the effect above.
  const seenRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === seenRefreshKeyRef.current) return;
    seenRefreshKeyRef.current = refreshKey;
    loadEvents(true);
  }, [refreshKey, loadEvents]);

  const applyPreset = (preset: Exclude<TimePresetKey, 'custom'>) => {
    setActivePreset(preset);
    if (preset === 'all') {
      setDraftFromDateTime('');
      setDraftToDateTime('');
      setFromDate('');
      setToDate('');
      setPage(1);
      return;
    }

    const now = Date.now();
    let nextFrom = '';
    let nextTo = '';

    if (preset === '1h') {
      nextFrom = toWibDateTimeLocal(now - 60 * 60 * 1000);
      nextTo = toWibDateTimeLocal(now);
    } else if (preset === '6h') {
      nextFrom = toWibDateTimeLocal(now - 6 * 60 * 60 * 1000);
      nextTo = toWibDateTimeLocal(now);
    } else if (preset === '24h') {
      nextFrom = toWibDateTimeLocal(now - 24 * 60 * 60 * 1000);
      nextTo = toWibDateTimeLocal(now);
    } else if (preset === 'today') {
      const todayDate = toWibDateOnly(now);
      nextFrom = `${todayDate}T00:00`;
      nextTo = toWibDateTimeLocal(now);
    } else if (preset === 'yesterday') {
      const yesterdayDate = toWibDateOnly(now - 24 * 60 * 60 * 1000);
      nextFrom = `${yesterdayDate}T00:00`;
      nextTo = `${yesterdayDate}T23:59`;
    } else if (preset === '7d') {
      nextFrom = toWibDateTimeLocal(now - 7 * 24 * 60 * 60 * 1000);
      nextTo = toWibDateTimeLocal(now);
    } else if (preset === '30d') {
      const startDate = toWibDateOnly(now - 30 * 24 * 60 * 60 * 1000);
      nextFrom = `${startDate}T00:00`;
      nextTo = toWibDateTimeLocal(now);
    }

    setDraftFromDateTime(nextFrom);
    setDraftToDateTime(nextTo);
    setFromDate(nextFrom);
    setToDate(nextTo);
    setPage(1);
  };

  const applyCustomDateRange = (nextFromRaw: string, nextToRaw: string) => {
    const nextFrom = nextFromRaw.trim();
    const nextTo = nextToRaw.trim();

    if (nextFrom && nextTo) {
      const fromCheck = new Date(
        nextFrom.includes('T') ? `${nextFrom}:00+07:00` : `${nextFrom}T00:00:00+07:00`,
      ).getTime();
      const toCheck = new Date(
        nextTo.includes('T') ? `${nextTo}:59+07:00` : `${nextTo}T23:59:59+07:00`,
      ).getTime();
      if (Number.isFinite(fromCheck) && Number.isFinite(toCheck) && fromCheck > toCheck) {
        onNotify?.('Waktu awal tidak boleh lebih besar dari waktu akhir.', 'error');
        return;
      }
    }

    setActivePreset(nextFrom || nextTo ? 'custom' : 'all');
    setFromDate(nextFrom);
    setToDate(nextTo);
    setPage(1);
  };

  const handleSubmitFilters = (e: FormEvent) => {
    e.preventDefault();
    applyCustomDateRange(draftFromDateTime, draftToDateTime);
  };

  const handleSetToNow = () => {
    const nowLocal = toWibDateTimeLocal(Date.now());
    setDraftToDateTime(nowLocal);
    setActivePreset('custom');
    applyCustomDateRange(draftFromDateTime, nowLocal);
  };

  const handleResetFilters = () => {
    setActivePreset('all');
    setDraftFromDateTime('');
    setDraftToDateTime('');
    setFromDate('');
    setToDate('');
    setCategoryFilter('all');
    setStatusFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setPage(1);
  };

  const toggleSort = (key: UpDownSortBy) => {
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(key === 'occurredAt' ? 'desc' : 'asc');
    }
    setPage(1);
  };

  const renderSortIcon = (key: UpDownSortBy) => {
    if (sortBy !== key) {
      return <ArrowUpDown className="w-3 h-3 text-slate-400 dark:text-slate-500" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    );
  };

  // Walk every filtered page so Copy/CSV export is complete, not silently
  // truncated at the first page (or at a server-side export cap).
  const fetchAllFilteredRows = async (): Promise<UpDownEventItem[] | null> => {
    try {
      const rows: UpDownEventItem[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const params = buildQueryParams({ page: currentPage, pageSize: 100 });
        const res = await authFetch(`/api/updown-events?${params.toString()}`);
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(payload.events)) {
          onNotify?.(payload.error ?? 'Gagal mengambil data ekspor UP/Down.', 'error');
          return null;
        }
        if (payload.events.length === 0) break;
        rows.push(...(payload.events as UpDownEventItem[]));
        totalPages = payload.pagination?.totalPages ?? currentPage;
        currentPage += 1;
      } while (currentPage <= totalPages);
      return rows;
    } catch {
      onNotify?.('Gagal terhubung ke server untuk mengekspor data.', 'error');
      return null;
    }
  };

  const handleCopyTable = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const rows = await fetchAllFilteredRows();
      if (!rows || rows.length === 0) {
        if (rows) onNotify?.('Tidak ada data untuk disalin.', 'info');
        return;
      }
      const header = ['HOST', 'NAME', 'LOKASI', 'DATE/TIME', 'UP/DOWN', 'DURASI'].join('\t');
      const lines = rows.map((ev) =>
        [
          ev.host,
          ev.deviceName,
          ev.location || '-',
          formatIsoDateTimeWib(ev.occurredAt),
          ev.eventType,
          formatEventDuration(ev, Date.now()),
        ].join('\t'),
      );
      await navigator.clipboard.writeText([header, ...lines].join('\n'));
      setCopiedDone(true);
      onNotify?.(`${rows.length} baris laporan UP/Down disalin ke clipboard.`, 'success');
      setTimeout(() => setCopiedDone(false), 1800);
    } catch {
      onNotify?.('Gagal menyalin laporan ke clipboard.', 'error');
    } finally {
      setCopying(false);
    }
  };

  const handleExportCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    try {
      const rows = await fetchAllFilteredRows();
      if (!rows || rows.length === 0) {
        if (rows) onNotify?.('Tidak ada data untuk diekspor ke CSV.', 'info');
        return;
      }
      const header = ['HOST', 'NAME', 'LOKASI', 'DATE/TIME', 'UP/DOWN', 'DURASI'];
      const csvRows = [
        header.map(escapeCsvCell).join(','),
        ...rows.map((ev) =>
          [
            ev.host,
            ev.deviceName,
            ev.location || '-',
            formatIsoDateTimeWib(ev.occurredAt),
            ev.eventType,
            formatEventDuration(ev, Date.now()),
          ]
            .map(escapeCsvCell)
            .join(','),
        ),
      ];
      const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], {
        type: 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const todayStamp = formatIsoDateTimeWib(new Date().toISOString())
        .slice(0, 10)
        .replace(/-/g, '');
      link.href = url;
      link.download = `sixtysnet-updown-report-${todayStamp}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      onNotify?.(`Berhasil mengekspor ${rows.length} event ke CSV.`, 'success');
    } finally {
      setExportingCsv(false);
    }
  };

  const handlePageNav = (nextPage: number) => {
    setPage(nextPage);
    tableCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const events = data?.events ?? [];
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize,
    total: 0,
    totalPages: 1,
  };
  const summary = data?.summary ?? {
    totalEvents: 0,
    upCount: 0,
    downCount: 0,
    activeDownCount: 0,
    snmpUpCount: 0,
    snmpDownCount: 0,
    activeSnmpDownCount: 0,
  };

  const hasActiveFilters =
    Boolean(fromDate) ||
    Boolean(toDate) ||
    categoryFilter !== 'all' ||
    statusFilter !== 'all' ||
    Boolean(debouncedSearch);

  const hasPendingDateChanges =
    draftFromDateTime.trim() !== fromDate || draftToDateTime.trim() !== toDate;
  const isFromActive = Boolean(draftFromDateTime.trim());
  const isToActive = Boolean(draftToDateTime.trim());
  const isCategoryActive = categoryFilter !== 'all';
  const isStatusActive = statusFilter !== 'all';

  const activeFieldClass =
    'border-[#0A589C]/50 dark:border-[#3B82F6]/60 bg-[#0A589C]/[0.06]! dark:bg-[#2563EB]/[0.14]! text-[#0A589C]! dark:text-[#93C5FD]!';
  const idleFieldClass =
    'border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#0F141C] text-slate-800 dark:text-[#F0F4F8]';

  const startEntry =
    pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1;
  const endEntry = Math.min(
    pagination.total,
    pagination.page * pagination.pageSize,
  );
  const pageNumbers = getPageNumbers(pagination.page, pagination.totalPages);

  return (
    <div className="space-y-6">
      {/* Flat Hairline KPI Summary Strip (Zero Cards, Zero Gradients) */}
      <section
        aria-label="Ringkasan status UP/Down"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 border-b border-slate-200 dark:border-white/[0.08] pb-5 gap-y-4 sm:gap-y-0 sm:divide-x divide-slate-200 dark:divide-white/[0.08]"
      >
        {[
          {
            id: 'active-down',
            label: 'Down Aktif',
            value: summary.activeDownCount,
            filterTarget: 'DOWN' as const,
            tone: summary.activeDownCount > 0 ? ('danger' as const) : ('healthy' as const),
            pulse: summary.activeDownCount > 0,
            icon: null as 'down' | 'up' | null,
          },
          {
            id: 'active-snmp',
            label: 'SNMP Down Aktif',
            value: summary.activeSnmpDownCount,
            filterTarget: 'SNMP_DOWN' as const,
            tone: summary.activeSnmpDownCount > 0 ? ('warning' as const) : ('neutral' as const),
            pulse: summary.activeSnmpDownCount > 0,
            icon: null as 'down' | 'up' | null,
          },
          {
            id: 'total-events',
            label: 'Total Event',
            value: summary.totalEvents,
            filterTarget: 'all' as const,
            tone: 'info' as const,
            pulse: false,
            icon: null as 'down' | 'up' | null,
          },
          {
            id: 'count-down',
            label: 'Riwayat DOWN',
            value: summary.downCount,
            filterTarget: 'DOWN' as const,
            tone: 'danger' as const,
            pulse: false,
            icon: 'down' as const,
          },
          {
            id: 'count-up',
            label: 'Riwayat UP',
            value: summary.upCount,
            filterTarget: 'UP' as const,
            tone: 'healthy' as const,
            pulse: false,
            icon: 'up' as const,
          },
        ].map((card, idx) => {
          const isSelected =
            card.id !== 'active-down' &&
            ((card.filterTarget === 'all' && statusFilter === 'all') ||
              (card.filterTarget !== 'all' && statusFilter === card.filterTarget));

          const dotClass =
            card.tone === 'danger'
              ? 'bg-[#DC2626] dark:bg-[#BE123C]'
              : card.tone === 'warning'
                ? 'bg-[#D97706] dark:bg-[#C26D1F]'
                : card.tone === 'healthy'
                  ? 'bg-[#16A34A] dark:bg-[#0D9488]'
                  : card.tone === 'info'
                    ? 'bg-[#0A589C] dark:bg-[#2563EB]'
                    : 'bg-slate-400 dark:bg-slate-500';

          const valueClass =
            card.tone === 'danger'
              ? 'text-[#DC2626] dark:text-[#E15370]'
              : card.tone === 'warning'
                ? 'text-[#D97706] dark:text-[#D9822B]'
                : card.tone === 'healthy'
                  ? 'text-[#16A34A] dark:text-[#2DD4BF]'
                  : 'text-slate-900 dark:text-[#F0F4F8]';

          return (
            <button
              key={card.id}
              type="button"
              onClick={() => {
                setStatusFilter((prev) =>
                  card.filterTarget === 'all'
                    ? 'all'
                    : prev === card.filterTarget
                      ? 'all'
                      : card.filterTarget,
                );
                setPage(1);
              }}
              aria-pressed={isSelected}
              className={`relative py-1.5 text-left transition-colors cursor-pointer ${
                idx === 0 ? 'pr-4' : 'sm:px-4'
              } ${
                isSelected && card.filterTarget !== 'all'
                  ? 'bg-[#0A589C]/[0.07] dark:bg-[#2563EB]/[0.08] rounded-md'
                  : 'hover:bg-slate-50 dark:hover:bg-white/[0.03] rounded-md'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {card.icon === 'down' ? (
                  <ArrowDown className="w-3 h-3 text-[#DC2626] dark:text-[#E15370] shrink-0" aria-hidden="true" />
                ) : card.icon === 'up' ? (
                  <ArrowUp className="w-3 h-3 text-[#16A34A] dark:text-[#2DD4BF] shrink-0" aria-hidden="true" />
                ) : (
                  <span className="relative flex h-1.5 w-1.5 shrink-0" aria-hidden="true">
                    {card.pulse && (
                      <span
                        className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-60 ${dotClass}`}
                      />
                    )}
                    <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${dotClass}`} />
                  </span>
                )}
                <span className="text-[11px] font-medium uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400 truncate">
                  {card.label}
                </span>
              </div>
              <p className={`mt-1.5 text-2xl font-display font-bold font-mono tabular-nums leading-none ${valueClass}`}>
                {card.value.toLocaleString('id-ID')}
              </p>
            </button>
          );
        })}
      </section>

      {/* Flat Borderless Date/Time, Device Category & Status Filter Section */}
      <form
        onSubmit={handleSubmitFilters}
        className="pb-5 border-b border-slate-200 dark:border-white/[0.08] space-y-3.5"
      >
        {/* Row 1: 1-Click Quick Time Presets + Active Range Readout & Reset */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap items-center gap-0.5 p-0.5 rounded-md bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08]"
            role="group"
            aria-label="Preset rentang waktu cepat"
          >
            {TIME_PRESETS.map((preset) => {
              const active = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  aria-pressed={active}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-white dark:bg-[#1A222D] text-[#0A589C] dark:text-[#60A5FA] border border-slate-200 dark:border-white/[0.1] font-semibold'
                      : 'border border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            {activePreset === 'custom' && (
              <span className="px-2.5 py-1 text-[11px] font-semibold rounded bg-white dark:bg-[#1A222D] text-[#0A589C] dark:text-[#60A5FA] border border-slate-200 dark:border-white/[0.1] whitespace-nowrap">
                Kustom
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {formatRangeBadgeLabel(fromDate, toDate)}
            </span>

            {(hasActiveFilters || draftFromDateTime || draftToDateTime) && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="min-h-[30px] inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                title="Reset semua filter"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Unified Date-Time (WIB) + Perangkat + Status + Apply */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
          {/* Dari (Tanggal & Jam WIB dalam 1 input) */}
          <div className="lg:col-span-3">
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="updown-from-datetime"
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400"
              >
                <Calendar className="w-3 h-3" aria-hidden="true" />
                <span>Dari (WIB)</span>
              </label>
              {draftFromDateTime && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftFromDateTime('');
                    applyCustomDateRange('', draftToDateTime);
                  }}
                  className="text-[10.5px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  Hapus
                </button>
              )}
            </div>
            <input
              id="updown-from-datetime"
              type="datetime-local"
              value={draftFromDateTime}
              onChange={(e) => {
                setDraftFromDateTime(e.target.value);
                setActivePreset('custom');
              }}
              className={`w-full min-h-[36px] px-2.5 py-1.5 text-xs font-mono tabular-nums border rounded-md focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors ${
                isFromActive ? activeFieldClass : idleFieldClass
              }`}
            />
          </div>

          {/* Sampai (Tanggal & Jam WIB dalam 1 input + shortcut Sekarang) */}
          <div className="lg:col-span-3">
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="updown-to-datetime"
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400"
              >
                <Calendar className="w-3 h-3" aria-hidden="true" />
                <span>Sampai (WIB)</span>
              </label>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleSetToNow}
                  className="text-[10.5px] font-medium text-[#0A589C] hover:underline dark:text-[#60A5FA] cursor-pointer"
                >
                  Sekarang
                </button>
                {draftToDateTime && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftToDateTime('');
                      applyCustomDateRange(draftFromDateTime, '');
                    }}
                    className="text-[10.5px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    Hapus
                  </button>
                )}
              </div>
            </div>
            <input
              id="updown-to-datetime"
              type="datetime-local"
              value={draftToDateTime}
              onChange={(e) => {
                setDraftToDateTime(e.target.value);
                setActivePreset('custom');
              }}
              className={`w-full min-h-[36px] px-2.5 py-1.5 text-xs font-mono tabular-nums border rounded-md focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors ${
                isToActive ? activeFieldClass : idleFieldClass
              }`}
            />
          </div>

          {/* Filter Kategori Perangkat */}
          <div className="lg:col-span-2">
            <label
              htmlFor="updown-category-filter"
              className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5"
            >
              Perangkat
            </label>
            <select
              id="updown-category-filter"
              aria-label="Filter kategori perangkat"
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as 'all' | DeviceCategory);
                setPage(1);
              }}
              className={`w-full min-h-[36px] px-2.5 py-1.5 text-xs border rounded-md cursor-pointer focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors ${
                isCategoryActive
                  ? `${activeFieldClass} font-semibold`
                  : `${idleFieldClass} font-medium`
              }`}
            >
              <option value="all">Semua Perangkat</option>
              {(Object.entries(CATEGORY_LABELS) as [DeviceCategory, string][]).map(
                ([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </div>

          {/* Filter Status Event */}
          <div className="lg:col-span-2">
            <label
              htmlFor="updown-status-filter"
              className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5"
            >
              Status
            </label>
            <select
              id="updown-status-filter"
              aria-label="Filter status event"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'all' | UpDownEventType);
                setPage(1);
              }}
              className={`w-full min-h-[36px] px-2.5 py-1.5 text-xs border rounded-md cursor-pointer focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors ${
                isStatusActive
                  ? `${activeFieldClass} font-semibold`
                  : `${idleFieldClass} font-medium`
              }`}
            >
              <option value="all">Semua Status</option>
              <option value="UP">UP (Pulih)</option>
              <option value="DOWN">DOWN (Terputus)</option>
              <option value="SNMP_DOWN">SNMP Down / Timeout</option>
              <option value="SNMP_UP">SNMP Pulih</option>
            </select>
          </div>

          {/* Tombol Terapkan */}
          <div className="sm:col-span-2 lg:col-span-2">
            <button
              type="submit"
              disabled={!hasPendingDateChanges}
              title={
                hasPendingDateChanges
                  ? 'Terapkan rentang tanggal & jam yang dipilih'
                  : 'Ubah tanggal atau jam terlebih dahulu untuk menerapkan'
              }
              className={`w-full min-h-[36px] px-4 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                hasPendingDateChanges
                  ? 'bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] text-white border-transparent cursor-pointer'
                  : 'bg-slate-100 dark:bg-[#131922] text-slate-400 dark:text-slate-500 border-slate-200 dark:border-white/[0.08] cursor-not-allowed'
              }`}
            >
              Terapkan
            </button>
          </div>
        </div>
      </form>

      {/* Flush Full-Width UP/Down Report Table (No Outer Card Box) */}
      <div
        ref={tableCardRef}
        className="scroll-mt-20"
      >
        {/* Section Header + Controls */}
        <div className="pb-4 border-b border-slate-200 dark:border-white/[0.08] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <label htmlFor="updown-page-size" className="whitespace-nowrap">
                Tampilkan
              </label>
              <select
                id="updown-page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="min-h-[34px] px-2.5 py-1 text-xs font-mono tabular-nums border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-800 dark:text-[#F0F4F8] cursor-pointer"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <span>baris</span>
            </div>

            <div className="relative flex-1 min-w-[210px] sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cari host, nama, atau lokasi..."
                aria-label="Cari riwayat UP/Down"
                className="min-h-[34px] pl-8 pr-7 py-1 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md w-full sm:w-64 bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div
            role="group"
            aria-label="Ekspor data laporan UP/Down"
            className="inline-flex items-center self-start md:self-auto gap-1.5 shrink-0"
          >
            <button
              type="button"
              onClick={handleCopyTable}
              disabled={copying || loading}
              className={`min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
                copiedDone
                  ? 'border-[#16A34A]/35 dark:border-[#0D9488]/35 bg-[#16A34A]/10 dark:bg-[#0D9488]/10 text-[#16A34A] dark:text-[#2DD4BF]'
                  : 'border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#131922] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1A222D]'
              }`}
            >
              {copiedDone ? (
                <Check className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{copying ? 'Menyalin...' : copiedDone ? 'Disalin' : 'Salin'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exportingCsv || loading}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#131922] text-slate-700 dark:text-[#F0F4F8] hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA] shrink-0" />
              <span>{exportingCsv ? 'Mengekspor...' : 'Ekspor CSV'}</span>
            </button>
          </div>
        </div>

        {/* Loading / Error / Empty / Table States */}
        {loading && !data ? (
          <div className="py-14 text-center">
            <div className="w-5 h-5 border-2 border-[#0A589C] border-t-transparent dark:border-[#3B82F6] dark:border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Memuat riwayat event UP/Down...
            </p>
          </div>
        ) : error && !data ? (
          <div className="py-12 text-center space-y-3">
            <p className="text-xs font-medium text-[#DC2626] dark:text-[#E15370]">
              {error}
            </p>
            <button
              type="button"
              onClick={() => loadEvents(false)}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
            >
              Coba Lagi
            </button>
          </div>
        ) : events.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-3">
            <p className="text-sm font-display font-semibold text-slate-700 dark:text-slate-200">
              {hasActiveFilters
                ? 'Tidak ada event UP/Down yang cocok dengan filter.'
                : 'Belum ada riwayat event UP/Down yang tercatat.'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
              {hasActiveFilters
                ? 'Ubah rentang tanggal, status, atau kata kunci pencarian untuk melihat event lainnya.'
                : 'Sistem akan mencatat otomatis ketika perangkat berubah status menjadi tidak terjangkau (DOWN) atau pulih kembali (UP).'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#0A589C] dark:text-[#60A5FA] bg-[#F8FAFC] dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-100 dark:hover:bg-[#1A222D] rounded-md transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Filter</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {error && (
              <div className="px-4 sm:px-5 py-2.5 border-b border-red-200/70 dark:border-red-800/50 bg-red-50/70 dark:bg-red-950/30 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-red-700 dark:text-red-300">{error}</p>
                <button
                  type="button"
                  onClick={() => loadEvents(false)}
                  className="px-2.5 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors cursor-pointer"
                >
                  Coba Lagi
                </button>
              </div>
            )}
            {/* Desktop Flush Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-[0.05em]">
                    <th className="py-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('host')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                      >
                        <span>HOST</span>
                        {renderSortIcon('host')}
                      </button>
                    </th>
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('deviceName')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                      >
                        <span>NAME</span>
                        {renderSortIcon('deviceName')}
                      </button>
                    </th>
                    <th className="py-3 px-4">LOKASI</th>
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('occurredAt')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                      >
                        <span>DATE/TIME</span>
                        {renderSortIcon('occurredAt')}
                      </button>
                    </th>
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('eventType')}
                        className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                      >
                        <span>UP/DOWN</span>
                        {renderSortIcon('eventType')}
                      </button>
                    </th>
                    <th className="py-3 pl-4">DURASI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                  {events.map((ev) => {
                    const linkedDevice = ev.deviceId ? deviceById.get(ev.deviceId) : undefined;
                    const meta = getEventMeta(ev.eventType);
                    return (
                      <tr
                        key={ev.id}
                        className="transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03]"
                      >
                        <td className="py-3 pr-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {ev.host}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-[#F0F4F8]">
                          {linkedDevice && onInspectDevice ? (
                            <button
                              type="button"
                              onClick={() => onInspectDevice(linkedDevice)}
                              className="text-left hover:text-[#0A589C] dark:hover:text-[#60A5FA] hover:underline cursor-pointer"
                              title="Lihat detail perangkat"
                            >
                              {ev.deviceName}
                            </button>
                          ) : (
                            <span>{ev.deviceName}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          {ev.location || '-'}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {formatIsoDateTimeWib(ev.occurredAt)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 font-mono font-semibold ${meta.textClass}`}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" aria-hidden="true" />
                            <span>{meta.label}</span>
                          </span>
                        </td>
                        <td className="py-3 pl-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          <span
                            className={
                              ev.isOngoingDown
                                ? 'text-[#DC2626] dark:text-[#E15370] font-medium'
                                : ev.isOngoingSnmpDown
                                  ? 'text-[#D97706] dark:text-[#D9822B] font-medium'
                                  : undefined
                            }
                          >
                            {formatEventDuration(ev, nowMs)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Flat List */}
            <div className="md:hidden divide-y divide-slate-200 dark:divide-white/[0.08]">
              {events.map((ev) => {
                const linkedDevice = ev.deviceId ? deviceById.get(ev.deviceId) : undefined;
                const meta = getEventMeta(ev.eventType);
                return (
                  <div key={ev.id} className="py-3.5 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        {linkedDevice && onInspectDevice ? (
                          <button
                            type="button"
                            onClick={() => onInspectDevice(linkedDevice)}
                            className="text-left text-xs font-semibold text-slate-900 dark:text-[#F0F4F8] hover:underline cursor-pointer truncate block"
                          >
                            {ev.deviceName}
                          </button>
                        ) : (
                          <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8] truncate">
                            {ev.deviceName}
                          </p>
                        )}
                        <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                          {ev.host}
                          {ev.location ? ` · ${ev.location}` : ''}
                        </p>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-mono font-semibold shrink-0 ${meta.textClass}`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" aria-hidden="true" />
                        <span>{meta.label}</span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span>{formatIsoDateTimeWib(ev.occurredAt)}</span>
                      <span
                        className={
                          ev.isOngoingDown
                            ? 'text-[#DC2626] dark:text-[#E15370] font-medium'
                            : ev.isOngoingSnmpDown
                              ? 'text-[#D97706] dark:text-[#D9822B] font-medium'
                              : undefined
                        }
                      >
                        {formatEventDuration(ev, nowMs)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Flat Unified Pagination Footer */}
        <div className="pt-4 mt-1 border-t border-slate-200 dark:border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2.5 font-mono text-[11.5px] tabular-nums">
            <span>
              <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                {startEntry.toLocaleString('id-ID')}–{endEntry.toLocaleString('id-ID')}
              </strong>{' '}
              dari{' '}
              <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                {pagination.total.toLocaleString('id-ID')}
              </strong>{' '}
              entri
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              ·
            </span>
            <span>
              Hal{' '}
              <strong className="font-semibold text-[#0A589C] dark:text-[#60A5FA]">
                {pagination.page}
              </strong>
              /{pagination.totalPages}
            </span>
          </div>

          <nav
            aria-label="Navigasi halaman laporan UP/Down"
            className="inline-flex items-center self-start sm:self-auto gap-0.5 p-0.5 rounded-md bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08]"
          >
            <button
              type="button"
              disabled={pagination.page <= 1}
              onClick={() => handlePageNav(pagination.page - 1)}
              aria-label="Halaman sebelumnya"
              className="h-7 inline-flex items-center gap-1 px-2 text-[11.5px] font-medium rounded text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#1A222D] hover:text-slate-900 dark:hover:text-[#F0F4F8] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Sebelumnya</span>
            </button>

            <span
              className="h-3.5 w-px bg-slate-200 dark:bg-white/[0.08] mx-0.5 shrink-0"
              aria-hidden="true"
            />

            <div className="flex items-center gap-0.5">
              {pageNumbers.map((item, index) =>
                item === 'ellipsis' ? (
                  <span
                    key={`ellipsis-${index}`}
                    className="w-6 text-center text-[11px] font-mono text-slate-400 dark:text-slate-600 select-none"
                    aria-hidden="true"
                  >
                    ···
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => handlePageNav(item)}
                    aria-current={item === pagination.page ? 'page' : undefined}
                    className={`h-7 min-w-[28px] px-2 text-xs font-mono tabular-nums rounded transition-colors cursor-pointer ${
                      item === pagination.page
                        ? 'bg-white text-[#0A589C] border border-slate-200 font-semibold dark:bg-[#1A222D] dark:text-[#60A5FA] dark:border-white/[0.12]'
                        : 'border border-transparent text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-[#1A222D] hover:text-slate-900 dark:hover:text-[#F0F4F8]'
                    }`}
                  >
                    {item}
                  </button>
                ),
              )}
            </div>

            <span
              className="h-3.5 w-px bg-slate-200 dark:bg-white/[0.08] mx-0.5 shrink-0"
              aria-hidden="true"
            />

            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => handlePageNav(pagination.page + 1)}
              aria-label="Halaman berikutnya"
              className="h-7 inline-flex items-center gap-1 px-2 text-[11.5px] font-medium rounded text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#1A222D] hover:text-slate-900 dark:hover:text-[#F0F4F8] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <span className="hidden sm:inline">Berikutnya</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
            </button>
          </nav>
        </div>
      </div>
    </div>
  );
}
