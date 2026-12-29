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
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };
  return `${fmt(fromIso)} s.d. ${fmt(toIso)}`;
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
  let sumInWeighted = 0;
  let sumOutWeighted = 0;
  let weightInTotal = 0;
  let weightOutTotal = 0;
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

    const bucketWeight =
      pt.sampleCount !== null && pt.sampleCount !== undefined && pt.sampleCount > 0
        ? pt.sampleCount
        : 1;
    sampleCount += bucketWeight;
    const effectiveInterval =
      pt.intervalSec !== null && pt.intervalSec !== undefined && pt.intervalSec > 0
        ? pt.intervalSec
        : 60;

    if (pt.inBps !== null) {
      const avgInPoint =
        pt.avgInBps !== null && pt.avgInBps !== undefined ? pt.avgInBps : pt.inBps;
      sumInWeighted += avgInPoint * bucketWeight;
      weightInTotal += bucketWeight;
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
      const avgOutPoint =
        pt.avgOutBps !== null && pt.avgOutBps !== undefined ? pt.avgOutBps : pt.outBps;
      sumOutWeighted += avgOutPoint * bucketWeight;
      weightOutTotal += bucketWeight;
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
    weightInTotal > 0 ? Math.round((sumInWeighted / weightInTotal) * 100) / 100 : null;
  const avgOut =
    weightOutTotal > 0 ? Math.round((sumOutWeighted / weightOutTotal) * 100) / 100 : null;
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
        // Clear the spinner for the latest request even when a silent refresh
        // superseded a foreground load (otherwise loading stays stuck true).
        if (reqSeq === requestSeqRef.current && !controller.signal.aborted) {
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
    if (!matchedTrafficData) {
      onNotify?.('Muat data interface terlebih dahulu sebelum menyimpan.', 'error');
      return;
    }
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
      <div className="py-16 text-center max-w-md mx-auto">
        <Router className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
        <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
          Belum Ada Router Terdaftar
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
          Grafik traffic antarmuka khusus menampilkan perangkat dengan kategori Router.
          Tambahkan Router dengan profil SNMP atau aktifkan data simulasi lab terlebih dahulu.
        </p>
        {userRole === 'admin' && (
          <button
            type="button"
            onClick={onOpenAddModal}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer"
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
    <div className="space-y-6">
      {/* Flat Borderless Filter Bar */}
      <section
        aria-label="Filter rentang waktu dan router"
        className="pb-5 border-b border-slate-200 dark:border-white/[0.08] space-y-3.5"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-end">
          {/* Router Selector */}
          <div className="lg:col-span-4 space-y-1">
            <label
              htmlFor="traffic-host-select"
              className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400"
            >
              <Router className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
              <span>Router</span>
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
              className="w-full min-h-[36px] px-3 py-1.5 rounded-md border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#0F141C] text-xs font-medium text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] cursor-pointer"
            >
              {routers.map((router) => (
                <option key={router.id} value={router.id}>
                  {router.name} ({router.ipAddress})
                </option>
              ))}
            </select>
          </div>

          {/* Segmented Time Range Presets */}
          <div className="lg:col-span-5 space-y-1">
            <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400">
              <Calendar className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
              <span>Rentang Waktu</span>
            </span>
            <div
              className="flex flex-wrap items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08] rounded-md min-h-[36px]"
              role="group"
              aria-label="Preset rentang waktu"
            >
              {(
                [
                  { id: '1h', label: '1 Jam' },
                  { id: '6h', label: '6 Jam' },
                  { id: '24h', label: '24 Jam' },
                  { id: '7d', label: '7 Hari' },
                ] as const
              ).map((opt) => {
                const active = preset === opt.id && !showCustomPicker;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setPreset(opt.id);
                      setShowCustomPicker(false);
                    }}
                    aria-pressed={active}
                    className={`flex-1 min-w-[54px] px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-[#1A222D] text-[#0A589C] dark:text-[#60A5FA] border border-slate-200 dark:border-white/[0.1] font-semibold'
                        : 'border border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8]'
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
                aria-pressed={preset === 'custom' || showCustomPicker}
                className={`flex-1 min-w-[64px] px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  preset === 'custom' || showCustomPicker
                    ? 'bg-white dark:bg-[#1A222D] text-[#0A589C] dark:text-[#60A5FA] border border-slate-200 dark:border-white/[0.1] font-semibold'
                    : 'border border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8]'
                }`}
              >
                Kustom
              </button>
            </div>
          </div>

          {/* Actions */}
          <div className="lg:col-span-3 flex flex-wrap items-center lg:justify-end gap-2">
            <button
              type="button"
              onClick={openInterfaceManager}
              className="flex-1 lg:flex-initial min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer whitespace-nowrap"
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
              className="flex-1 lg:flex-initial min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>

        {/* Quiet Metadata Strip: Active Range + Status */}
        <div className="pt-3 border-t border-slate-200/70 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-mono text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
            {displayedRangeText}
          </span>

          {activeRouter && (
            <div className="flex flex-wrap items-center gap-2.5">
              <DeviceStatusIndicator
                status={activeRouter.lastStatus}
                latencyMs={activeRouter.lastLatencyMs}
                latencyThresholdMs={activeRouter.latencyThresholdMs}
              />
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                ·
              </span>
              {activeRouter.monitorProfile === 'snmp' ? (
                <RouterSnmpBadge status={activeRouter.snmpStatus} />
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  Profil WAN (SNMP nonaktif)
                </span>
              )}
            </div>
          )}
        </div>

        {/* Custom Date & Time Picker */}
        {showCustomPicker && (
          <div className="pt-3 border-t border-slate-200 dark:border-white/[0.08] grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div className="space-y-1">
              <label
                htmlFor="traffic-from-dt"
                className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
              >
                Dari Tanggal &amp; Jam
              </label>
              <input
                id="traffic-from-dt"
                type="datetime-local"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="w-full min-h-[36px] px-3 py-1.5 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8]"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="traffic-to-dt"
                className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
              >
                Sampai Tanggal &amp; Jam
              </label>
              <input
                id="traffic-to-dt"
                type="datetime-local"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="w-full min-h-[36px] px-3 py-1.5 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={applyCustomRange}
                className="min-h-[36px] px-4 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md cursor-pointer"
              >
                Terapkan
              </button>
              <button
                type="button"
                onClick={() => setShowCustomPicker(false)}
                className="min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
              >
                Batal
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Error State */}
      {error && (
        <div className="bg-[#DC2626]/10 dark:bg-[#BE123C]/10 border border-[#DC2626]/30 dark:border-[#BE123C]/30 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-[#DC2626] dark:text-[#E15370]">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => loadTraffic(false)}
            className="px-3 py-1.5 text-xs font-medium text-[#DC2626] dark:text-[#E15370] border border-[#DC2626]/35 dark:border-[#BE123C]/35 rounded-md hover:bg-[#DC2626]/10 cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !matchedTrafficData && (
        <div className="space-y-6" aria-label="Memuat grafik traffic router">
          {[1, 2].map((idx) => (
            <div
              key={idx}
              className="pb-6 border-b border-slate-200 dark:border-white/[0.08] space-y-4 animate-pulse"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="h-4 w-56 bg-slate-200 dark:bg-[#131922] rounded" />
                <div className="h-4 w-44 bg-slate-200 dark:bg-[#131922] rounded" />
              </div>
              <div className="h-[280px] w-full bg-slate-100 dark:bg-[#131922] rounded-md" />
            </div>
          ))}
        </div>
      )}

      {/* Empty Interface State */}
      {!loading && activeRouter && matchedTrafficData && monitoredSeries.length === 0 && (
        <div className="py-12 text-center space-y-3">
          <Network className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
            {allInterfaces.length === 0
              ? 'Belum Ada Interface Terdeteksi pada Router Ini'
              : 'Belum Ada Interface yang Dipilih untuk Dipantau'}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto leading-relaxed">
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
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                  <span>{discovering ? 'Memindai SNMP...' : 'Scan Interface SNMP'}</span>
                </button>
              )}
            {allInterfaces.length > 0 && (
              <button
                type="button"
                onClick={openInterfaceManager}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Pilih Interface</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Interface Traffic Cards */}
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

        return (
          <article
            key={`${activeRouter?.id ?? 'none'}-${iface.ifIndex}`}
            className="pb-8 border-b border-slate-200 dark:border-white/[0.08] last:border-b-0 space-y-4"
          >
            {/* Flat Header with Live Readout */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isUp
                      ? 'bg-[#16A34A] dark:bg-[#0D9488]'
                      : isDown
                        ? 'bg-[#DC2626] dark:bg-[#BE123C]'
                        : 'bg-slate-400'
                  }`}
                  aria-hidden="true"
                />
                <h2 className="text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8] truncate">
                  {iface.displayLabel}
                </h2>
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08] text-[10.5px] font-mono font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                  {isUp ? 'UP' : isDown ? 'DOWN' : '?'}
                  {iface.speedMbps
                    ? ` · ${iface.speedMbps >= 1000 ? `${iface.speedMbps / 1000}G` : `${iface.speedMbps}M`}`
                    : ''}
                </span>
                <span className="hidden sm:inline text-[11px] font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                  {activeRouter?.ipAddress}
                </span>
              </div>

              {/* Top-Right Live IN / OUT Readout */}
              <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#16A34A] dark:bg-[#0D9488]" aria-hidden="true" />
                  <span className="text-[11px] font-sans text-slate-500 dark:text-slate-400">IN</span>
                  <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                    {formatTrafficMbps(displayedStats.currentInBps)}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#0A589C] dark:bg-[#2563EB]" aria-hidden="true" />
                  <span className="text-[11px] font-sans text-slate-500 dark:text-slate-400">OUT</span>
                  <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                    {formatTrafficMbps(displayedStats.currentOutBps)}
                  </strong>
                </span>
              </div>
            </div>

            {/* Chart Area */}
            <div>
              {samples.length > 0 && isChartZoomed && zoomState && (
                <div className="pb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono tabular-nums">
                    Rentang zoom: {formatZoomWindowLabel(zoomState.startMs, zoomState.endMs)}
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setSyncMetricsToZoom((v) => !v)}
                      className="text-[11px] font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-[#F0F4F8] underline-offset-2 hover:underline cursor-pointer"
                    >
                      {syncMetricsToZoom ? 'Metrik: rentang zoom' : 'Metrik: rentang penuh'}
                    </button>
                    <span className="font-mono tabular-nums">
                      {zoomState.scale.toFixed(1)}x
                    </span>
                    <button
                      type="button"
                      onClick={() => chartRefs.current[iface.ifIndex]?.resetZoom()}
                      className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 dark:text-slate-200 dark:bg-[#131922] dark:hover:bg-[#1A222D] dark:border-white/[0.1] rounded-md transition-colors cursor-pointer"
                    >
                      Reset Zoom
                    </button>
                  </div>
                </div>
              )}

              {samples.length === 0 ? (
                <div className="h-[240px] flex flex-col items-center justify-center text-center px-4 border border-dashed border-slate-200 dark:border-white/[0.08] rounded-md">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Belum ada sampel traffic pada rentang waktu ini
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md">
                    Data traffic akan muncul otomatis setelah siklus pemantauan SNMP berikutnya selesai.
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

              {/* Bottom Centered Legend */}
              <div className="flex flex-wrap items-center justify-center gap-6 py-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-2">
                  <span className="w-3 h-0.5 bg-[#16A34A] dark:bg-[#0D9488]" aria-hidden="true" />
                  <span>IN (Download)</span>
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="w-3 h-0.5 bg-[#0A589C] dark:bg-[#2563EB]" aria-hidden="true" />
                  <span>OUT (Upload)</span>
                </span>
              </div>
            </div>

            {/* Flush Tabular Summary Metrics */}
            <div className="border-t border-slate-200 dark:border-white/[0.08] overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pr-4">Arah</th>
                    <th className="px-3.5 py-2.5 text-right">Saat Ini</th>
                    <th className="px-3.5 py-2.5 text-right">Rata-rata</th>
                    <th className="px-3.5 py-2.5 text-right">Maksimum</th>
                    <th className="px-3.5 py-2.5 text-right">95th Percentile</th>
                    <th className="px-3.5 py-2.5 text-right">Total Byte</th>
                    <th className="px-3.5 py-2.5 text-right">Utilisasi</th>
                    <th className="py-2.5 pl-4 text-right">Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] font-mono tabular-nums">
                  <tr className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                    <td className="py-2.5 pr-4 font-sans font-semibold text-[#16A34A] dark:text-[#2DD4BF]">
                      IN (Download)
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-semibold text-slate-900 dark:text-[#F0F4F8]">
                      {formatTrafficMbps(displayedStats.currentInBps)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400">
                      {formatTrafficMbps(displayedStats.avgInBps)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-semibold text-slate-900 dark:text-[#F0F4F8]">
                      {formatTrafficMbps(displayedStats.maxInBps)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400">
                      {formatTrafficMbps(displayedStats.p95InBps)}
                    </td>
                    <td
                      className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400"
                      title={`${displayedStats.totalInBytes.toLocaleString('id-ID')} byte`}
                    >
                      {formatTrafficBytes(displayedStats.totalInBytes)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400">
                      {displayedStats.peakUtilInPct !== null
                        ? `${displayedStats.peakUtilInPct.toFixed(1)}%`
                        : '-'}
                    </td>
                    <td className="py-2.5 pl-4 text-right text-slate-600 dark:text-slate-400">
                      {displayedStats.totalInErrors}
                    </td>
                  </tr>
                  <tr className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                    <td className="py-2.5 pr-4 font-sans font-semibold text-[#0A589C] dark:text-[#60A5FA]">
                      OUT (Upload)
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-semibold text-slate-900 dark:text-[#F0F4F8]">
                      {formatTrafficMbps(displayedStats.currentOutBps)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400">
                      {formatTrafficMbps(displayedStats.avgOutBps)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-semibold text-slate-900 dark:text-[#F0F4F8]">
                      {formatTrafficMbps(displayedStats.maxOutBps)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400">
                      {formatTrafficMbps(displayedStats.p95OutBps)}
                    </td>
                    <td
                      className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400"
                      title={`${displayedStats.totalOutBytes.toLocaleString('id-ID')} byte`}
                    >
                      {formatTrafficBytes(displayedStats.totalOutBytes)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600 dark:text-slate-400">
                      {displayedStats.peakUtilOutPct !== null
                        ? `${displayedStats.peakUtilOutPct.toFixed(1)}%`
                        : '-'}
                    </td>
                    <td className="py-2.5 pl-4 text-right text-slate-600 dark:text-slate-400">
                      {displayedStats.totalOutErrors}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="pt-2.5 border-t border-slate-200/70 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                <span>
                  Pembaruan terakhir: {formatDateTime(iface.lastSampledAt)}
                </span>
                {effectiveCounterWidth === '32bit' && (
                  <span className="text-[#D97706] dark:text-[#D9822B] font-medium">
                    Mode counter 32-bit
                  </span>
                )}
              </div>
            </div>
          </article>
        );
      })}

      {/* Liquid Glass Interface Manager Modal */}
      {interfaceModalOpen && activeRouter && (
        <div
          onClick={() => setInterfaceModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="iface-modal-title"
            className="w-full max-w-xl max-h-[84vh] rounded-2xl liquid-glass-drawer flex flex-col overflow-hidden"
          >
            {/* Glass Header */}
            <div className="px-5 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3
                  id="iface-modal-title"
                  className="text-sm font-display font-bold text-slate-900 dark:text-[#F0F4F8] truncate"
                >
                  {activeRouter.name}
                </h3>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  {activeRouter.ipAddress}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {userRole === 'admin' && (
                  <button
                    type="button"
                    onClick={handleDiscoverInterfaces}
                    disabled={discovering}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0A589C] dark:text-[#60A5FA] bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
                    <span>{discovering ? 'Memindai...' : 'Scan SNMP'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInterfaceModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-900/[0.06] dark:hover:text-[#F0F4F8] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  aria-label="Tutup daftar interface"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Compact Port List */}
            <div className="p-4 flex-1 overflow-y-auto smooth-scroll space-y-1.5">
              {allInterfaces.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-10 text-center">
                  Belum ada interface tersimpan. Klik <strong className="font-semibold text-slate-700 dark:text-slate-200">Scan SNMP</strong> untuk membaca port router.
                </p>
              ) : (
                allInterfaces.map((iface) => {
                  const checked = draftMonitored.has(iface.ifIndex);
                  const speedLabel = iface.speedMbps
                    ? iface.speedMbps >= 1000
                      ? `${iface.speedMbps % 1000 === 0 ? iface.speedMbps / 1000 : (iface.speedMbps / 1000).toFixed(1)} Gbps`
                      : `${iface.speedMbps} Mbps`
                    : null;
                  const isUp = iface.operStatus === 'up';
                  const isDown = iface.operStatus === 'down';

                  return (
                    <label
                      key={iface.ifIndex}
                      className={`px-3.5 py-2.5 rounded-lg border flex items-center justify-between gap-3 text-xs transition-colors ${
                        checked
                          ? 'bg-[#0A589C]/[0.08] dark:bg-[#2563EB]/15 border-[#0A589C]/25 dark:border-[#3B82F6]/30'
                          : 'bg-white/35 dark:bg-white/[0.02] border-transparent hover:bg-white/60 dark:hover:bg-white/[0.05]'
                      } ${userRole === 'admin' ? 'cursor-pointer' : 'cursor-default'}`}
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
                          className="sr-only"
                        />
                        <span
                          aria-hidden="true"
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                            checked
                              ? 'bg-[#0A589C] border-[#0A589C] dark:bg-[#2563EB] dark:border-[#2563EB] text-white'
                              : 'bg-white/60 dark:bg-white/[0.04] border-slate-900/20 dark:border-white/25 text-transparent'
                          }`}
                        >
                          <Check className="w-3 h-3 stroke-[2.75]" />
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-[#F0F4F8] truncate">
                          {iface.displayLabel}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                        {speedLabel && (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {speedLabel}
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase w-12 justify-end ${
                            isUp
                              ? 'text-[#1B6B3A] dark:text-[#2DD4BF]'
                              : isDown
                                ? 'text-[#DC2626] dark:text-[#E15370]'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                              isUp
                                ? 'bg-[#16A34A] dark:bg-[#0D9488]'
                                : isDown
                                  ? 'bg-[#DC2626] dark:bg-[#BE123C]'
                                  : 'bg-slate-400'
                            }`}
                          />
                          {isUp ? 'UP' : isDown ? 'DOWN' : '—'}
                        </span>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            {/* Glass Footer */}
            <div className="px-5 py-3 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between gap-3 shrink-0">
              <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                {draftMonitored.size}/{allInterfaces.length} dipantau
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setInterfaceModalOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                >
                  Batal
                </button>
                {userRole === 'admin' && (
                  <button
                    type="button"
                    onClick={handleSaveMonitoredInterfaces}
                    disabled={savingInterfaces || !matchedTrafficData}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{savingInterfaces ? 'Menyimpan...' : 'Simpan'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
