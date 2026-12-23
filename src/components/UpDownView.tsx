import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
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
  formatDurationCompact,
  formatIsoDateTimeWib,
  type Device,
  type UpDownEventItem,
  type UpDownEventType,
  type UpDownEventsResponse,
} from '../types/monitoring';

type UpDownSortBy = 'host' | 'deviceName' | 'occurredAt' | 'eventType';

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
      return { label: 'DOWN', textClass: 'text-[#DC2626] dark:text-[#F87171]' };
    case 'SNMP_DOWN':
      return { label: 'SNMP DOWN', textClass: 'text-[#EA580C] dark:text-[#FB923C]' };
    case 'SNMP_UP':
      return { label: 'SNMP UP', textClass: 'text-[#0F766E] dark:text-[#2DD4BF]' };
    default:
      return { label: 'UP', textClass: 'text-[#16A34A] dark:text-[#4ADE80]' };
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
  // Draft inputs for the Submit filter bar
  const [draftFromDate, setDraftFromDate] = useState('');
  const [draftToDate, setDraftToDate] = useState('');
  const [draftStatus, setDraftStatus] = useState<'all' | UpDownEventType>('all');

  // Applied filters
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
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
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (override?.exportAll) params.set('exportAll', '1');
      return params;
    },
    [page, pageSize, sortBy, sortDir, fromDate, toDate, statusFilter, debouncedSearch],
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

  const handleSubmitFilters = (e: FormEvent) => {
    e.preventDefault();
    if (draftFromDate && draftToDate && draftFromDate > draftToDate) {
      onNotify?.('Tanggal awal tidak boleh lebih besar dari tanggal akhir.', 'error');
      return;
    }
    setFromDate(draftFromDate);
    setToDate(draftToDate);
    setStatusFilter(draftStatus);
    setPage(1);
  };

  const handleResetFilters = () => {
    setDraftFromDate('');
    setDraftToDate('');
    setDraftStatus('all');
    setFromDate('');
    setToDate('');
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
    statusFilter !== 'all' ||
    Boolean(debouncedSearch);

  const startEntry =
    pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1;
  const endEntry = Math.min(
    pagination.total,
    pagination.page * pagination.pageSize,
  );
  const pageNumbers = getPageNumbers(pagination.page, pagination.totalPages);

  return (
    <div className="space-y-5">
      {/* Compact live summary strip (page title already in top bar) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-2xl sm:rounded-full border border-slate-200 dark:border-[#243854] bg-white dark:bg-[#132033] px-4 py-2 shadow-xs text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                summary.activeDownCount > 0 ? 'bg-[#DC2626] dark:bg-[#F87171]' : 'bg-[#16A34A] dark:bg-[#4ADE80]'
              }`}
              aria-hidden="true"
            />
            Down aktif
            <strong
              className={`font-mono font-bold ${
                summary.activeDownCount > 0
                  ? 'text-[#DC2626] dark:text-[#F87171]'
                  : 'text-[#16A34A] dark:text-[#4ADE80]'
              }`}
            >
              {summary.activeDownCount}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                summary.activeSnmpDownCount > 0
                  ? 'bg-[#EA580C] dark:bg-[#FB923C]'
                  : 'bg-slate-400 dark:bg-slate-500'
              }`}
              aria-hidden="true"
            />
            SNMP Down aktif
            <strong
              className={`font-mono font-bold ${
                summary.activeSnmpDownCount > 0
                  ? 'text-[#EA580C] dark:text-[#FB923C]'
                  : 'text-[#1E293B] dark:text-slate-100'
              }`}
            >
              {summary.activeSnmpDownCount}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 shrink-0" aria-hidden="true" />
            Total event
            <strong className="font-mono font-bold text-[#1E293B] dark:text-slate-100">
              {summary.totalEvents.toLocaleString('id-ID')}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ArrowDown className="w-3 h-3 text-[#DC2626] dark:text-[#F87171] shrink-0" aria-hidden="true" />
            DOWN
            <strong className="font-mono font-bold text-[#DC2626] dark:text-[#F87171]">
              {summary.downCount.toLocaleString('id-ID')}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ArrowUp className="w-3 h-3 text-[#16A34A] dark:text-[#4ADE80] shrink-0" aria-hidden="true" />
            UP
            <strong className="font-mono font-bold text-[#16A34A] dark:text-[#4ADE80]">
              {summary.upCount.toLocaleString('id-ID')}
            </strong>
          </span>
        </div>
      </div>

      {/* Filter Form Bar */}
      <form
        onSubmit={handleSubmitFilters}
        className="bg-white dark:bg-[#132033] border border-[#E2E8F0] dark:border-[#1E2F47] rounded-xl p-4 shadow-xs"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-3">
            <label
              htmlFor="updown-from-date"
              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              From Date
            </label>
            <input
              id="updown-from-date"
              type="date"
              value={draftFromDate}
              onChange={(e) => setDraftFromDate(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 text-xs font-mono border border-slate-300 dark:border-[#243854] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6]"
            />
          </div>

          <div className="lg:col-span-3">
            <label
              htmlFor="updown-to-date"
              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              To Date
            </label>
            <input
              id="updown-to-date"
              type="date"
              value={draftToDate}
              onChange={(e) => setDraftToDate(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 text-xs font-mono border border-slate-300 dark:border-[#243854] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6]"
            />
          </div>

          <div className="lg:col-span-3">
            <label
              htmlFor="updown-status-filter"
              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              Status
            </label>
            <select
              id="updown-status-filter"
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value as 'all' | UpDownEventType)}
              className="w-full min-h-[40px] px-3 py-2 text-xs border border-slate-300 dark:border-[#243854] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B] dark:text-slate-100 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6]"
            >
              <option value="all">Semua Status (All)</option>
              <option value="UP">UP</option>
              <option value="DOWN">DOWN</option>
              <option value="SNMP_DOWN">SNMP Down / Timeout</option>
              <option value="SNMP_UP">SNMP Pulih</option>
            </select>
          </div>

          <div className="lg:col-span-3 flex items-center gap-2">
            <button
              type="submit"
              className="flex-1 min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.98] rounded-lg transition-all cursor-pointer whitespace-nowrap"
            >
              Submit
            </button>
            {(hasActiveFilters ||
              draftFromDate ||
              draftToDate ||
              draftStatus !== 'all') && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#182840] border border-slate-300 dark:border-[#243854] hover:bg-slate-50 dark:hover:bg-[#1E314D] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                title="Reset filter"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>
      </form>

      {/* UP/Down Report Table Card */}
      <div
        ref={tableCardRef}
        className="bg-white dark:bg-[#132033] border border-[#E2E8F0] dark:border-[#1E2F47] shadow-xs rounded-xl overflow-hidden scroll-mt-20"
      >
        {/* Card Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200/80 dark:border-[#1E2F47] flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-display font-bold text-[#1E293B] dark:text-slate-50">
            UP/Down Report
          </h3>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            Waktu WIB (UTC+7)
          </span>
        </div>

        {/* Table Controls: Show entries + Search | Copy / CSV */}
        <div className="p-4 border-b border-slate-200/80 dark:border-[#1E2F47] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <label htmlFor="updown-page-size" className="whitespace-nowrap">
                Show
              </label>
              <select
                id="updown-page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="min-h-[38px] px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 dark:border-[#243854] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B] dark:text-slate-100 cursor-pointer"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <span>entries</span>
            </div>

            <div className="relative flex-1 min-w-[210px] sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cari host, nama, atau lokasi..."
                aria-label="Cari riwayat UP/Down"
                className="min-h-[38px] pl-8 pr-7 py-1.5 text-xs border border-slate-300 dark:border-[#243854] rounded-lg w-full sm:w-64 bg-white dark:bg-[#0D1A2B] text-[#1E293B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#3B82F6]/25 dark:focus:border-[#3B82F6]"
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

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyTable}
              disabled={copying || loading}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-100 bg-slate-100 hover:bg-slate-200 dark:bg-[#182840] dark:hover:bg-[#1E314D] border border-slate-200 dark:border-[#243854] disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {copiedDone ? (
                <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#4ADE80]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copying ? 'Menyalin...' : copiedDone ? 'Disalin' : 'Copy'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exportingCsv || loading}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#1B6B3A] hover:bg-[#15552E] dark:bg-[#1B6B3A] dark:hover:bg-[#228448] disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingCsv ? 'Mengekspor...' : 'CSV'}</span>
            </button>
          </div>
        </div>

        {/* Loading / Error / Empty / Table States */}
        {loading && !data ? (
          <div className="px-6 py-14 text-center">
            <div className="w-6 h-6 border-2 border-[#0A589C] border-t-transparent dark:border-[#60A5FA] dark:border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Memuat riwayat event UP/Down...
            </p>
          </div>
        ) : error && !data ? (
          <div className="px-6 py-12 text-center space-y-3">
            <p className="text-xs font-medium text-[#DC2626] dark:text-[#F87171]">
              {error}
            </p>
            <button
              type="button"
              onClick={() => loadEvents(false)}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] rounded-lg transition-colors cursor-pointer"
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
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0A589C] dark:text-[#60A5FA] bg-slate-100 dark:bg-[#182840] hover:bg-slate-200 dark:hover:bg-[#1E314D] rounded-lg transition-colors cursor-pointer"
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
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 dark:bg-[#0D1A2B] border-b border-slate-200 dark:border-[#1E2F47] text-[11px] font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('host')}
                        className="inline-flex items-center gap-1.5 hover:text-[#0A589C] dark:hover:text-[#60A5FA] cursor-pointer"
                      >
                        <span>HOST</span>
                        {renderSortIcon('host')}
                      </button>
                    </th>
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('deviceName')}
                        className="inline-flex items-center gap-1.5 hover:text-[#0A589C] dark:hover:text-[#60A5FA] cursor-pointer"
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
                        className="inline-flex items-center gap-1.5 hover:text-[#0A589C] dark:hover:text-[#60A5FA] cursor-pointer"
                      >
                        <span>DATE/TIME</span>
                        {renderSortIcon('occurredAt')}
                      </button>
                    </th>
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('eventType')}
                        className="inline-flex items-center gap-1.5 hover:text-[#0A589C] dark:hover:text-[#60A5FA] cursor-pointer"
                      >
                        <span>UP/DOWN</span>
                        {renderSortIcon('eventType')}
                      </button>
                    </th>
                    <th className="py-3 px-4">DURASI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1A2B44] text-xs">
                  {events.map((ev, idx) => {
                    const linkedDevice = ev.deviceId ? deviceById.get(ev.deviceId) : undefined;
                    const meta = getEventMeta(ev.eventType);
                    return (
                      <tr
                        key={ev.id}
                        className={`transition-colors ${
                          idx % 2 === 1
                            ? 'bg-slate-50/40 dark:bg-[#0F1B2C]/50'
                            : 'bg-white dark:bg-[#132033]'
                        } hover:bg-slate-100/70 dark:hover:bg-[#182840]/80`}
                      >
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {ev.host}
                        </td>
                        <td className="py-3 px-4 font-medium text-[#1E293B] dark:text-slate-100">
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
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                          {ev.location || '-'}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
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
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          <span
                            className={
                              ev.isOngoingDown
                                ? 'text-[#DC2626] dark:text-[#F87171] font-medium'
                                : ev.isOngoingSnmpDown
                                  ? 'text-[#EA580C] dark:text-[#FB923C] font-medium'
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

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-[#1A2B44]">
              {events.map((ev) => {
                const linkedDevice = ev.deviceId ? deviceById.get(ev.deviceId) : undefined;
                const meta = getEventMeta(ev.eventType);
                return (
                  <div key={ev.id} className="p-4 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        {linkedDevice && onInspectDevice ? (
                          <button
                            type="button"
                            onClick={() => onInspectDevice(linkedDevice)}
                            className="text-left text-xs font-semibold text-[#1E293B] dark:text-slate-100 hover:underline cursor-pointer truncate block"
                          >
                            {ev.deviceName}
                          </button>
                        ) : (
                          <p className="text-xs font-semibold text-[#1E293B] dark:text-slate-100 truncate">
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
                            ? 'text-[#DC2626] dark:text-[#F87171] font-medium'
                            : ev.isOngoingSnmpDown
                              ? 'text-[#EA580C] dark:text-[#FB923C] font-medium'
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

        {/* Pagination Footer */}
        <div className="px-4 py-3.5 border-t border-slate-200/80 dark:border-[#1E2F47] bg-slate-50/60 dark:bg-[#0D1A2B]/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
          <div className="tabular-nums">
            Showing{' '}
            <strong className="font-mono text-[#1E293B] dark:text-slate-200">
              {startEntry.toLocaleString('id-ID')}
            </strong>{' '}
            to{' '}
            <strong className="font-mono text-[#1E293B] dark:text-slate-200">
              {endEntry.toLocaleString('id-ID')}
            </strong>{' '}
            of{' '}
            <strong className="font-mono text-[#1E293B] dark:text-slate-200">
              {pagination.total.toLocaleString('id-ID')}
            </strong>{' '}
            entries
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={pagination.page <= 1}
              onClick={() => handlePageNav(pagination.page - 1)}
              className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#243854] bg-white dark:bg-[#132033] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E314D] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>

            {pageNumbers.map((item, index) =>
              item === 'ellipsis' ? (
                <span
                  key={`ellipsis-${index}`}
                  className="px-2 py-1 text-xs text-slate-400 dark:text-slate-500 select-none"
                >
                  ...
                </span>
              ) : (
                <button
                  key={item}
                  type="button"
                  onClick={() => handlePageNav(item)}
                  aria-current={item === pagination.page ? 'page' : undefined}
                  className={`min-h-[36px] min-w-[36px] px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border transition-colors cursor-pointer ${
                    item === pagination.page
                      ? 'bg-[#0A589C] border-[#0A589C] text-white font-semibold dark:bg-[#0A589C] dark:border-[#2574BD]'
                      : 'bg-white dark:bg-[#132033] border-slate-200 dark:border-[#243854] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E314D]'
                  }`}
                >
                  {item}
                </button>
              ),
            )}

            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => handlePageNav(pagination.page + 1)}
              className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#243854] bg-white dark:bg-[#132033] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1E314D] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
