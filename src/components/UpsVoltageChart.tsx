import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts';
import { formatVoltageV, type UpsTelemetrySamplePoint } from '../types/monitoring';

interface UpsVoltageChartProps {
  mode: 'ac' | 'battery';
  samples: UpsTelemetrySamplePoint[];
  fromIso: string;
  toIso: string;
  syncGroup?: string;
  height?: number;
}

function formatTooltipTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatAxisTime(ms: number, multiDay: boolean): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  if (multiDay) {
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildBatteryMarkAreas(
  samples: UpsTelemetrySamplePoint[],
): Array<[{ xAxis: number }, { xAxis: number }]> {
  const areas: Array<[{ xAxis: number }, { xAxis: number }]> = [];
  let startTs: number | null = null;
  let lastBattTs: number | null = null;

  for (const pt of samples) {
    const ts = new Date(pt.recordedAt).getTime();
    if (!Number.isFinite(ts)) continue;
    const hasVoltage =
      pt.batteryVoltageV !== null ||
      pt.inputVoltageV !== null ||
      pt.outputVoltageV !== null;

    if (pt.outputSource === 'Baterai' && hasVoltage) {
      if (startTs === null) {
        startTs = ts;
      } else if (lastBattTs !== null && ts - lastBattTs > 150_000) {
        areas.push([{ xAxis: startTs }, { xAxis: lastBattTs + 60_000 }]);
        startTs = ts;
      }
      lastBattTs = ts;
    } else if (startTs !== null && lastBattTs !== null) {
      const endTs =
        hasVoltage && ts - lastBattTs <= 150_000
          ? Math.max(lastBattTs + 60_000, ts)
          : lastBattTs + 60_000;
      areas.push([{ xAxis: startTs }, { xAxis: endTs }]);
      startTs = null;
      lastBattTs = null;
    }
  }
  if (startTs !== null && lastBattTs !== null) {
    areas.push([{ xAxis: startTs }, { xAxis: lastBattTs + 60_000 }]);
  }
  return areas;
}

export function UpsVoltageChart({
  mode,
  samples,
  fromIso,
  toIso,
  syncGroup = 'ups-telemetry-sync',
  height = 250,
}: UpsVoltageChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [isDark, setIsDark] = useState(() =>
    document.documentElement.classList.contains('dark'),
  );

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const instance = echarts.init(el);
    chartRef.current = instance;
    if (syncGroup) {
      instance.group = syncGroup;
      echarts.connect(syncGroup);
    }

    const resizeObserver = new ResizeObserver(() => {
      instance.resize();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [syncGroup]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const fromMs = new Date(fromIso).getTime();
    const toMs = new Date(toIso).getTime();
    const multiDay =
      Number.isFinite(fromMs) &&
      Number.isFinite(toMs) &&
      toMs - fromMs > 36 * 3600 * 1000;

    const metaByTs = new Map<number, UpsTelemetrySamplePoint>();
    const inputData: Array<[number, number | null]> = [];
    const outputData: Array<[number, number | null]> = [];
    const batteryData: Array<[number, number | null]> = [];

    for (const pt of samples) {
      const ts = new Date(pt.recordedAt).getTime();
      if (!Number.isFinite(ts)) continue;
      metaByTs.set(ts, pt);
      inputData.push([ts, pt.inputVoltageV]);
      outputData.push([ts, pt.outputVoltageV]);
      batteryData.push([ts, pt.batteryVoltageV]);
    }

    const batteryAreas = buildBatteryMarkAreas(samples);
    const axisLabelColor = isDark ? '#64748B' : '#64748B';
    const splitLineColor = isDark ? 'rgba(255, 255, 255, 0.06)' : '#F1F5F9';
    const tooltipBg = isDark ? '#131922' : '#FFFFFF';
    const tooltipBorder = isDark ? '#2A3444' : '#E2E8F0';
    const tooltipText = isDark ? '#F0F4F8' : '#0F172A';

    const inputColor = isDark ? '#2563EB' : '#0A589C';
    const outputColor = isDark ? '#0D9488' : '#16A34A';
    const batteryColor = isDark ? '#C26D1F' : '#D97706';
    const whiteTraceColor = isDark ? 'rgba(240, 244, 248, 0.22)' : 'rgba(15, 23, 42, 0.14)';
    const zoneColor = isDark ? 'rgba(194, 109, 31, 0.13)' : 'rgba(245, 158, 11, 0.10)';

    const seriesList: echarts.SeriesOption[] =
      mode === 'ac'
        ? [
            {
              name: 'Input PLN',
              type: 'line',
              showSymbol: false,
              symbol: 'circle',
              symbolSize: 6,
              connectNulls: false,
              smooth: 0.18,
              lineStyle: {
                width: 1.75,
                color: inputColor,
              },
              itemStyle: {
                color: inputColor,
                borderColor: isDark ? '#0D1117' : '#FFFFFF',
                borderWidth: 1.5,
              },
              areaStyle: {
                color: isDark ? 'rgba(37, 99, 235, 0.14)' : 'rgba(10, 88, 156, 0.10)',
              },
              markArea:
                batteryAreas.length > 0
                  ? {
                      silent: true,
                      itemStyle: { color: zoneColor },
                      data: batteryAreas,
                    }
                  : undefined,
              markLine: {
                silent: true,
                symbol: 'none',
                lineStyle: {
                  color: isDark ? 'rgba(248, 250, 252, 0.18)' : '#CBD5E1',
                  type: 'dashed',
                  width: 1,
                },
                label: {
                  show: true,
                  position: 'insideEndTop',
                  formatter: '220 V',
                  fontSize: 10,
                  fontFamily: 'JetBrains Mono, monospace',
                  color: axisLabelColor,
                },
                data: [{ yAxis: 220 }],
              },
              data: inputData,
            },
            {
              name: 'Output UPS',
              type: 'line',
              showSymbol: false,
              symbol: 'circle',
              symbolSize: 6,
              connectNulls: false,
              smooth: 0.18,
              lineStyle: {
                width: 1.75,
                color: outputColor,
              },
              itemStyle: {
                color: outputColor,
                borderColor: isDark ? '#0D1117' : '#FFFFFF',
                borderWidth: 1.5,
              },
              data: outputData,
            },
          ]
        : [
            {
              name: 'Tegangan Baterai',
              type: 'line',
              showSymbol: false,
              symbol: 'circle',
              symbolSize: 6,
              connectNulls: false,
              smooth: 0.2,
              lineStyle: {
                width: 1.75,
                color: batteryColor,
              },
              itemStyle: {
                color: batteryColor,
                borderColor: isDark ? '#0D1117' : '#FFFFFF',
                borderWidth: 1.5,
              },
              areaStyle: {
                color: isDark ? 'rgba(194, 109, 31, 0.14)' : 'rgba(217, 119, 6, 0.10)',
              },
              markArea:
                batteryAreas.length > 0
                  ? {
                      silent: true,
                      itemStyle: { color: zoneColor },
                      data: batteryAreas,
                    }
                  : undefined,
              data: batteryData,
              z: 2,
            },
            {
              name: 'Highlight',
              type: 'line',
              silent: true,
              tooltip: { show: false },
              showSymbol: false,
              connectNulls: false,
              smooth: 0.2,
              lineStyle: {
                width: 0.9,
                color: whiteTraceColor,
              },
              data: batteryData,
              z: 3,
            },
          ];

    chart.setOption(
      {
        animation: false,
        grid: {
          top: 24,
          right: 18,
          bottom: 32,
          left: 58,
        },
        tooltip: {
          trigger: 'axis',
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          borderWidth: 1,
          padding: [10, 12],
          textStyle: {
            color: tooltipText,
            fontSize: 12,
            fontFamily: 'Public Sans, system-ui, sans-serif',
          },
          axisPointer: {
            type: 'line',
            lineStyle: {
              color: isDark ? '#475569' : '#94A3B8',
              width: 1,
              type: 'dashed',
            },
          },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? params : [];
            if (list.length === 0) return '';
            const first = list[0] as { value?: [number, number | null] };
            const ts = Array.isArray(first?.value) ? Number(first.value[0]) : NaN;
            if (!Number.isFinite(ts)) return '';
            const pt = metaByTs.get(ts);
            const timeLabel = escapeHtml(formatTooltipTime(ts));
            if (
              !pt ||
              (pt.batteryVoltageV === null &&
                pt.inputVoltageV === null &&
                pt.outputVoltageV === null)
            ) {
              return `
                <div style="font-variant-numeric: tabular-nums;">
                  <div style="font-weight:600;margin-bottom:4px;">${timeLabel}</div>
                  <div style="color:${axisLabelColor};">UPS tidak terjangkau / SNMP gagal</div>
                </div>
              `;
            }

            const sourceColor =
              pt.outputSource === 'Baterai' ? batteryColor : outputColor;
            const rowsHtml =
              mode === 'ac'
                ? `
                  <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;">
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${inputColor};margin-right:6px;"></span>Input PLN</span>
                    <strong>${escapeHtml(formatVoltageV(pt.inputVoltageV))}</strong>
                  </div>
                  <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;">
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${outputColor};margin-right:6px;"></span>Output UPS</span>
                    <strong>${escapeHtml(formatVoltageV(pt.outputVoltageV))}</strong>
                  </div>
                `
                : `
                  <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;">
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${batteryColor};margin-right:6px;"></span>Tegangan Baterai</span>
                    <strong>${escapeHtml(formatVoltageV(pt.batteryVoltageV))}</strong>
                  </div>
                `;

            return `
              <div style="font-variant-numeric: tabular-nums;min-width:195px;">
                <div style="font-weight:600;margin-bottom:6px;font-size:11px;color:${axisLabelColor};">${timeLabel}</div>
                ${rowsHtml}
                <div style="margin-top:4px;padding-top:4px;border-top:1px solid ${splitLineColor};display:flex;justify-content:space-between;gap:14px;font-size:11px;">
                  <span>Sumber: <strong style="color:${sourceColor};">${escapeHtml(pt.outputSource ?? '-')}</strong></span>
                  <span>Backup: <strong>${pt.backupMinutes !== null ? `${pt.backupMinutes} mnt` : '-'}</strong></span>
                </div>
              </div>
            `;
          },
        },
        xAxis: {
          type: 'time',
          min: Number.isFinite(fromMs) ? fromMs : undefined,
          max: Number.isFinite(toMs) ? toMs : undefined,
          boundaryGap: false,
          axisLine: { lineStyle: { color: splitLineColor } },
          axisTick: { show: true, lineStyle: { color: splitLineColor } },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: (val: number) => formatAxisTime(val, multiDay),
          },
          splitLine: {
            show: true,
            lineStyle: {
              color: splitLineColor,
              type: 'dashed',
              opacity: 0.45,
            },
          },
        },
        yAxis: {
          type: 'value',
          name: 'Volt (V)',
          nameLocation: 'end',
          nameGap: 8,
          nameTextStyle: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            align: 'right',
            padding: [0, 4, 0, 0],
          },
          scale: mode === 'battery',
          min: mode === 'ac' ? 0 : undefined,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: (val: number) => `${val.toFixed(mode === 'battery' ? 1 : 0)}V`,
          },
          splitLine: {
            lineStyle: {
              color: splitLineColor,
              width: 1,
            },
          },
        },
        series: seriesList,
      },
      { notMerge: true },
    );
  }, [mode, samples, fromIso, toIso, isDark]);

  return (
    <div
      ref={containerRef}
      style={{ height: `${height}px` }}
      className="w-full"
      aria-label={
        mode === 'ac'
          ? 'Grafik tegangan AC Input PLN dan Output UPS'
          : 'Grafik tegangan baterai UPS'
      }
    />
  );
}
