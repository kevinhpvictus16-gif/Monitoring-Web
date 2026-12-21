import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  Network,
  RefreshCw,
  Router,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  computePercentile95,
  formatDateTime,
  formatTrafficBytes,
  formatTrafficMbps,
  normalizeDeviceCategory,
  type CounterWidth,
  type Device,
  type RouterInterface,
  type RouterTrafficResponse,
  type TrafficInterfaceStats,
  type TrafficSamplePoint,
  type UserRole,
} from '../types/monitoring';
import {
  BidirectionalTrafficChart,
  type BidirectionalTrafficChartHandle,
  type VisibleTimeRange,
} from './BidirectionalTrafficChart';
import { DeviceStatusIndicator, RouterSnmpBadge } from './StatusIndicator';

interface TrafficViewProps {
  devices: Device[];
  selectedRouterId: number | null;
  onSelectRouterId: (id: number | null) => void;
  userRole: UserRole;
  onOpenAddModal: () => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type RangePreset = '1h' | '6h' | '24h' | '7d' | 'custom';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getRangeFromPreset(preset: Exclude<RangePreset, 'custom'>): {
  from: Date;
  to: Date;
} {
  const to = new Date();
  const hoursMap: Record<Exclude<RangePreset, 'custom'>, number> = {
    '1h': 1,
    '6h': 6,
    '24h': 24,
    '7d': 24 * 7,
  };
  const from = new Date(to.getTime() - hoursMap[preset] * 3600 * 1000);
  return { from, to };
}

function formatRangeSummary(fromIso: string, toIso: string): string {
  const fmt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  return `${fmt(fromIso)}  ->  ${fmt(toIso)}`;
}

function formatZoomWindowLabel(startMs: number, endMs: number): string {
  const sameDay =
    new Date(startMs).toDateString() === new Date(endMs).toDateString();
  const fmt = (ms: number) => {
    const d = new Date(ms);
    if (sameDay) {
      return d.toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };
  return `${fmt(startMs)} - ${fmt(endMs)}`;
}

function computeVisibleTrafficStats(
  samples: TrafficSamplePoint[],
  range: VisibleTimeRange,
  iface: Pick<RouterInterface, 'speedMbps' | 'lastIntervalSec' | 'lastCounterWidth'>,
): TrafficInterfaceStats {
  const inValues: number[] = [];
  const outValues: number[] = [];
  let sumIn = 0;
  let sumOut = 0;
  let maxIn: number | null = null;
  let maxOut: number | null = null;
  let currentIn: number | null = null;
  let currentOut: number | null = null;
  let totalInBytes = 0;
  let totalOutBytes = 0;
  let totalInErrors = 0;
  let totalOutErrors = 0;
  let gapCount = 0;
  let sampleCount = 0;
  let latestIntervalSec: number | null = iface.lastIntervalSec;
  let latestCounterWidth: CounterWidth | null = iface.lastCounterWidth;

  for (const pt of samples) {
    const ts = new Date(pt.recordedAt).getTime();
    if (!Number.isFinite(ts) || ts < range.startMs || ts > range.endMs) continue;
    if (pt.counterWidth) latestCounterWidth = pt.counterWidth;
    if (pt.intervalSec !== null && pt.intervalSec !== undefined && Number.isFinite(pt.intervalSec)) {
      latestIntervalSec = pt.intervalSec;
    }

    if (pt.inBps === null && pt.outBps === null) {
      gapCount++;
      continue;
    }

    sampleCount++;
    const effectiveInterval =
      pt.intervalSec !== null && pt.intervalSec !== undefined && pt.intervalSec > 0
        ? pt.intervalSec
        : 60;

    if (pt.inBps !== null) {
      sumIn += pt.inBps;
      inValues.push(pt.inBps);
      if (maxIn === null || pt.inBps > maxIn) maxIn = pt.inBps;
      currentIn = pt.inBps;
      if (pt.inBytes !== null && pt.inBytes !== undefined && Number.isFinite(pt.inBytes)) {
        totalInBytes += Math.max(0, pt.inBytes);
      } else {
        totalInBytes += Math.max(0, Math.round((pt.inBps * effectiveInterval) / 8));
      }
    }
    if (pt.outBps !== null) {
      sumOut += pt.outBps;
      outValues.push(pt.outBps);
      if (maxOut === null || pt.outBps > maxOut) maxOut = pt.outBps;
      currentOut = pt.outBps;
      if (pt.outBytes !== null && pt.outBytes !== undefined && Number.isFinite(pt.outBytes)) {
        totalOutBytes += Math.max(0, pt.outBytes);
      } else {
        totalOutBytes += Math.max(0, Math.round((pt.outBps * effectiveInterval) / 8));
      }
    }
    if (pt.inErrors && pt.inErrors > 0) totalInErrors += pt.inErrors;
    if (pt.outErrors && pt.outErrors > 0) totalOutErrors += pt.outErrors;
  }

  const avgIn =
    inValues.length > 0 ? Math.round((sumIn / inValues.length) * 100) / 100 : null;
  const avgOut =
    outValues.length > 0 ? Math.round((sumOut / outValues.length) * 100) / 100 : null;
  const capacityBps =
    iface.speedMbps && iface.speedMbps > 0 ? iface.speedMbps * 1_000_000 : null;
  const pct = (bps: number | null) =>
    bps !== null && capacityBps
      ? Math.round((bps / capacityBps) * 10_000) / 100
      : null;

  return {
    currentInBps: currentIn,
    currentOutBps: currentOut,
    avgInBps: avgIn,
    avgOutBps: avgOut,
    maxInBps: maxIn,
    maxOutBps: maxOut,
    p95InBps: computePercentile95(inValues),
    p95OutBps: computePercentile95(outValues),
    totalInBytes: Math.round(totalInBytes),
    totalOutBytes: Math.round(totalOutBytes),
    avgUtilInPct: pct(avgIn),
    avgUtilOutPct: pct(avgOut),
    peakUtilInPct: pct(maxIn),
    peakUtilOutPct: pct(maxOut),
    totalInErrors: Math.round(totalInErrors),
    totalOutErrors: Math.round(totalOutErrors),
    sampleCount,
    gapCount,
    lastIntervalSec: latestIntervalSec,
    counterWidth: latestCounterWidth,
  };
}

export function TrafficView({
  devices,
  selectedRouterId,
  onSelectRouterId,
  userRole,
  onOpenAddModal,
  onNotify,
}: TrafficViewProps) {
  const routers = useMemo(
    () =>
      devices
        .filter((d) => normalizeDeviceCategory(d.category) === 'router')
        .sort((a, b) => a.name.localeCompare(b.name, 'id')),
    [devices],
  );

  const activeRouter = useMemo(() => {
    if (routers.length === 0) return null;
    if (selectedRouterId) {
      const matched = routers.find((r) => r.id === selectedRouterId);
      if (matched) return matched;
    }
    return routers[0];
  }, [routers, selectedRouterId]);

  const activeRouterId = activeRouter?.id ?? null;
  const activeRouterMode = activeRouter?.probeMode ?? null;
  const activeRouterProfile = activeRouter?.monitorProfile ?? null;

  useEffect(() => {
    if (activeRouter && activeRouter.id !== selectedRouterId) {
      onSelectRouterId(activeRouter.id);
    }
  }, [activeRouter, selectedRouterId, onSelectRouterId]);

  const [preset, setPreset] = useState<RangePreset>('24h');
  const [customFrom, setCustomFrom] = useState(() => {
    const { from } = getRangeFromPreset('24h');
    return toLocalDateTimeInput(from);
  });
  const [customTo, setCustomTo] = useState(() => {
    const { to } = getRangeFromPreset('24h');
    return toLocalDateTimeInput(to);
  });
  const [appliedCustomRange, setAppliedCustomRange] = useState<{
    from: Date;
    to: Date;
  } | null>(null);
  const [showCustomPicker, setShowCustomPicker] = useState(false);

  const [trafficData, setTrafficData] = useState<RouterTrafficResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomByIf, setZoomByIf] = useState<Record<number, VisibleTimeRange>>({});
  const [syncMetricsToZoom, setSyncMetricsToZoom] = useState(true);
  const chartRefs = useRef<Record<number, BidirectionalTrafficChartHandle | null>>({});
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Interface selector drawer/panel state
  const [interfaceModalOpen, setInterfaceModalOpen] = useState(false);
  const [draftMonitored, setDraftMonitored] = useState<Set<number>>(new Set());
  const [discovering, setDiscovering] = useState(false);
  const [savingInterfaces, setSavingInterfaces] = useState(false);

  useEffect(() => {
    setZoomByIf({});
    setError(null);
    setInterfaceModalOpen(false);
    setTrafficData((prev) => (prev && prev.router.id === activeRouterId ? prev : null));
  }, [activeRouterId]);

  useEffect(() => {
    if (!interfaceModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInterfaceModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [interfaceModalOpen]);

  const activeWindow = useMemo(() => {
    if (preset === 'custom' && appliedCustomRange) {
      return appliedCustomRange;
    }
    return getRangeFromPreset(preset === 'custom' ? '24h' : preset);
  }, [preset, appliedCustomRange]);

  const loadTraffic = useCallback(
    async (silent = false) => {
      if (!activeRouterId) {
        abortControllerRef.current?.abort();
        setTrafficData(null);
        setLoading(false);
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqSeq = ++requestSeqRef.current;

      if (!silent) setLoading(true);
      setError(null);
      try {
        const { from, to } =
          preset === 'custom' && appliedCustomRange
            ? appliedCustomRange
            : getRangeFromPreset(preset === 'custom' ? '24h' : preset);
        const params = new URLSearchParams({
          from: from.toISOString(),
          to: to.toISOString(),
        });
        const res = await authFetch(
          `/api/traffic/router/${activeRouterId}?${params.toString()}`,
          { signal: controller.signal },
        );
        const data = await res.json().catch(() => ({}));
        if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
        if (!res.ok) {
          setError(data.error ?? 'Gagal memuat data traffic router.');
          return;
        }
        const payload = data as RouterTrafficResponse;
        if (payload.router?.id !== activeRouterId) return;
        setTrafficData(payload);
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (reqSeq === requestSeqRef.current) {
          setError('Gagal menghubungi server untuk membaca traffic router.');
        }
      } finally {
        if (!silent && reqSeq === requestSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [activeRouterId, activeRouterMode, activeRouterProfile, preset, appliedCustomRange],
  );

  useEffect(() => {
    loadTraffic(false);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadTraffic]);

  // Auto-refresh charts every 60s when watching live presets
  useEffect(() => {
    if (!activeRouterId || preset === 'custom') return;
    const timer = setInterval(() => {
      loadTraffic(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [activeRouterId, preset, loadTraffic]);

  const openInterfaceManager = () => {
    const matched =
      trafficData && trafficData.router.id === activeRouterId ? trafficData : null;
    const currentIfs = matched?.interfaces ?? [];
    setDraftMonitored(
      new Set(currentIfs.filter((i) => i.monitored).map((i) => i.ifIndex)),
    );
    setInterfaceModalOpen(true);
  };

  const handleDiscoverInterfaces = async () => {
    if (!activeRouter) return;
    setDiscovering(true);
    try {
      const res = await authFetch(
        `/api/devices/${activeRouter.id}/interfaces/discover`,
        { method: 'POST' },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify?.(data.error ?? 'Gagal memindai interface SNMP.', 'error');
        return;
      }
      const nextIfs: RouterInterface[] = Array.isArray(data.interfaces)
        ? data.interfaces
        : [];
      setDraftMonitored(
        new Set(nextIfs.filter((i) => i.monitored).map((i) => i.ifIndex)),
      );
      if (data.warning) {
        onNotify?.(data.warning, 'info');
      } else {
        onNotify?.(
          `${nextIfs.length} interface berhasil dipindai dari ${activeRouter.name}.`,
          'success',
        );
      }
      await loadTraffic(true);
    } catch {
      onNotify?.('Gagal memindai interface router.', 'error');
    } finally {
      setDiscovering(false);
    }
  };

  const handleSaveMonitoredInterfaces = async () => {
    if (!activeRouter) return;
    setSavingInterfaces(true);
    try {
      const res = await authFetch(`/api/devices/${activeRouter.id}/interfaces`, {
        method: 'PATCH',
        body: JSON.stringify({
          monitoredIfIndices: [...draftMonitored],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotify?.(data.error ?? 'Gagal menyimpan pilihan interface.', 'error');
        return;
      }
      setInterfaceModalOpen(false);
      onNotify?.('Interface terpantau berhasil diperbarui.', 'success');
      await loadTraffic(false);
    } catch {
      onNotify?.('Gagal menyimpan pilihan interface.', 'error');
    } finally {
      setSavingInterfaces(false);
    }
  };

  const applyCustomRange = () => {
    const f = new Date(customFrom);
    const t = new Date(customTo);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) {
      onNotify?.('Format tanggal dan jam tidak valid.', 'error');
      return;
    }
    if (f >= t) {
      onNotify?.('Waktu awal harus lebih awal dari waktu akhir.', 'error');
      return;
    }
    setAppliedCustomRange({ from: f, to: t });
    setPreset('custom');
    setShowCustomPicker(false);
  };

  if (routers.length === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 text-center max-w-2xl mx-auto">
        <div className="w-11 h-11 rounded-xl bg-slate-100 text-[#0A589C] dark:bg-[#182840] dark:text-[#60A5FA] flex items-center justify-center mx-auto mb-3">
          <Router className="w-5 h-5" />
        </div>
        <h2 className="text-base font-display font-bold text-[#1E293B]">
          Belum Ada Router Terdaftar
        </h2>
        <p className="text-xs text-slate-600 mt-1.5 max-w-md mx-auto leading-relaxed">
          Grafik traffic antarmuka khusus menampilkan perangkat dengan kategori Router.
          Tambahkan Router dengan profil SNMP atau aktifkan data simulasi lab terlebih dahulu.
        </p>
        {userRole === 'admin' && (
          <button
            type="button"
            onClick={onOpenAddModal}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] rounded-lg transition-colors cursor-pointer"
          >
            <span>Tambah Router</span>
          </button>
        )}
      </div>
    );
  }

  const matchedTrafficData =
    trafficData && activeRouter && trafficData.router.id === activeRouter.id
      ? trafficData
      : null;
  const allInterfaces = matchedTrafficData?.interfaces ?? [];
  const monitoredSeries = matchedTrafficData?.series ?? [];
  const displayedRangeText = matchedTrafficData
    ? formatRangeSummary(matchedTrafficData.from, matchedTrafficData.to)
    : formatRangeSummary(
        activeWindow.from.toISOString(),
        activeWindow.to.toISOString(),
      );

  return (
    <div className="space-y-5">
      {/* Top Filter Bar (Mentor Reference Style: Date & Time Range + Host Selector) */}
      <section
        aria-label="Filter rentang waktu dan host router"
        className="bg-white border border-[#E2E8F0] rounded-xl p-4 sm:p-5 space-y-4"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          {/* Date & Time Range Block */}
          <div className="lg:col-span-5 space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <Calendar className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
              <span>Date &amp; Time Range</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="flex-1 min-w-[230px] px-3 py-2 rounded-lg border border-[#E2E8F0] bg-slate-50/80 dark:bg-[#0D1A2B] text-xs font-mono text-[#1E293B] tabular-nums truncate"
                title={displayedRangeText}
              >
                {displayedRangeText}
              </div>
              <button
                type="button"
                onClick={() => setShowCustomPicker((v) => !v)}
                aria-expanded={showCustomPicker}
                className="px-3 py-2 text-xs font-medium text-[#1E293B] bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:bg-[#182840] dark:hover:bg-[#1E314D] transition-colors cursor-pointer shrink-0 min-h-[36px]"
              >
                Rentang Bebas
              </button>
            </div>
          </div>

          {/* Host Selector Block */}
          <div className="lg:col-span-4 space-y-1.5">
            <label
              htmlFor="traffic-host-select"
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"
            >
              <Router className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
              <span>Host (Router)</span>
            </label>
            <select
              id="traffic-host-select"
              value={activeRouter?.id ?? ''}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                if (Number.isInteger(nextId) && nextId > 0) {
                  onSelectRouterId(nextId);
                }
              }}
              className="w-full px-3 py-2 rounded-lg border border-[#E2E8F0] bg-white dark:bg-[#0D1A2B] text-xs font-semibold text-[#1E293B] focus:outline-none focus:ring-2 focus:ring-[#0A589C]/30 cursor-pointer min-h-[36px]"
            >
              {routers.map((router) => (
                <option key={router.id} value={router.id}>
                  {router.name} ({router.ipAddress})
                </option>
              ))}
            </select>
          </div>

          {/* Actions Block */}
          <div className="lg:col-span-3 flex flex-wrap items-center lg:justify-end gap-2">
            <button
              type="button"
              onClick={openInterfaceManager}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#1E293B] bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:bg-[#182840] dark:hover:bg-[#1E314D] transition-colors cursor-pointer min-h-[36px]"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
              <span>
                Interface ({monitoredSeries.length}/{allInterfaces.length})
              </span>
            </button>
            <button
              type="button"
              onClick={() => loadTraffic(false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] disabled:opacity-60 rounded-lg transition-colors cursor-pointer min-h-[36px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>

        {/* Preset Strip + Router Status Summary */}
        <div className="pt-3 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Preset rentang waktu">
            {(
              [
                { id: '1h', label: '1 Jam' },
                { id: '6h', label: '6 Jam' },
                { id: '24h', label: '24 Jam' },
                { id: '7d', label: '7 Hari' },
              ] as const
            ).map((opt) => {
              const active = preset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setPreset(opt.id);
                    setShowCustomPicker(false);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0A589C] text-white border-[#0A589C] dark:bg-[#1B2D47] dark:text-[#F2B705] dark:border-[#E5980A]/60 font-semibold'
                      : 'bg-white text-slate-700 border-[#E2E8F0] hover:bg-slate-50 dark:bg-[#182840] dark:text-slate-300 dark:hover:bg-[#1E314D]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setShowCustomPicker((v) => !v)}
              aria-expanded={showCustomPicker}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                preset === 'custom'
                  ? 'bg-[#0A589C] text-white border-[#0A589C] dark:bg-[#1B2D47] dark:text-[#F2B705] dark:border-[#E5980A]/60 font-semibold'
                  : 'bg-white text-slate-700 border-[#E2E8F0] hover:bg-slate-50 dark:bg-[#182840] dark:text-slate-300 dark:hover:bg-[#1E314D]'
              }`}
            >
              Rentang Bebas
            </button>
          </div>

          {activeRouter && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
              <DeviceStatusIndicator status={activeRouter.lastStatus} />
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              {activeRouter.monitorProfile === 'snmp' ? (
                <RouterSnmpBadge status={activeRouter.snmpStatus} />
              ) : (
                <span className="text-slate-500">Profil Internet/WAN (SNMP nonaktif)</span>
              )}
              <span aria-hidden="true" className="text-slate-300 hidden sm:inline">
                |
              </span>
              <span className="hidden sm:inline font-mono tabular-nums text-slate-500">
                Detik :00 tiap menit · Batas celah 120d
              </span>
            </div>
          )}
        </div>

        {/* Custom Date & Time Picker Drawer */}
        {showCustomPicker && (
          <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div className="space-y-1">
                <label htmlFor="traffic-from-dt" className="block text-xs font-medium text-slate-600">
                  Dari Tanggal &amp; Jam
                </label>
                <input
                  id="traffic-from-dt"
                  type="datetime-local"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B]"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="traffic-to-dt" className="block text-xs font-medium text-slate-600">
                  Sampai Tanggal &amp; Jam
                </label>
                <input
                  id="traffic-to-dt"
                  type="datetime-local"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={applyCustomRange}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#1B6B3A] hover:bg-[#15542E] rounded-lg cursor-pointer"
                >
                  Terapkan Rentang
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomPicker(false)}
                  className="px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:bg-[#182840] cursor-pointer"
                >
                  Batal
                </button>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              Pilih rentang waktu bebas untuk perbandingan (contoh: 13:00 sampai 14:00 pada tanggal yang sama). Metrik rata-rata, maksimum, 95th percentile, dan total byte akan dihitung untuk rentang tersebut.
            </p>
          </div>
        )}
      </section>

      {/* Error State */}
      {error && (
        <div className="bg-red-50 border border-red-200 dark:bg-red-950/40 dark:border-red-900 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-red-800 dark:text-red-200">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => loadTraffic(false)}
            className="px-3 py-1.5 text-xs font-semibold text-red-800 bg-white border border-red-300 rounded-lg hover:bg-red-50 dark:bg-[#182840] dark:text-red-200 dark:border-red-800 cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !matchedTrafficData && (
        <div className="space-y-4" aria-label="Memuat grafik traffic router">
          {[1, 2].map((idx) => (
            <div
              key={idx}
              className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4 animate-pulse"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="h-4 w-56 bg-slate-200 dark:bg-[#1E2F47] rounded" />
                <div className="h-4 w-44 bg-slate-200 dark:bg-[#1E2F47] rounded" />
              </div>
              <div className="h-[280px] w-full bg-slate-100 dark:bg-[#0D1A2B] rounded-lg" />
            </div>
          ))}
        </div>
      )}

      {/* Empty Interface State */}
      {!loading && activeRouter && matchedTrafficData && monitoredSeries.length === 0 && (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center space-y-3">
          <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-[#182840] text-[#0A589C] dark:text-[#60A5FA] flex items-center justify-center mx-auto">
            <Network className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-display font-bold text-[#1E293B]">
            {allInterfaces.length === 0
              ? 'Belum Ada Interface Terdeteksi pada Router Ini'
              : 'Belum Ada Interface yang Dipilih untuk Dipantau'}
          </h3>
          <p className="text-xs text-slate-600 max-w-lg mx-auto leading-relaxed">
            {activeRouter.monitorProfile !== 'snmp' &&
            activeRouter.probeMode !== 'simulation'
              ? 'Router ini sedang memakai profil Internet/WAN (SNMP nonaktif). Ubah ke profil SNMP Router di menu Perangkat Jaringan untuk membaca traffic port fisik.'
              : allInterfaces.length === 0
                ? 'Jalankan Scan Interface SNMP untuk membaca daftar port fisik (ether1, sfp, uplink) dari router ini.'
                : 'Pilih satu atau lebih interface fisik melalui tombol Interface agar grafik traffic 60 detik mulai direkam.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {userRole === 'admin' &&
              (activeRouter.monitorProfile === 'snmp' ||
                activeRouter.probeMode === 'simulation') && (
                <button
                  type="button"
                  onClick={handleDiscoverInterfaces}
                  disabled={discovering}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] rounded-lg cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                  <span>{discovering ? 'Memindai SNMP...' : 'Scan Interface SNMP'}</span>
                </button>
              )}
            {allInterfaces.length > 0 && (
              <button
                type="button"
                onClick={openInterfaceManager}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#1E293B] bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:bg-[#182840] cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Pilih Interface</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Wide Graph Card per Monitored Physical Interface (Opsi 1) */}
      {monitoredSeries.map(({ interface: iface, samples, stats }) => {
        const isUp = iface.operStatus === 'up';
        const isDown = iface.operStatus === 'down';
        const zoomState = zoomByIf[iface.ifIndex];
        const isChartZoomed = Boolean(zoomState?.isZoomed);
        const displayedStats =
          isChartZoomed && syncMetricsToZoom && zoomState
            ? computeVisibleTrafficStats(samples, zoomState, iface)
            : stats;
        const effectiveCounterWidth = displayedStats.counterWidth ?? iface.lastCounterWidth;
        const effectiveIntervalSec =
          displayedStats.lastIntervalSec ?? iface.lastIntervalSec;

        return (
          <article
            key={`${activeRouter?.id ?? 'none'}-${iface.ifIndex}`}
            className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden"
          >
            {/* Card Header matching Mentor Reference: Left "Traffic - <label>", Right "<label> @ <IP>" */}
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <h2 className="text-sm font-display font-bold text-[#1E293B] truncate">
                  Traffic - {iface.displayLabel}
                </h2>
                <span
                  className={`text-[11px] font-semibold uppercase tracking-wide ${
                    isUp
                      ? 'text-[#16A34A] dark:text-[#4ADE80]'
                      : isDown
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-slate-500'
                  }`}
                >
                  {isUp ? 'Link UP' : isDown ? 'Link DOWN' : 'Status ?'}
                </span>
                {iface.speedMbps ? (
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    · {iface.speedMbps >= 1000 ? `${iface.speedMbps / 1000} Gbps` : `${iface.speedMbps} Mbps`}
                  </span>
                ) : null}
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  · ifIndex {iface.ifIndex}
                </span>
                {effectiveCounterWidth && (
                  <span
                    className={`text-[11px] font-mono tabular-nums ${
                      effectiveCounterWidth === '32bit'
                        ? 'text-amber-700 dark:text-amber-400 font-semibold'
                        : 'text-slate-500'
                    }`}
                    title={
                      effectiveCounterWidth === '32bit'
                        ? 'Fallback ke counter 32-bit (ifInOctets/ifOutOctets) karena counter 64-bit tidak tersedia'
                        : 'Menggunakan counter 64-bit (ifHCInOctets/ifHCOutOctets)'
                    }
                  >
                    · {effectiveCounterWidth === '32bit' ? '32-bit (fallback)' : '64-bit'}
                  </span>
                )}
              </div>

              <p className="text-xs font-mono font-semibold text-[#1E293B] tabular-nums">
                {iface.displayLabel} @ {activeRouter?.ipAddress}
              </p>
            </div>

            {/* Chart Area */}
            <div className="px-3 sm:px-5 pt-2.5 pb-2">
              {samples.length > 0 && (
                <div className="px-1 pb-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="tabular-nums">
                    {isChartZoomed && zoomState
                      ? `Rentang terlihat: ${formatZoomWindowLabel(zoomState.startMs, zoomState.endMs)} · Geser grafik untuk pan`
                      : 'Ctrl + Scroll untuk zoom'}
                  </span>
                  <div className="flex items-center gap-2.5">
                    {isChartZoomed && (
                      <button
                        type="button"
                        onClick={() => setSyncMetricsToZoom((v) => !v)}
                        className="text-[11px] font-medium text-slate-500 hover:text-[#1E293B] dark:hover:text-slate-200 underline-offset-2 hover:underline cursor-pointer"
                      >
                        {syncMetricsToZoom ? 'Metrik: rentang zoom' : 'Metrik: rentang penuh'}
                      </button>
                    )}
                    <span className="font-mono tabular-nums text-slate-500">
                      {isChartZoomed && zoomState ? `${zoomState.scale.toFixed(1)}x` : '1x'}
                    </span>
                    {isChartZoomed && (
                      <button
                        type="button"
                        onClick={() => chartRefs.current[iface.ifIndex]?.resetZoom()}
                        className="px-2 py-0.5 text-[11px] font-medium text-[#1E293B] bg-slate-100 hover:bg-slate-200 border border-[#E2E8F0] dark:text-slate-200 dark:bg-[#182840] dark:hover:bg-[#1E314D] dark:border-[#2C4364] rounded transition-colors cursor-pointer"
                      >
                        Reset Zoom
                      </button>
                    )}
                  </div>
                </div>
              )}

              {samples.length === 0 ? (
                <div className="h-[240px] flex flex-col items-center justify-center text-center px-4">
                  <p className="text-xs font-semibold text-slate-700">
                    Belum ada sampel traffic pada rentang waktu ini
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md">
                    Kolektor mencatat counter 64-bit setiap 60 detik. Sampel pertama membutuhkan 2 siklus (sekitar 60 detik) untuk menghitung laju bps akurat.
                  </p>
                </div>
              ) : (
                <BidirectionalTrafficChart
                  ref={(instance) => {
                    chartRefs.current[iface.ifIndex] = instance;
                  }}
                  samples={samples}
                  fromIso={matchedTrafficData?.from ?? activeWindow.from.toISOString()}
                  toIso={matchedTrafficData?.to ?? activeWindow.to.toISOString()}
                  speedMbps={iface.speedMbps}
                  height={290}
                  onVisibleRangeChange={(range) => {
                    setZoomByIf((prev) => ({
                      ...prev,
                      [iface.ifIndex]: range,
                    }));
                  }}
                />
              )}

              {/* Bottom Centered Legend matching Reference Screenshot */}
              <div className="flex flex-wrap items-center justify-center gap-6 py-2 text-xs font-semibold">
                <span className="inline-flex items-center gap-2 text-[#1E293B]">
                  <span className="inline-flex items-center" aria-hidden="true">
                    <span className="w-4 h-0.5 bg-[#10B981] dark:bg-[#22C55E]" />
                    <span className="w-2.5 h-2.5 rounded-full bg-[#10B981] dark:bg-[#22C55E] -ml-2" />
                  </span>
                  <span>IN (Download)</span>
                </span>
                <span className="inline-flex items-center gap-2 text-[#1E293B]">
                  <span className="inline-flex items-center" aria-hidden="true">
                    <span className="w-4 h-0.5 bg-[#3B82F6] dark:bg-[#60A5FA]" />
                    <span className="w-2.5 h-2.5 rounded-full bg-[#3B82F6] dark:bg-[#60A5FA] -ml-2" />
                  </span>
                  <span>OUT (Upload)</span>
                </span>
              </div>
            </div>

            {/* Compact Tabular Summary Metrics Strip */}
            <div className="border-t border-[#E2E8F0] overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-slate-50/70 dark:bg-[#0D1A2B]/60 text-[11px] font-semibold text-slate-500">
                    <th className="px-5 py-2">Arah</th>
                    <th className="px-3.5 py-2 text-right">Saat Ini</th>
                    <th className="px-3.5 py-2 text-right">Rata-rata</th>
                    <th className="px-3.5 py-2 text-right">Maksimum</th>
                    <th className="px-3.5 py-2 text-right">95th Percentile</th>
                    <th className="px-3.5 py-2 text-right">Total Byte</th>
                    <th className="px-3.5 py-2 text-right">Utilisasi</th>
                    <th className="px-5 py-2 text-right">Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                  <tr>
                    <td className="px-5 py-2 font-sans font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                      IN (Masuk)
                    </td>
                    <td className="px-3.5 py-2 text-right font-semibold text-[#1E293B]">
                      {formatTrafficMbps(displayedStats.currentInBps)}
                    </td>
                    <td className="px-3.5 py-2 text-right text-slate-600">
                      {formatTrafficMbps(displayedStats.avgInBps)}
                    </td>
                    <td className="px-3.5 py-2 text-right font-semibold text-[#1E293B]">
                      {formatTrafficMbps(displayedStats.maxInBps)}
                    </td>
                    <td className="px-3.5 py-2 text-right text-slate-600">
                      {formatTrafficMbps(displayedStats.p95InBps)}
                    </td>
                    <td
                      className="px-3.5 py-2 text-right text-slate-600"
                      title={`${displayedStats.totalInBytes.toLocaleString('id-ID')} byte`}
                    >
                      {formatTrafficBytes(displayedStats.totalInBytes)}
                    </td>
                    <td className="px-3.5 py-2 text-right text-slate-600">
                      {displayedStats.peakUtilInPct !== null
                        ? `${displayedStats.peakUtilInPct.toFixed(1)}%`
                        : '-'}
                    </td>
                    <td className="px-5 py-2 text-right text-slate-600">
                      {displayedStats.totalInErrors}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-5 py-2 font-sans font-semibold text-[#0A589C] dark:text-[#60A5FA]">
                      OUT (Keluar)
                    </td>
                    <td className="px-3.5 py-2 text-right font-semibold text-[#1E293B]">
                      {formatTrafficMbps(displayedStats.currentOutBps)}
                    </td>
                    <td className="px-3.5 py-2 text-right text-slate-600">
                      {formatTrafficMbps(displayedStats.avgOutBps)}
                    </td>
                    <td className="px-3.5 py-2 text-right font-semibold text-[#1E293B]">
                      {formatTrafficMbps(displayedStats.maxOutBps)}
                    </td>
                    <td className="px-3.5 py-2 text-right text-slate-600">
                      {formatTrafficMbps(displayedStats.p95OutBps)}
                    </td>
                    <td
                      className="px-3.5 py-2 text-right text-slate-600"
                      title={`${displayedStats.totalOutBytes.toLocaleString('id-ID')} byte`}
                    >
                      {formatTrafficBytes(displayedStats.totalOutBytes)}
                    </td>
                    <td className="px-3.5 py-2 text-right text-slate-600">
                      {displayedStats.peakUtilOutPct !== null
                        ? `${displayedStats.peakUtilOutPct.toFixed(1)}%`
                        : '-'}
                    </td>
                    <td className="px-5 py-2 text-right text-slate-600">
                      {displayedStats.totalOutErrors}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="px-5 py-2 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span className="font-mono tabular-nums">
                  {displayedStats.sampleCount} sampel valid{' '}
                  {isChartZoomed && syncMetricsToZoom ? 'pada rentang zoom' : 'tercatat'}
                  {displayedStats.gapCount > 0
                    ? ` · ${displayedStats.gapCount} celah data`
                    : ''}
                  {effectiveCounterWidth
                    ? ` · Counter ${effectiveCounterWidth === '32bit' ? '32-bit (fallback)' : '64-bit'}`
                    : ''}
                </span>
                <span className="font-mono tabular-nums">
                  Pembacaan terakhir: {formatDateTime(iface.lastSampledAt)} · Interval:{' '}
                  {effectiveIntervalSec !== null
                    ? `${effectiveIntervalSec.toFixed(1)} detik`
                    : '-'}
                </span>
              </div>
            </div>
          </article>
        );
      })}

      {/* Interface Manager Modal */}
      {interfaceModalOpen && activeRouter && (
        <div
          onClick={() => setInterfaceModalOpen(false)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="iface-modal-title"
            className="w-full max-w-2xl max-h-[85vh] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
              <div>
                <h3
                  id="iface-modal-title"
                  className="text-sm font-display font-bold text-[#1E293B]"
                >
                  Interface Router: {activeRouter.name}
                </h3>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  {activeRouter.ipAddress} · Pilih port fisik yang ingin direkam grafiknya
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInterfaceModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Tutup daftar interface"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 flex-1 overflow-y-auto smooth-scroll space-y-3">
              {userRole === 'admin' && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                  <span className="text-xs text-slate-600">
                    Centang interface yang ingin dipantau setiap 60 detik.
                  </span>
                  <button
                    type="button"
                    onClick={handleDiscoverInterfaces}
                    disabled={discovering}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0A589C] bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:bg-[#182840] dark:text-[#60A5FA] cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                    <span>{discovering ? 'Memindai...' : 'Scan Ulang SNMP'}</span>
                  </button>
                </div>
              )}

              {allInterfaces.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  Belum ada interface yang tersimpan. Klik Scan Ulang SNMP untuk membaca port router.
                </p>
              ) : (
                <div className="border border-[#E2E8F0] rounded-xl divide-y divide-[#E2E8F0]">
                  {allInterfaces.map((iface) => {
                    const checked = draftMonitored.has(iface.ifIndex);
                    return (
                      <label
                        key={iface.ifIndex}
                        className={`px-4 py-3 flex items-center justify-between gap-3 text-xs ${
                          userRole === 'admin'
                            ? 'cursor-pointer hover:bg-slate-50/70 dark:hover:bg-[#182840]/60'
                            : 'cursor-default'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={userRole !== 'admin'}
                            onChange={() => {
                              if (userRole !== 'admin') return;
                              setDraftMonitored((prev) => {
                                const next = new Set(prev);
                                if (next.has(iface.ifIndex)) next.delete(iface.ifIndex);
                                else next.add(iface.ifIndex);
                                return next;
                              });
                            }}
                            className="w-4 h-4 rounded border-slate-300 text-[#0A589C] focus:ring-[#0A589C]"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-[#1E293B] truncate">
                              {iface.displayLabel}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500">
                              ifIndex {iface.ifIndex} · ifType {iface.ifType}
                              {iface.speedMbps ? ` · ${iface.speedMbps} Mbps` : ''}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`text-[11px] font-semibold uppercase shrink-0 ${
                            iface.operStatus === 'up'
                              ? 'text-[#16A34A] dark:text-[#4ADE80]'
                              : iface.operStatus === 'down'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {iface.operStatus === 'up'
                            ? 'UP'
                            : iface.operStatus === 'down'
                              ? 'DOWN'
                              : 'Unknown'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-slate-50/60 dark:bg-[#0D1A2B]/60 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setInterfaceModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:bg-[#182840] cursor-pointer"
              >
                Tutup
              </button>
              {userRole === 'admin' && (
                <button
                  type="button"
                  onClick={handleSaveMonitoredInterfaces}
                  disabled={savingInterfaces}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{savingInterfaces ? 'Menyimpan...' : 'Simpan Pilihan'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
