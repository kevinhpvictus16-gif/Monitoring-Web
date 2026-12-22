import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BatteryCharging,
  Calendar,
  RefreshCw,
  Zap,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  formatDateTime,
  formatVoltageV,
  normalizeDeviceCategory,
  type Device,
  type UpsTelemetryResponse,
  type UserRole,
} from '../types/monitoring';
import { DeviceStatusIndicator, RouterSnmpBadge } from './StatusIndicator';
import { UpsVoltageChart } from './UpsVoltageChart';

interface UpsTrafficViewProps {
  devices: Device[];
  selectedUpsId: number | null;
  onSelectUpsId: (id: number | null) => void;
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

export function UpsTrafficView({
  devices,
  selectedUpsId,
  onSelectUpsId,
  userRole,
  onOpenAddModal,
  onNotify,
}: UpsTrafficViewProps) {
  const upsDevices = useMemo(
    () =>
      devices
        .filter((d) => normalizeDeviceCategory(d.category) === 'ups')
        .sort((a, b) => a.name.localeCompare(b.name, 'id')),
    [devices],
  );

  const activeUps = useMemo(() => {
    if (upsDevices.length === 0) return null;
    if (selectedUpsId) {
      const matched = upsDevices.find((u) => u.id === selectedUpsId);
      if (matched) return matched;
    }
    return upsDevices[0];
  }, [upsDevices, selectedUpsId]);

  const activeUpsId = activeUps?.id ?? null;
  const activeUpsMode = activeUps?.probeMode ?? null;
  const activeUpsPort = activeUps?.snmpPort ?? null;

  useEffect(() => {
    if (activeUps && activeUps.id !== selectedUpsId) {
      onSelectUpsId(activeUps.id);
    }
  }, [activeUps, selectedUpsId, onSelectUpsId]);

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

  const [telemetryData, setTelemetryData] = useState<UpsTelemetryResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setError(null);
    setTelemetryData((prev) => (prev && prev.ups.id === activeUpsId ? prev : null));
  }, [activeUpsId]);

  const activeWindow = useMemo(() => {
    if (preset === 'custom' && appliedCustomRange) {
      return appliedCustomRange;
    }
    return getRangeFromPreset(preset === 'custom' ? '24h' : preset);
  }, [preset, appliedCustomRange]);

  const loadUpsTelemetry = useCallback(
    async (silent = false) => {
      if (!activeUpsId) {
        abortControllerRef.current?.abort();
        setTelemetryData(null);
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
          `/api/traffic/ups/${activeUpsId}?${params.toString()}`,
          { signal: controller.signal },
        );
        const data = await res.json().catch(() => ({}));
        if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
        if (!res.ok) {
          setError(data.error ?? 'Gagal memuat data voltase UPS.');
          return;
        }
        const payload = data as UpsTelemetryResponse;
        if (payload.ups?.id !== activeUpsId) return;
        setTelemetryData(payload);
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (reqSeq === requestSeqRef.current) {
          setError('Gagal menghubungi server untuk membaca telemetri UPS.');
        }
      } finally {
        if (!silent && reqSeq === requestSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [activeUpsId, activeUpsMode, activeUpsPort, preset, appliedCustomRange],
  );

  useEffect(() => {
    loadUpsTelemetry(false);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadUpsTelemetry]);

  useEffect(() => {
    if (!activeUpsId || preset === 'custom') return;
    const timer = setInterval(() => {
      loadUpsTelemetry(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [activeUpsId, preset, loadUpsTelemetry]);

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

  if (upsDevices.length === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 text-center max-w-2xl mx-auto">
        <div className="w-11 h-11 rounded-xl bg-slate-100 text-[#0A589C] dark:bg-[#182840] dark:text-[#60A5FA] flex items-center justify-center mx-auto mb-3">
          <BatteryCharging className="w-5 h-5" />
        </div>
        <h2 className="text-base font-display font-bold text-[#1E293B]">
          Belum Ada UPS Terdaftar
        </h2>
        <p className="text-xs text-slate-600 mt-1.5 max-w-md mx-auto leading-relaxed">
          Grafik voltase menampilkan riwayat tegangan listrik AC (Input/Output) serta tegangan baterai dari perangkat kategori UPS SNMP.
        </p>
        {userRole === 'admin' && (
          <button
            type="button"
            onClick={onOpenAddModal}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] rounded-lg transition-colors cursor-pointer"
          >
            <span>Tambah UPS</span>
          </button>
        )}
      </div>
    );
  }

  const matchedTelemetry =
    telemetryData && activeUps && telemetryData.ups.id === activeUps.id
      ? telemetryData
      : null;

  const displayedRangeText = matchedTelemetry
    ? formatRangeSummary(matchedTelemetry.from, matchedTelemetry.to)
    : formatRangeSummary(
        activeWindow.from.toISOString(),
        activeWindow.to.toISOString(),
      );

  const samples = matchedTelemetry?.samples ?? [];
  const stats = matchedTelemetry?.stats;
  const upsTargetLabel = activeUps
    ? `${activeUps.name} @ ${activeUps.ipAddress}:${activeUps.snmpPort}`
    : '-';
  const lastSampleTime =
    samples.length > 0 ? samples[samples.length - 1].recordedAt : null;

  return (
    <div className="space-y-5">
      {/* Top Filter Bar */}
      <section
        aria-label="Filter rentang waktu dan host UPS"
        className="bg-white border border-[#E2E8F0] rounded-xl p-4 sm:p-5 space-y-4"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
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
                Pilih Tanggal
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 space-y-1.5">
            <label
              htmlFor="ups-host-select"
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"
            >
              <Zap className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
              <span>Host (UPS)</span>
            </label>
            <select
              id="ups-host-select"
              value={activeUps?.id ?? ''}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                if (Number.isInteger(nextId) && nextId > 0) {
                  onSelectUpsId(nextId);
                }
              }}
              className="w-full px-3 py-2 rounded-lg border border-[#E2E8F0] bg-white dark:bg-[#0D1A2B] text-xs font-semibold text-[#1E293B] focus:outline-none focus:ring-2 focus:ring-[#0A589C]/30 cursor-pointer min-h-[36px]"
            >
              {upsDevices.map((ups) => (
                <option key={ups.id} value={ups.id}>
                  {ups.name} ({ups.ipAddress}:{ups.snmpPort})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2 flex items-center lg:justify-end">
            <button
              type="button"
              onClick={() => loadUpsTelemetry(false)}
              disabled={loading}
              className="w-full lg:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] disabled:opacity-60 rounded-lg transition-colors cursor-pointer min-h-[36px]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>

        {/* Presets & Current Status */}
        <div className="pt-3 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Preset rentang waktu UPS">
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
          </div>

          {activeUps && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
              <DeviceStatusIndicator
                status={activeUps.lastStatus}
                upsSnmpStatus={activeUps.snmpStatus}
              />
              <span aria-hidden="true" className="text-slate-300">
                |
              </span>
              <RouterSnmpBadge status={activeUps.snmpStatus} />
              <span aria-hidden="true" className="text-slate-300 hidden sm:inline">
                |
              </span>
              <span className="hidden sm:inline font-mono tabular-nums text-slate-500">
                Interval 60d · Retensi 30 hari
              </span>
            </div>
          )}
        </div>

        {/* Custom Date & Time Picker */}
        {showCustomPicker && (
          <div className="pt-3 border-t border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div className="space-y-1">
              <label htmlFor="ups-from-dt" className="block text-xs font-medium text-slate-600">
                Dari Tanggal &amp; Jam
              </label>
              <input
                id="ups-from-dt"
                type="datetime-local"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B]"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="ups-to-dt" className="block text-xs font-medium text-slate-600">
                Sampai Tanggal &amp; Jam
              </label>
              <input
                id="ups-to-dt"
                type="datetime-local"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-[#E2E8F0] rounded-lg bg-white dark:bg-[#0D1A2B] text-[#1E293B]"
              />
            </div>
            <div className="flex items-center gap-2">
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
            onClick={() => loadUpsTelemetry(false)}
            className="px-3 py-1.5 text-xs font-semibold text-red-800 bg-white border border-red-300 rounded-lg hover:bg-red-50 dark:bg-[#182840] dark:text-red-200 dark:border-red-800 cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !matchedTelemetry && (
        <div className="space-y-4" aria-label="Memuat grafik voltase UPS">
          {[1, 2].map((idx) => (
            <div
              key={idx}
              className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4 animate-pulse"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="h-4 w-56 bg-slate-200 dark:bg-[#1E2F47] rounded" />
                <div className="h-4 w-44 bg-slate-200 dark:bg-[#1E2F47] rounded" />
              </div>
              <div className="h-[240px] w-full bg-slate-100 dark:bg-[#0D1A2B] rounded-lg" />
            </div>
          ))}
        </div>
      )}

      {/* Synchronized Dual Cards: Card 1 = AC Voltage (PLN Input & UPS Output), Card 2 = Battery DC Voltage */}
      {matchedTelemetry && (
        <>
          {/* Card 1: Tegangan Listrik AC (Input PLN & Output) */}
          <article className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <h2 className="text-sm font-display font-bold text-[#1E293B]">
                  Tegangan Listrik AC - Input PLN &amp; Output UPS (VAC)
                </h2>
                {stats?.latestSource && (
                  <span
                    className={`text-[11px] font-semibold uppercase tracking-wide ${
                      stats.latestSource === 'Baterai'
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-[#16A34A] dark:text-[#4ADE80]'
                    }`}
                  >
                    Sumber: {stats.latestSource}
                  </span>
                )}
              </div>
              <p className="text-xs font-mono font-semibold text-[#1E293B] tabular-nums">
                {upsTargetLabel}
              </p>
            </div>

            <div className="px-3 sm:px-5 pt-3 pb-2">
              {samples.length === 0 ? (
                <div className="h-[220px] flex flex-col items-center justify-center text-center px-4">
                  <p className="text-xs font-semibold text-slate-700">
                    Belum ada riwayat voltase AC pada rentang waktu ini
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md">
                    Kolektor mencatat voltase UPS via SNMP setiap 60 detik. Sampel pertama akan muncul setelah siklus pemeriksaan berikutnya selesai.
                  </p>
                </div>
              ) : !stats?.hasAcVoltageData ? (
                <div className="h-[190px] flex flex-col items-center justify-center text-center px-4">
                  <p className="text-xs font-semibold text-slate-700">
                    OID Tegangan AC (Input/Output) Tidak Tersedia pada UPS Ini
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md">
                    Agen SNMP pada unit UPS ini hanya melaporkan tegangan baterai dan tidak mengembalikan OID tegangan input/output AC.
                  </p>
                </div>
              ) : (
                <>
                  <UpsVoltageChart
                    key={`ac-${matchedTelemetry.ups.id}`}
                    mode="ac"
                    samples={samples}
                    fromIso={matchedTelemetry.from}
                    toIso={matchedTelemetry.to}
                    height={245}
                  />
                  <div className="flex flex-wrap items-center justify-center gap-6 py-2 text-xs font-semibold">
                    <span className="inline-flex items-center gap-2 text-[#1E293B]">
                      <span className="w-3.5 h-0.5 bg-[#0A589C] dark:bg-[#60A5FA]" aria-hidden="true" />
                      <span>Input PLN (VAC)</span>
                    </span>
                    <span className="inline-flex items-center gap-2 text-[#1E293B]">
                      <span className="w-3.5 h-0.5 bg-[#16A34A] dark:bg-[#4ADE80]" aria-hidden="true" />
                      <span>Output UPS (VAC)</span>
                    </span>
                    <span className="inline-flex items-center gap-2 text-slate-600">
                      <span className="w-3 h-3 rounded-xs bg-amber-400/35 border border-amber-500/50" aria-hidden="true" />
                      <span>Mode Baterai</span>
                    </span>
                  </div>
                </>
              )}
            </div>

            {stats && stats.hasAcVoltageData && (
              <div className="border-t border-[#E2E8F0] overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-slate-50/70 dark:bg-[#0D1A2B]/60 text-[11px] font-semibold text-slate-500">
                      <th className="px-5 py-2">Jalur</th>
                      <th className="px-4 py-2 text-right">Saat Ini</th>
                      <th className="px-4 py-2 text-right">Minimum</th>
                      <th className="px-4 py-2 text-right">Rata-rata</th>
                      <th className="px-5 py-2 text-right">Maksimum</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                    <tr>
                      <td className="px-5 py-2 font-sans font-semibold text-[#0A589C] dark:text-[#60A5FA]">
                        Input PLN (VAC)
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-[#1E293B]">
                        {formatVoltageV(stats.input.current)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600">
                        {formatVoltageV(stats.input.min)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600">
                        {formatVoltageV(stats.input.avg)}
                      </td>
                      <td className="px-5 py-2 text-right font-semibold text-[#1E293B]">
                        {formatVoltageV(stats.input.max)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-5 py-2 font-sans font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                        Output UPS (VAC)
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-[#1E293B]">
                        {formatVoltageV(stats.output.current)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600">
                        {formatVoltageV(stats.output.min)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600">
                        {formatVoltageV(stats.output.avg)}
                      </td>
                      <td className="px-5 py-2 text-right font-semibold text-[#1E293B]">
                        {formatVoltageV(stats.output.max)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </article>

          {/* Card 2: Tegangan Baterai (VDC) & Estimasi Backup */}
          <article className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <h2 className="text-sm font-display font-bold text-[#1E293B]">
                  Tegangan Baterai UPS (VDC)
                </h2>
                {stats && stats.batteryEventsCount > 0 && (
                  <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                    · {stats.batteryEventsCount} sampel mode baterai pada rentang ini
                  </span>
                )}
              </div>
              <p className="text-xs font-mono font-semibold text-[#1E293B] tabular-nums">
                {upsTargetLabel}
              </p>
            </div>

            <div className="px-3 sm:px-5 pt-3 pb-2">
              {samples.length === 0 || !stats?.hasBatteryData ? (
                <div className="h-[220px] flex flex-col items-center justify-center text-center px-4">
                  <p className="text-xs font-semibold text-slate-700">
                    Belum ada sampel tegangan baterai pada rentang waktu ini
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-md">
                    Pastikan SNMP pada UPS aktif dan perangkat terjangkau oleh server pemantau.
                  </p>
                </div>
              ) : (
                <>
                  <UpsVoltageChart
                    key={`battery-${matchedTelemetry.ups.id}`}
                    mode="battery"
                    samples={samples}
                    fromIso={matchedTelemetry.from}
                    toIso={matchedTelemetry.to}
                    height={245}
                  />
                  <div className="flex flex-wrap items-center justify-center gap-6 py-2 text-xs font-semibold">
                    <span className="inline-flex items-center gap-2 text-[#1E293B]">
                      <span className="w-3.5 h-0.5 bg-[#D97706] dark:bg-[#FBBF24]" aria-hidden="true" />
                      <span>Tegangan Baterai (VDC)</span>
                    </span>
                    <span className="inline-flex items-center gap-2 text-slate-600">
                      <span className="w-3 h-3 rounded-xs bg-amber-400/35 border border-amber-500/50" aria-hidden="true" />
                      <span>Zona Pemakaian Baterai</span>
                    </span>
                  </div>
                </>
              )}
            </div>

            {stats && (
              <div className="border-t border-[#E2E8F0] overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-slate-50/70 dark:bg-[#0D1A2B]/60 text-[11px] font-semibold text-slate-500">
                      <th className="px-5 py-2">Parameter</th>
                      <th className="px-4 py-2 text-right">Saat Ini</th>
                      <th className="px-4 py-2 text-right">Minimum</th>
                      <th className="px-4 py-2 text-right">Rata-rata</th>
                      <th className="px-4 py-2 text-right">Maksimum</th>
                      <th className="px-5 py-2 text-right">Estimasi Backup</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                    <tr>
                      <td className="px-5 py-2 font-sans font-semibold text-[#D97706] dark:text-[#FBBF24]">
                        Tegangan Baterai (VDC)
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-[#1E293B]">
                        {formatVoltageV(stats.battery.current)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600">
                        {formatVoltageV(stats.battery.min)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600">
                        {formatVoltageV(stats.battery.avg)}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-[#1E293B]">
                        {formatVoltageV(stats.battery.max)}
                      </td>
                      <td className="px-5 py-2 text-right font-semibold text-[#1E293B]">
                        {stats.latestBackupMinutes !== null
                          ? `${stats.latestBackupMinutes} menit`
                          : '-'}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <div className="px-5 py-2 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="font-mono tabular-nums">
                    {stats.sampleCount} sampel tercatat
                    {stats.gapCount > 0 ? ` · ${stats.gapCount} interval terputus/gap` : ''}
                  </span>
                  <span className="tabular-nums">
                    Sampel terakhir: {formatDateTime(lastSampleTime)}
                  </span>
                </div>
              </div>
            )}
          </article>
        </>
      )}
    </div>
  );
}
