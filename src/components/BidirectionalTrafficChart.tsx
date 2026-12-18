import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts';
import { formatTrafficBps, type TrafficSamplePoint } from '../types/monitoring';

interface BidirectionalTrafficChartProps {
  samples: TrafficSamplePoint[];
  fromIso: string;
  toIso: string;
  speedMbps: number | null;
  height?: number;
}

function formatTooltipTimestamp(ms: number): string {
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

export function BidirectionalTrafficChart({
  samples,
  fromIso,
  toIso,
  speedMbps,
  height = 290,
}: BidirectionalTrafficChartProps) {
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

    const resizeObserver = new ResizeObserver(() => {
      instance.resize();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const fromMs = new Date(fromIso).getTime();
    const toMs = new Date(toIso).getTime();
    const multiDay = Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs - fromMs > 36 * 3600 * 1000;

    const inData: Array<[number, number | null]> = [];
    const outData: Array<[number, number | null]> = [];
    const metaByTs = new Map<
      number,
      { inBps: number | null; outBps: number | null; inErrors: number | null; outErrors: number | null }
    >();

    for (const pt of samples) {
      const ts = new Date(pt.recordedAt).getTime();
      if (!Number.isFinite(ts)) continue;
      const inVal = pt.inBps !== null && Number.isFinite(pt.inBps) ? pt.inBps : null;
      const outVal =
        pt.outBps !== null && Number.isFinite(pt.outBps) ? -Math.abs(pt.outBps) : null;
      inData.push([ts, inVal]);
      outData.push([ts, outVal]);
      metaByTs.set(ts, {
        inBps: inVal,
        outBps: pt.outBps,
        inErrors: pt.inErrors,
        outErrors: pt.outErrors,
      });
    }

    const inColor = isDark ? '#22C55E' : '#10B981';
    const outColor = isDark ? '#60A5FA' : '#3B82F6';
    const axisLabelColor = isDark ? '#94A3B8' : '#64748B';
    const splitLineColor = isDark ? '#1E2F47' : '#E2E8F0';
    const zeroLineColor = isDark ? '#475569' : '#94A3B8';
    const tooltipBg = isDark ? '#0D1A2B' : '#FFFFFF';
    const tooltipBorder = isDark ? '#2C4364' : '#CBD5E1';
    const tooltipText = isDark ? '#F1F5F9' : '#0F172A';
    const capacityBps = speedMbps && speedMbps > 0 ? speedMbps * 1_000_000 : null;

    chart.setOption(
      {
        animation: false,
        grid: {
          top: 24,
          right: 18,
          bottom: 34,
          left: 64,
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
            const meta = metaByTs.get(ts);
            const inBps = meta?.inBps ?? null;
            const outBps = meta?.outBps ?? null;

            const utilSuffix = (val: number | null) => {
              if (val === null || !capacityBps) return '';
              const pct = ((val / capacityBps) * 100).toFixed(1);
              return ` (${pct}%)`;
            };

            const timeLabel = escapeHtml(formatTooltipTimestamp(ts));
            if (inBps === null && outBps === null) {
              return `
                <div style="font-variant-numeric: tabular-nums;">
                  <div style="font-weight:600;margin-bottom:4px;">${timeLabel}</div>
                  <div style="color:${axisLabelColor};">Tidak ada data / router tidak terjangkau</div>
                </div>
              `;
            }

            const errNote =
              (meta?.inErrors ?? 0) > 0 || (meta?.outErrors ?? 0) > 0
                ? `<div style="margin-top:4px;font-size:11px;color:#D97706;">Error paket: IN ${meta?.inErrors ?? 0} / OUT ${meta?.outErrors ?? 0}</div>`
                : '';

            return `
              <div style="font-variant-numeric: tabular-nums;min-width:190px;">
                <div style="font-weight:600;margin-bottom:6px;font-size:11px;color:${axisLabelColor};">${timeLabel}</div>
                <div style="display:flex;justify-content:space-between;gap:14px;margin-bottom:3px;">
                  <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${inColor};margin-right:6px;"></span>IN (Download)</span>
                  <strong>${escapeHtml(formatTrafficBps(inBps))}${escapeHtml(utilSuffix(inBps))}</strong>
                </div>
                <div style="display:flex;justify-content:space-between;gap:14px;">
                  <span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${outColor};margin-right:6px;"></span>OUT (Upload)</span>
                  <strong>${escapeHtml(formatTrafficBps(outBps))}${escapeHtml(utilSuffix(outBps))}</strong>
                </div>
                ${errNote}
              </div>
            `;
          },
        },
        xAxis: {
          type: 'time',
          min: Number.isFinite(fromMs) ? fromMs : undefined,
          max: Number.isFinite(toMs) ? toMs : undefined,
          boundaryGap: false,
          axisLine: {
            lineStyle: { color: splitLineColor },
          },
          axisTick: {
            show: true,
            lineStyle: { color: splitLineColor },
          },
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
          name: 'bps',
          nameLocation: 'end',
          nameGap: 8,
          nameTextStyle: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            align: 'right',
            padding: [0, 6, 0, 0],
          },
          splitNumber: 6,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono, monospace',
            formatter: (val: number) => formatTrafficBps(Math.abs(val), true),
          },
          splitLine: {
            lineStyle: {
              color: splitLineColor,
              width: 1,
            },
          },
        },
        series: [
          {
            name: 'IN',
            type: 'line',
            showSymbol: false,
            symbol: 'circle',
            symbolSize: 5,
            connectNulls: false,
            sampling: 'lttb',
            lineStyle: {
              width: 1.5,
              color: inColor,
            },
            itemStyle: {
              color: inColor,
            },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: isDark ? 'rgba(34, 197, 94, 0.34)' : 'rgba(16, 185, 129, 0.30)' },
                { offset: 1, color: isDark ? 'rgba(34, 197, 94, 0.04)' : 'rgba(16, 185, 129, 0.04)' },
              ]),
            },
            markLine: {
              silent: true,
              symbol: 'none',
              lineStyle: {
                color: zeroLineColor,
                width: 1.25,
                type: 'solid',
              },
              label: { show: false },
              data: [{ yAxis: 0 }],
            },
            data: inData,
          },
          {
            name: 'OUT',
            type: 'line',
            showSymbol: false,
            symbol: 'circle',
            symbolSize: 5,
            connectNulls: false,
            sampling: 'lttb',
            lineStyle: {
              width: 1.5,
              color: outColor,
            },
            itemStyle: {
              color: outColor,
            },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 1, 0, 0, [
                { offset: 0, color: isDark ? 'rgba(96, 165, 250, 0.38)' : 'rgba(59, 130, 246, 0.34)' },
                { offset: 1, color: isDark ? 'rgba(96, 165, 250, 0.05)' : 'rgba(59, 130, 246, 0.05)' },
              ]),
            },
            data: outData,
          },
        ],
      },
      { notMerge: true },
    );
  }, [samples, fromIso, toIso, speedMbps, isDark]);

  return (
    <div
      ref={containerRef}
      style={{ height: `${height}px` }}
      className="w-full"
      aria-label="Grafik traffic router dua arah IN dan OUT"
    />
  );
}
