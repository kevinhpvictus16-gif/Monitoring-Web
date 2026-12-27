import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Download,
  HelpCircle,
  MapPin,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  CATEGORY_LABELS,
  formatDurationCompact,
  formatIsoDateTimeWib,
  getDeviceCategoryDisplay,
  normalizeDeviceCategory,
  type Device,
  type DeviceCategory,
  type SlaCalculationMode,
  type SlaDeviceRow,
  type SlaLocationRow,
  type SlaReportResponse,
  type SlaStatus,
} from '../types/monitoring';

interface SlaViewProps {
  devices: Device[];
  refreshKey?: number;
  onInspectDevice?: (device: Device) => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type SlaPresetKey = '24h' | '7d' | '30d' | 'month' | 'custom';
type SlaTabKey = 'devices' | 'locations';
type DeviceSortKey = 'sla' | 'name' | 'location' | 'downtime' | 'incidents';
type LocationSortKey = 'sla' | 'location' | 'siteOutage' | 'downtime' | 'incidents';

const TARGET_PRESETS = [
  {
    value: 99.44,
    label: '4j/bln (99,44%)',
    title: 'Standar kuota downtime maks. 4 jam per 30 hari (99,44%)',
  },
  { value: 99.5, label: '99,5%', title: 'Maks. downtime 3j 36m per 30 hari' },
  { value: 99.9, label: '99,9%', title: 'Maks. downtime 43m 12d per 30 hari' },
  { value: 99, label: '99%', title: 'Maks. downtime 7j 12m per 30 hari' },
] as const;

function estimateMonthlyAllowanceSeconds(pct: number): number {
  if (Math.abs(pct - 99.44) < 0.005) return 4 * 3600;
  return Math.round(Math.max(0, (100 - pct) / 100) * 30 * 24 * 3600);
}

function formatWibDateInput(date: Date): string {
  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = wib.getUTCFullYear();
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2).replace('.', ',')}%`;
}

function formatCoveragePct(value: number): string {
  return `${value.toFixed(1).replace('.', ',')}%`;
}

function computePresetRange(preset: Exclude<SlaPresetKey, 'custom'>): {
  fromDate: string;
  toDate: string;
} {
  const now = new Date();
  const wibNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const toStr = formatWibDateInput(now);

  if (preset === '24h') {
    const start = new Date(now.getTime() - 24 * 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const ws = new Date(start.getTime() + 7 * 60 * 60 * 1000);
    return {
      fromDate: `${ws.getUTCFullYear()}-${pad(ws.getUTCMonth() + 1)}-${pad(ws.getUTCDate())}T${pad(ws.getUTCHours())}:${pad(ws.getUTCMinutes())}`,
      toDate: `${wibNow.getUTCFullYear()}-${pad(wibNow.getUTCMonth() + 1)}-${pad(wibNow.getUTCDate())}T${pad(wibNow.getUTCHours())}:${pad(wibNow.getUTCMinutes())}`,
    };
  }
  if (preset === '7d') {
    return {
      fromDate: formatWibDateInput(new Date(now.getTime() - 6 * 24 * 3600 * 1000)),
      toDate: toStr,
    };
  }
  if (preset === '30d') {
    return {
      fromDate: formatWibDateInput(new Date(now.getTime() - 29 * 24 * 3600 * 1000)),
      toDate: toStr,
    };
  }
  // month (1st of current WIB month until today)
  const yyyy = wibNow.getUTCFullYear();
  const mm = String(wibNow.getUTCMonth() + 1).padStart(2, '0');
  return {
    fromDate: `${yyyy}-${mm}-01`,
    toDate: toStr,
  };
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SlaStatusBadge({ status }: { status: SlaStatus }) {
  if (status === 'met') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-mono font-semibold border rounded text-[#1B6B3A] dark:text-[#2DD4BF] bg-[#16A34A]/[0.08] dark:bg-[#0D9488]/15 border-[#16A34A]/25 dark:border-[#0D9488]/35 whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span>Memenuhi</span>
      </span>
    );
  }
  if (status === 'breached') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-mono font-semibold border rounded text-[#DC2626] dark:text-[#E15370] bg-[#DC2626]/[0.08] dark:bg-[#BE123C]/15 border-[#DC2626]/25 dark:border-[#BE123C]/35 whitespace-nowrap">
        <ShieldAlert className="w-3 h-3 shrink-0" />
        <span>Di Bawah SLA</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-mono font-medium border rounded text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.04] border-slate-200 dark:border-white/[0.08] whitespace-nowrap">
      <HelpCircle className="w-3 h-3 shrink-0" />
      <span>Belum Ada Data</span>
    </span>
  );
}

function UptimeBar({
  pct,
  status,
  targetPct,
}: {
  pct: number | null;
  status: SlaStatus;
  targetPct: number;
}) {
  const fillClass =
    status === 'met'
      ? 'bg-[#16A34A] dark:bg-[#0D9488]'
      : status === 'breached'
        ? 'bg-[#DC2626] dark:bg-[#BE123C]'
        : 'bg-slate-300 dark:bg-slate-600';
  const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  const clampedTarget = Math.max(0, Math.min(100, targetPct));

  return (
    <div className="relative h-1.5 w-24 rounded-full bg-slate-200/80 dark:bg-white/[0.08] overflow-visible shrink-0">
      <div
        className={`h-full rounded-full transition-[width] duration-300 ${fillClass}`}
        style={{ width: `${clamped}%` }}
      />
      <span
        className="absolute -top-[2px] -bottom-[2px] w-[1.5px] bg-slate-700/70 dark:bg-slate-200/70"
        style={{ left: `${clampedTarget}%` }}
        title={`Target ${targetPct}%`}
        aria-hidden="true"
      />
    </div>
  );
}

export function SlaView({
  devices,
  refreshKey = 0,
  onInspectDevice,
  onNotify,
}: SlaViewProps) {
  const [preset, setPreset] = useState<SlaPresetKey>('month');
  const [appliedRange, setAppliedRange] = useState(() => computePresetRange('month'));
  const [draftFrom, setDraftFrom] = useState(() => computePresetRange('month').fromDate);
  const [draftTo, setDraftTo] = useState(() => formatWibDateInput(new Date()));

  const [mode, setMode] = useState<SlaCalculationMode>('monitored');
  const [targetPct, setTargetPct] = useState<number>(99.44);
  const [targetInput, setTargetInput] = useState<string>('99.44');

  const [activeTab, setActiveTab] = useState<SlaTabKey>('devices');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | SlaStatus>('all');
  const [locationFilter, setLocationFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | DeviceCategory>('all');

  const [deviceSortKey, setDeviceSortKey] = useState<DeviceSortKey>('sla');
  const [deviceSortDir, setDeviceSortDir] = useState<'asc' | 'desc'>('asc');
  const [locationSortKey, setLocationSortKey] = useState<LocationSortKey>('sla');
  const [locationSortDir, setLocationSortDir] = useState<'asc' | 'desc'>('asc');

  const [report, setReport] = useState<SlaReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reportRef = useRef<SlaReportResponse | null>(null);

  const fetchReport = useCallback(
    async (silent = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (!silent) {
        if (reportRef.current) {
          setRefreshing(true);
        } else {
          setLoading(true);
        }
        setError(null);
      }

      try {
        const params = new URLSearchParams({
          target: String(targetPct),
          mode,
        });
        if (appliedRange.fromDate) params.set('fromDate', appliedRange.fromDate);
        if (appliedRange.toDate) params.set('toDate', appliedRange.toDate);

        const res = await authFetch(`/api/sla?${params.toString()}`, {
          signal: controller.signal,
        });
        const payload = await res.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!res.ok) {
          if (!silent || !reportRef.current) {
            setError(payload.error ?? 'Gagal memuat laporan SLA.');
          }
          return;
        }
        setError(null);
        reportRef.current = payload as SlaReportResponse;
        setReport(payload as SlaReportResponse);
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (!silent || !reportRef.current) {
          setError('Gagal terhubung ke server saat memuat laporan SLA.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [appliedRange.fromDate, appliedRange.toDate, mode, targetPct],
  );

  useEffect(() => {
    fetchReport(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchReport]);

  const seenRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === seenRefreshKeyRef.current) return;
    seenRefreshKeyRef.current = refreshKey;
    fetchReport(true);
  }, [refreshKey, fetchReport]);

  const applyPreset = (nextPreset: SlaPresetKey) => {
    setPreset(nextPreset);
    if (nextPreset === 'custom') {
      const baseFrom = appliedRange.fromDate.slice(0, 10);
      const baseTo = appliedRange.toDate.slice(0, 10);
      setDraftFrom(baseFrom);
      setDraftTo(baseTo);
      return;
    }
    const nextRange = computePresetRange(nextPreset);
    setAppliedRange(nextRange);
  };

  const applyCustomRange = () => {
    if (!draftFrom || !draftTo) {
      onNotify?.('Pilih tanggal mulai dan tanggal akhir terlebih dahulu.', 'error');
      return;
    }
    if (draftFrom > draftTo) {
      onNotify?.('Tanggal mulai harus sebelum atau sama dengan tanggal akhir.', 'error');
      return;
    }
    setAppliedRange({ fromDate: draftFrom, toDate: draftTo });
  };

  const commitTarget = (raw: string) => {
    const normalized = raw.replace(',', '.').trim();
    const num = Number(normalized);
    if (!Number.isFinite(num)) {
      setTargetInput(String(targetPct));
      return;
    }
    const clamped = Math.max(50, Math.min(100, Math.round(num * 100) / 100));
    setTargetPct(clamped);
    setTargetInput(String(clamped));
  };

  const deviceLookup = useMemo(() => {
    const map = new Map<number, Device>();
    for (const d of devices) {
      map.set(d.id, d);
    }
    return map;
  }, [devices]);

  const locationOptions = useMemo(() => {
    const set = new Set<string>();
    for (const loc of report?.locations ?? []) {
      set.add(loc.location);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [report?.locations]);

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (report?.devices ?? []).filter((row) => {
      if (statusFilter !== 'all' && row.slaStatus !== statusFilter) return false;
      if (locationFilter) {
        const rowLoc = row.location || 'Tanpa Lokasi';
        if (rowLoc.toLowerCase() !== locationFilter.toLowerCase()) return false;
      }
      if (
        categoryFilter !== 'all' &&
        normalizeDeviceCategory(row.category) !== categoryFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${row.name} ${row.ipAddress} ${row.location}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = deviceSortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (deviceSortKey === 'name') return a.name.localeCompare(b.name, 'id') * dir;
      if (deviceSortKey === 'location') {
        return (
          (a.location || 'Tanpa Lokasi').localeCompare(
            b.location || 'Tanpa Lokasi',
            'id',
          ) * dir
        );
      }
      if (deviceSortKey === 'downtime') return (a.downtimeSeconds - b.downtimeSeconds) * dir;
      if (deviceSortKey === 'incidents') return (a.incidentCount - b.incidentCount) * dir;
      // sla
      const av = a.uptimePct === null ? (deviceSortDir === 'asc' ? 101 : -1) : a.uptimePct;
      const bv = b.uptimePct === null ? (deviceSortDir === 'asc' ? 101 : -1) : b.uptimePct;
      if (av !== bv) return (av - bv) * dir;
      return a.name.localeCompare(b.name, 'id');
    });
  }, [
    report?.devices,
    search,
    statusFilter,
    locationFilter,
    categoryFilter,
    deviceSortKey,
    deviceSortDir,
  ]);

  const filteredLocations = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (report?.locations ?? []).filter((row) => {
      if (statusFilter !== 'all' && row.slaStatus !== statusFilter) return false;
      if (q && !row.location.toLowerCase().includes(q)) return false;
      return true;
    });

    const dir = locationSortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (locationSortKey === 'location') {
        return a.location.localeCompare(b.location, 'id') * dir;
      }
      if (locationSortKey === 'siteOutage') {
        return (a.siteOutageSeconds - b.siteOutageSeconds) * dir;
      }
      if (locationSortKey === 'downtime') {
        return (a.totalDeviceDowntimeSeconds - b.totalDeviceDowntimeSeconds) * dir;
      }
      if (locationSortKey === 'incidents') {
        return (a.incidentCount - b.incidentCount) * dir;
      }
      // sla
      const av = a.uptimePct === null ? (locationSortDir === 'asc' ? 101 : -1) : a.uptimePct;
      const bv = b.uptimePct === null ? (locationSortDir === 'asc' ? 101 : -1) : b.uptimePct;
      if (av !== bv) return (av - bv) * dir;
      return a.location.localeCompare(b.location, 'id');
    });
  }, [report?.locations, search, statusFilter, locationSortKey, locationSortDir]);

  const toggleDeviceSort = (key: DeviceSortKey) => {
    if (deviceSortKey === key) {
      setDeviceSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setDeviceSortKey(key);
      setDeviceSortDir(key === 'downtime' || key === 'incidents' ? 'desc' : 'asc');
    }
  };

  const toggleLocationSort = (key: LocationSortKey) => {
    if (locationSortKey === key) {
      setLocationSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setLocationSortKey(key);
      setLocationSortDir(
        key === 'downtime' || key === 'siteOutage' || key === 'incidents' ? 'desc' : 'asc',
      );
    }
  };

  const renderSortIcon = (active: boolean, dir: 'asc' | 'desc') => {
    if (!active) {
      return <ArrowUpDown className="w-3 h-3 text-slate-400 dark:text-slate-500" />;
    }
    return dir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#0A589C] dark:text-[#60A5FA]" />
    );
  };

  const hasFilters =
    Boolean(search.trim()) ||
    statusFilter !== 'all' ||
    (activeTab === 'devices' && (Boolean(locationFilter) || categoryFilter !== 'all'));

  const handleResetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setLocationFilter('');
    setCategoryFilter('all');
  };

  const handleExportCsv = () => {
    if (!report) return;
    const stamp = formatWibDateInput(new Date());
    const modeLabel =
      report.mode === 'monitored' ? 'Waktu Terpantau Aktif' : 'Periode Penuh';

    if (activeTab === 'devices') {
      const headers = [
        'Perangkat',
        'IP Address',
        'Lokasi',
        'Kategori',
        'Uptime SLA (%)',
        'Target SLA (%)',
        'Kuota Bulanan (dtk)',
        'Status SLA',
        'Waktu Terpantau (dtk)',
        'Downtime (dtk)',
        'Batas Downtime (dtk)',
        'Sisa Budget (dtk)',
        'Jumlah Insiden',
        'Log Lambat',
        'MTTR (dtk)',
        'MTBF (dtk)',
        'Mode Hitung',
      ];
      const rows = filteredDevices.map((r: SlaDeviceRow) => [
        r.name,
        r.ipAddress,
        r.location || 'Tanpa Lokasi',
        getDeviceCategoryDisplay({ category: r.category, switchType: r.switchType }),
        r.uptimePct !== null ? r.uptimePct.toFixed(2) : '',
        report.targetPct.toFixed(2),
        report.monthlyAllowanceSeconds,
        r.slaStatus === 'met'
          ? 'Memenuhi'
          : r.slaStatus === 'breached'
            ? 'Di Bawah SLA'
            : 'Belum Ada Data',
        r.monitoredSeconds,
        r.downtimeSeconds,
        r.allowedDowntimeSeconds,
        r.remainingBudgetSeconds ?? '',
        r.incidentCount,
        r.slowCount,
        r.mttrSeconds ?? '',
        r.mtbfSeconds ?? '',
        modeLabel,
      ]);
      const csv = [headers, ...rows]
        .map((line) => line.map(escapeCsvCell).join(','))
        .join('\r\n');
      downloadCsvFile(`sla-perangkat-${stamp}.csv`, csv);
      onNotify?.(`Laporan SLA Per Perangkat (${filteredDevices.length} baris) diunduh.`, 'success');
      return;
    }

    const headers = [
      'Lokasi / Site',
      'Total Perangkat',
      'Memenuhi SLA',
      'Di Bawah SLA',
      'Rata-rata SLA (%)',
      'Target SLA (%)',
      'Kuota Bulanan (dtk)',
      'Status SLA',
      'Site Putus Total (dtk)',
      'Total Downtime Unit (dtk)',
      'Jumlah Insiden',
      'Log Lambat',
      'MTTR (dtk)',
      'Mode Hitung',
    ];
    const rows = filteredLocations.map((l: SlaLocationRow) => [
      l.location,
      l.deviceCount,
      l.metCount,
      l.breachedCount,
      l.uptimePct !== null ? l.uptimePct.toFixed(2) : '',
      report.targetPct.toFixed(2),
      report.monthlyAllowanceSeconds,
      l.slaStatus === 'met'
        ? 'Memenuhi'
        : l.slaStatus === 'breached'
          ? 'Di Bawah SLA'
          : 'Belum Ada Data',
      l.siteOutageSeconds,
      l.totalDeviceDowntimeSeconds,
      l.incidentCount,
      l.slowCount,
      l.mttrSeconds ?? '',
      modeLabel,
    ]);
    const csv = [headers, ...rows]
      .map((line) => line.map(escapeCsvCell).join(','))
      .join('\r\n');
    downloadCsvFile(`sla-lokasi-${stamp}.csv`, csv);
    onNotify?.(`Laporan SLA Per Lokasi (${filteredLocations.length} baris) diunduh.`, 'success');
  };

  const summary = report?.summary;
  const monthlyAllowanceSeconds =
    report?.monthlyAllowanceSeconds ?? estimateMonthlyAllowanceSeconds(targetPct);
  const overallMet =
    summary?.overallUptimePct !== null &&
    summary?.overallUptimePct !== undefined &&
    summary.overallUptimePct >= targetPct;

  const coverageTone =
    (report?.monitoringCoveragePct ?? 0) >= 85
      ? 'text-[#1B6B3A] dark:text-[#2DD4BF]'
      : (report?.monitoringCoveragePct ?? 0) >= 40
        ? 'text-[#D97706] dark:text-[#D9822B]'
        : 'text-slate-700 dark:text-slate-200';

  return (
    <div className="space-y-0">
      {/* 5-Column Flat Hairline KPI Summary Strip */}
      <section
        className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-white/[0.08] border-b border-slate-200 dark:border-white/[0.08]"
        aria-label="Ringkasan KPI SLA"
      >
        <div className="py-4 pr-4 lg:pr-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
            Rata-rata SLA
          </p>
          <p
            className={`mt-1 text-2xl font-display font-bold font-mono tabular-nums leading-tight ${
              summary?.overallUptimePct === null || summary?.overallUptimePct === undefined
                ? 'text-slate-400 dark:text-slate-500'
                : overallMet
                  ? 'text-[#1B6B3A] dark:text-[#2DD4BF]'
                  : 'text-[#DC2626] dark:text-[#E15370]'
            }`}
          >
            {formatPct(summary?.overallUptimePct ?? null)}
          </p>
          <p className="mt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
            Target &ge; {String(targetPct).replace('.', ',')}% · maks.{' '}
            {formatDurationCompact(monthlyAllowanceSeconds)}/bln
          </p>
        </div>

        <div className="py-4 px-4 lg:px-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
            Kepatuhan SLA
          </p>
          <p className="mt-1 text-2xl font-display font-bold font-mono tabular-nums leading-tight text-slate-900 dark:text-[#F0F4F8]">
            {summary ? `${summary.metDevices}/${summary.totalDevices}` : '—'}
          </p>
          <p className="mt-1 text-[11px] font-mono tabular-nums truncate">
            {summary ? (
              <>
                <span className="text-[#1B6B3A] dark:text-[#2DD4BF]">
                  {summary.metDevices} memenuhi
                </span>
                <span className="mx-1 text-slate-300 dark:text-slate-600">·</span>
                <span
                  className={
                    summary.breachedDevices > 0
                      ? 'text-[#DC2626] dark:text-[#E15370] font-semibold'
                      : 'text-slate-500 dark:text-slate-400'
                  }
                >
                  {summary.breachedDevices} di bawah
                </span>
              </>
            ) : (
              '—'
            )}
          </p>
        </div>

        <div className="py-4 px-0 md:px-4 lg:px-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
            Cakupan Pantau
          </p>
          <p
            className={`mt-1 text-2xl font-display font-bold font-mono tabular-nums leading-tight ${coverageTone}`}
          >
            {report ? formatCoveragePct(report.monitoringCoveragePct) : '—'}
          </p>
          <p className="mt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {report
              ? `${formatDurationCompact(report.activeMonitoringSeconds)} aktif / ${formatDurationCompact(report.periodSeconds)}`
              : 'Waktu aktif server'}
          </p>
        </div>

        <div className="py-4 px-4 lg:px-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
            Total Downtime
          </p>
          <p className="mt-1 text-2xl font-display font-bold font-mono tabular-nums leading-tight text-slate-900 dark:text-[#F0F4F8]">
            {summary ? formatDurationCompact(summary.totalDowntimeSeconds) : '—'}
          </p>
          <p className="mt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
            {summary ? `${summary.totalIncidents} insiden tercatat` : '—'}
          </p>
        </div>

        <div className="py-4 pl-0 lg:pl-5 col-span-2 md:col-span-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
            Rata-rata Pulih (MTTR)
          </p>
          <p className="mt-1 text-2xl font-display font-bold font-mono tabular-nums leading-tight text-slate-900 dark:text-[#F0F4F8]">
            {summary?.avgMttrSeconds !== null && summary?.avgMttrSeconds !== undefined
              ? formatDurationCompact(summary.avgMttrSeconds)
              : '—'}
          </p>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {summary
              ? `${summary.metLocations}/${summary.totalLocations} lokasi memenuhi`
              : 'Durasi pulih rata-rata'}
          </p>
        </div>
      </section>

      {/* Flat Control Bar */}
      <section className="py-4 border-b border-slate-200 dark:border-white/[0.08] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Period Presets */}
            <div
              className="inline-flex flex-wrap items-center gap-0.5 p-0.5 bg-[#F8FAFC] dark:bg-[#0F141C] border border-slate-200 dark:border-white/[0.1] rounded-md"
              role="group"
              aria-label="Periode laporan SLA"
            >
              {(
                [
                  { id: '24h', label: '24 Jam' },
                  { id: '7d', label: '7 Hari' },
                  { id: '30d', label: '30 Hari' },
                  { id: 'month', label: 'Bulan Ini' },
                  { id: 'custom', label: 'Kustom' },
                ] as const
              ).map((opt) => {
                const active = preset === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => applyPreset(opt.id)}
                    aria-pressed={active}
                    className={`relative px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="slaPeriodPill"
                        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Calculation Mode */}
            <div
              className="inline-flex items-center gap-0.5 p-0.5 bg-[#F8FAFC] dark:bg-[#0F141C] border border-slate-200 dark:border-white/[0.1] rounded-md"
              role="group"
              aria-label="Mode perhitungan SLA"
            >
              <button
                type="button"
                onClick={() => setMode('monitored')}
                title="Mengabaikan jeda saat server lokal mati agar persentase SLA tetap akurat dan jujur"
                className={`relative px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'monitored'
                    ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8]'
                }`}
              >
                {mode === 'monitored' && (
                  <motion.span
                    layoutId="slaModePill"
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">Waktu Terpantau</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('calendar')}
                title="Menghitung terhadap seluruh rentang kalender (cocok untuk server 24/7)"
                className={`relative px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'calendar'
                    ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8]'
                }`}
              >
                {mode === 'calendar' && (
                  <motion.span
                    layoutId="slaModePill"
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">Periode Penuh</span>
              </button>
            </div>

            {/* Target SLA Controls */}
            <div className="inline-flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Target:
              </span>
              <div className="inline-flex items-center gap-1">
                {TARGET_PRESETS.map((opt) => {
                  const active = Math.abs(targetPct - opt.value) < 0.001;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      title={opt.title}
                      onClick={() => {
                        setTargetPct(opt.value);
                        setTargetInput(String(opt.value));
                      }}
                      className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-[#0A589C]/10 dark:bg-[#2563EB]/20 border-[#0A589C]/40 dark:border-[#3B82F6]/50 text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                          : 'bg-white dark:bg-[#0F141C] border-slate-200 dark:border-white/[0.1] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1A222D]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <div className="relative flex items-center">
                <input
                  type="number"
                  min={50}
                  max={100}
                  step={0.01}
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  onBlur={() => commitTarget(targetInput)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitTarget(targetInput);
                    }
                  }}
                  aria-label="Target persentase SLA"
                  className="w-[68px] pl-2 pr-5 py-1 text-[11px] font-mono tabular-nums border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
                />
                <span className="pointer-events-none absolute right-2 text-[10.5px] font-mono text-slate-400">
                  %
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fetchReport(false)}
              disabled={loading || refreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
              />
              <span>Muat Ulang</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!report}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Ekspor CSV</span>
            </button>
          </div>
        </div>

        {/* Custom Date Inputs */}
        {preset === 'custom' && (
          <div className="pt-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">Rentang WIB:</span>
            <input
              type="date"
              value={draftFrom}
              onChange={(e) => setDraftFrom(e.target.value)}
              aria-label="Tanggal mulai SLA"
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
            />
            <span className="text-slate-400">s/d</span>
            <input
              type="date"
              value={draftTo}
              onChange={(e) => setDraftTo(e.target.value)}
              aria-label="Tanggal akhir SLA"
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
            />
            <button
              type="button"
              onClick={applyCustomRange}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
            >
              Terapkan
            </button>
          </div>
        )}

        {/* View Tab + Table Filters */}
        <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
          <div
            className="inline-flex items-center gap-0.5 p-0.5 bg-[#F8FAFC] dark:bg-[#0F141C] border border-slate-200 dark:border-white/[0.1] rounded-md"
            role="tablist"
            aria-label="Tampilan laporan SLA"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'devices'}
              onClick={() => setActiveTab('devices')}
              className={`relative px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'devices'
                  ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8]'
              }`}
            >
              {activeTab === 'devices' && (
                <motion.span
                  layoutId="slaViewTabPill"
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10 tabular-nums">
                Per Perangkat ({report?.devices.length ?? 0})
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'locations'}
              onClick={() => setActiveTab('locations')}
              className={`relative px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'locations'
                  ? 'text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F0F4F8]'
              }`}
            >
              {activeTab === 'locations' && (
                <motion.span
                  layoutId="slaViewTabPill"
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute inset-0 bg-white dark:bg-[#1A222D] border border-slate-200 dark:border-white/[0.1] rounded"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10 tabular-nums">
                Per Lokasi ({report?.locations.length ?? 0})
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  activeTab === 'devices'
                    ? 'Cari perangkat, IP, lokasi...'
                    : 'Cari lokasi / site...'
                }
                aria-label="Cari laporan SLA"
                className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 w-52 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Hapus pencarian"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | SlaStatus)}
              aria-label="Filter status SLA"
              className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer"
            >
              <option value="all">Semua Status</option>
              <option value="met">Memenuhi SLA</option>
              <option value="breached">Di Bawah SLA</option>
              <option value="no_data">Belum Ada Data</option>
            </select>

            {activeTab === 'devices' && (
              <>
                <select
                  value={locationFilter}
                  onChange={(e) => setLocationFilter(e.target.value)}
                  aria-label="Filter lokasi SLA"
                  className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer max-w-44"
                >
                  <option value="">Semua Lokasi</option>
                  {locationOptions.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc}
                    </option>
                  ))}
                </select>

                <select
                  value={categoryFilter}
                  onChange={(e) =>
                    setCategoryFilter(e.target.value as 'all' | DeviceCategory)
                  }
                  aria-label="Filter kategori SLA"
                  className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer"
                >
                  <option value="all">Semua Kategori</option>
                  {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
              </>
            )}

            {hasFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-[#F0F4F8] bg-slate-100 dark:bg-[#1A222D] rounded-md transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Error Banner */}
      {error && (
        <div className="mt-4 px-4 py-3 rounded-md border border-[#DC2626]/30 dark:border-[#BE123C]/35 bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/10 flex flex-wrap items-center justify-between gap-2 text-xs text-[#DC2626] dark:text-[#E15370]">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </span>
          <button
            type="button"
            onClick={() => fetchReport(false)}
            className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] dark:bg-[#BE123C] dark:hover:bg-[#9F1239] rounded-md cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* Main Content Table */}
      {loading && !report ? (
        <div className="py-6 space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-10 bg-slate-100 dark:bg-white/[0.04] rounded-md animate-pulse"
            />
          ))}
        </div>
      ) : activeTab === 'devices' ? (
        filteredDevices.length === 0 ? (
          <div className="py-14 text-center border-b border-slate-200 dark:border-white/[0.08]">
            <ShieldCheck className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <h3 className="mt-3 text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
              {hasFilters
                ? 'Tidak ada perangkat sesuai filter SLA'
                : 'Belum ada perangkat untuk dihitung SLA'}
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {hasFilters
                ? 'Ubah atau reset filter untuk melihat perangkat lainnya.'
                : 'Tambahkan perangkat jaringan terlebih dahulu agar ketersediaan SLA mulai terekam.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto smooth-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 pr-4">
                    <button
                      type="button"
                      onClick={() => toggleDeviceSort('name')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                    >
                      <span>Perangkat &amp; IP</span>
                      {renderSortIcon(deviceSortKey === 'name', deviceSortDir)}
                    </button>
                  </th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleDeviceSort('location')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                    >
                      <span>Lokasi</span>
                      {renderSortIcon(deviceSortKey === 'location', deviceSortDir)}
                    </button>
                  </th>
                  <th className="py-3 px-4">Kategori</th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleDeviceSort('sla')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                    >
                      <span>Uptime SLA</span>
                      {renderSortIcon(deviceSortKey === 'sla', deviceSortDir)}
                    </button>
                  </th>
                  <th className="py-3 px-4">Status SLA</th>
                  <th className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => toggleDeviceSort('downtime')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                    >
                      <span>Downtime</span>
                      {renderSortIcon(deviceSortKey === 'downtime', deviceSortDir)}
                    </button>
                  </th>
                  <th className="py-3 px-4">Sisa Budget</th>
                  <th className="py-3 pl-4 text-right">
                    <button
                      type="button"
                      onClick={() => toggleDeviceSort('incidents')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                    >
                      <span>Insiden / MTTR</span>
                      {renderSortIcon(deviceSortKey === 'incidents', deviceSortDir)}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                {filteredDevices.map((row) => {
                  const budget = row.remainingBudgetSeconds;
                  const budgetNeg = budget !== null && budget < 0;
                  return (
                    <tr
                      key={row.deviceId}
                      onClick={() => {
                        const target = deviceLookup.get(row.deviceId);
                        if (target && onInspectDevice) {
                          onInspectDevice(target);
                        }
                      }}
                      className="group hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                    >
                      <td className="py-3 pr-4">
                        <p className="font-semibold text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                          {row.name}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                          {row.ipAddress}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.location || 'Tanpa Lokasi'}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {getDeviceCategoryDisplay({
                          category: row.category,
                          switchType: row.switchType,
                        })}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`font-mono font-semibold tabular-nums w-[58px] ${
                              row.slaStatus === 'met'
                                ? 'text-[#1B6B3A] dark:text-[#2DD4BF]'
                                : row.slaStatus === 'breached'
                                  ? 'text-[#DC2626] dark:text-[#E15370]'
                                  : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {formatPct(row.uptimePct)}
                          </span>
                          <UptimeBar
                            pct={row.uptimePct}
                            status={row.slaStatus}
                            targetPct={targetPct}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <SlaStatusBadge status={row.slaStatus} />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                        <span
                          className={
                            row.downtimeSeconds > 0
                              ? 'text-[#DC2626] dark:text-[#E15370] font-medium'
                              : 'text-slate-600 dark:text-slate-400'
                          }
                        >
                          {row.uptimePct === null
                            ? '—'
                            : formatDurationCompact(row.downtimeSeconds)}
                        </span>
                        {row.isOngoingDown && (
                          <span className="ml-1.5 text-[10px] font-semibold uppercase text-[#DC2626] dark:text-[#E15370]">
                            aktif
                          </span>
                        )}
                      </td>
                      <td
                        className="py-3 px-4 whitespace-nowrap font-mono tabular-nums"
                        title={`Batas periode ini: ${formatDurationCompact(row.allowedDowntimeSeconds)} · Kuota 30 hari: ${formatDurationCompact(monthlyAllowanceSeconds)}`}
                      >
                        {budget === null ? (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        ) : (
                          <span
                            className={
                              budgetNeg
                                ? 'text-[#DC2626] dark:text-[#E15370] font-semibold'
                                : 'text-[#1B6B3A] dark:text-[#2DD4BF]'
                            }
                          >
                            {budgetNeg ? '-' : '+'}
                            {formatDurationCompact(Math.abs(budget))}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pl-4 text-right whitespace-nowrap font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span>{row.incidentCount}x</span>
                        <span className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {row.mttrSeconds !== null
                            ? formatDurationCompact(row.mttrSeconds)
                            : '—'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : filteredLocations.length === 0 ? (
        <div className="py-14 text-center border-b border-slate-200 dark:border-white/[0.08]">
          <MapPin className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <h3 className="mt-3 text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
            Tidak ada lokasi sesuai filter SLA
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Ubah atau reset filter untuk melihat rekap seluruh lokasi.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto smooth-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-3 pr-4">
                  <button
                    type="button"
                    onClick={() => toggleLocationSort('location')}
                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                  >
                    <span>Lokasi / Site</span>
                    {renderSortIcon(locationSortKey === 'location', locationSortDir)}
                  </button>
                </th>
                <th className="py-3 px-4">Unit Memenuhi</th>
                <th className="py-3 px-4">
                  <button
                    type="button"
                    onClick={() => toggleLocationSort('sla')}
                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                  >
                    <span>Rata-rata SLA</span>
                    {renderSortIcon(locationSortKey === 'sla', locationSortDir)}
                  </button>
                </th>
                <th className="py-3 px-4">Status SLA</th>
                <th className="py-3 px-4">
                  <button
                    type="button"
                    onClick={() => toggleLocationSort('siteOutage')}
                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                  >
                    <span>Site Putus Total</span>
                    {renderSortIcon(locationSortKey === 'siteOutage', locationSortDir)}
                  </button>
                </th>
                <th className="py-3 px-4">
                  <button
                    type="button"
                    onClick={() => toggleLocationSort('downtime')}
                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                  >
                    <span>Total Downtime Unit</span>
                    {renderSortIcon(locationSortKey === 'downtime', locationSortDir)}
                  </button>
                </th>
                <th className="py-3 pl-4 text-right">
                  <button
                    type="button"
                    onClick={() => toggleLocationSort('incidents')}
                    className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-[#F0F4F8] cursor-pointer"
                  >
                    <span>Insiden / MTTR</span>
                    {renderSortIcon(locationSortKey === 'incidents', locationSortDir)}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
              {filteredLocations.map((loc) => (
                <tr
                  key={loc.location}
                  onClick={() => {
                    setLocationFilter(loc.location);
                    setActiveTab('devices');
                  }}
                  title="Klik untuk melihat detail SLA tiap perangkat di lokasi ini"
                  className="group hover:bg-slate-50 dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                >
                  <td className="py-3 pr-4">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-[#F0F4F8] group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] transition-colors">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#0A589C] dark:group-hover:text-[#60A5FA] shrink-0" />
                      <span>{loc.location}</span>
                    </span>
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                    <span className="text-slate-900 dark:text-[#F0F4F8] font-semibold">
                      {loc.metCount}/{loc.deviceCount}
                    </span>
                    {loc.breachedCount > 0 && (
                      <span className="ml-2 text-[10.5px] font-semibold text-[#DC2626] dark:text-[#E15370]">
                        ({loc.breachedCount} gagal)
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`font-mono font-semibold tabular-nums w-[58px] ${
                          loc.slaStatus === 'met'
                            ? 'text-[#1B6B3A] dark:text-[#2DD4BF]'
                            : loc.slaStatus === 'breached'
                              ? 'text-[#DC2626] dark:text-[#E15370]'
                              : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {formatPct(loc.uptimePct)}
                      </span>
                      <UptimeBar
                        pct={loc.uptimePct}
                        status={loc.slaStatus}
                        targetPct={targetPct}
                      />
                    </div>
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <SlaStatusBadge status={loc.slaStatus} />
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                    <span
                      className={
                        loc.siteOutageSeconds > 0
                          ? 'text-[#DC2626] dark:text-[#E15370] font-semibold'
                          : 'text-slate-600 dark:text-slate-400'
                      }
                    >
                      {loc.uptimePct === null
                        ? '—'
                        : formatDurationCompact(loc.siteOutageSeconds)}
                    </span>
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {loc.uptimePct === null
                      ? '—'
                      : formatDurationCompact(loc.totalDeviceDowntimeSeconds)}
                  </td>
                  <td className="py-3 pl-4 text-right whitespace-nowrap font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span>{loc.incidentCount}x</span>
                    <span className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {loc.mttrSeconds !== null
                        ? formatDurationCompact(loc.mttrSeconds)
                        : '—'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Transparent Calculation Footer Note */}
      {report && (
        <p className="pt-3.5 border-t border-slate-200 dark:border-white/[0.08] text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed tabular-nums">
          Mode <strong className="font-semibold text-slate-700 dark:text-slate-200">{report.mode === 'monitored' ? 'Waktu Terpantau Aktif' : 'Periode Penuh'}</strong>
          {' · '}
          Periode {formatIsoDateTimeWib(report.from)} s/d {formatIsoDateTimeWib(report.to)} WIB
          {' · '}
          {report.mode === 'monitored'
            ? 'Jeda saat server lokal mati otomatis dikecualikan agar tidak merusak persentase SLA.'
            : 'Menghitung terhadap seluruh durasi kalender (ideal untuk server 24/7).'}
          {' '}
          Target <strong className="font-medium text-slate-600 dark:text-slate-300">{String(report.targetPct).replace('.', ',')}%</strong> setara maks. downtime{' '}
          <strong className="font-medium text-slate-600 dark:text-slate-300">{formatDurationCompact(report.monthlyAllowanceSeconds)}</strong> per bulan (30 hari / 720 jam).{' '}
          <strong className="font-medium text-slate-600 dark:text-slate-300">Sisa Budget</strong> dihitung proporsional terhadap durasi terpantau periode ini.
        </p>
      )}
    </div>
  );
}
