import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  ShieldCheck,
  WifiOff,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  SNMP_STATUS_LABELS,
  STATUS_LABELS,
  TICKET_STATUS_LABELS,
  type DeviceStatus,
  type SnmpStatus,
  type TicketStatus,
} from '../types/monitoring';

export function DeviceStatusIndicator({
  status,
  upsSnmpStatus,
  latencyMs,
  latencyThresholdMs,
}: {
  status: DeviceStatus | string;
  upsSnmpStatus?: SnmpStatus;
  latencyMs?: number | null;
  latencyThresholdMs?: number | null;
}) {
  if (
    status === 'up_unverified' &&
    upsSnmpStatus !== undefined &&
    upsSnmpStatus !== 'ok'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap">
        <CheckCircle2
          className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#2DD4BF] shrink-0"
          aria-hidden="true"
        />
        <span className="text-[#1B6B3A] dark:text-[#2DD4BF]">Terjangkau</span>
        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
          ·
        </span>
        <span className="text-[11.5px] font-medium text-[#B45309] dark:text-[#E5A04C]">
          SNMP tidak menjawab
        </span>
      </span>
    );
  }

  if (status === 'up_verified' || status === 'up_unverified') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B6B3A] dark:text-[#2DD4BF] whitespace-nowrap">
        <ShieldCheck
          className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#2DD4BF] shrink-0"
          aria-hidden="true"
        />
        <span>{STATUS_LABELS.up_verified}</span>
      </span>
    );
  }

  if (status === 'ping_blocked') {
    return (
      <span
        title="ICMP ping diblokir, perangkat tetap merespons melalui TCP/SNMP"
        className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"
      >
        <CheckCircle2
          className="w-3.5 h-3.5 text-sky-600 dark:text-[#60A5FA] shrink-0"
          aria-hidden="true"
        />
        <span className="text-sky-700 dark:text-[#93C5FD]">Terjangkau</span>
        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
          ·
        </span>
        <span className="text-[11.5px] font-normal text-slate-500 dark:text-slate-400">
          Ping diblokir
        </span>
      </span>
    );
  }

  if (status === 'slow') {
    const hasLatency = typeof latencyMs === 'number' && Number.isFinite(latencyMs);
    const hasThreshold =
      typeof latencyThresholdMs === 'number' &&
      Number.isFinite(latencyThresholdMs) &&
      latencyThresholdMs > 0;
    const tooltip =
      hasLatency && hasThreshold && latencyMs > latencyThresholdMs
        ? `Terjangkau dengan latensi ${latencyMs} ms (melebihi ambang ${latencyThresholdMs} ms)`
        : hasLatency
          ? `Terjangkau dengan latensi tinggi (${latencyMs} ms)`
          : 'Terjangkau namun latensi tinggi atau terdapat packet loss';

    return (
      <span
        title={tooltip}
        className="inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap"
      >
        <AlertTriangle
          className="w-3.5 h-3.5 text-[#D97706] dark:text-[#E5A04C] shrink-0"
          aria-hidden="true"
        />
        <span className="text-[#B45309] dark:text-[#E5A04C]">Terjangkau</span>
        <span className="text-slate-300 dark:text-slate-600 font-normal" aria-hidden="true">
          ·
        </span>
        <span className="text-[11.5px] font-medium text-[#B45309]/90 dark:text-[#D9822B]">
          Lambat
        </span>
      </span>
    );
  }

  if (status === 'location_down') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
        <WifiOff
          className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F43F5E] shrink-0"
          aria-hidden="true"
        />
        <span className="text-[#DC2626] dark:text-[#F43F5E]">Tidak terjangkau</span>
        <span className="text-slate-300 dark:text-slate-600 font-normal" aria-hidden="true">
          ·
        </span>
        <span className="text-[11.5px] font-medium text-[#DC2626]/85 dark:text-[#E15370]">
          Lokasi terputus
        </span>
      </span>
    );
  }

  if (status === 'unreachable') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DC2626] dark:text-[#F43F5E] whitespace-nowrap">
        <XCircle
          className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F43F5E] shrink-0"
          aria-hidden="true"
        />
        <span>{STATUS_LABELS.unreachable}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap">
      <HelpCircle
        className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0"
        aria-hidden="true"
      />
      <span>{STATUS_LABELS.unknown}</span>
    </span>
  );
}

export function RouterSnmpBadge({ status }: { status: SnmpStatus }) {
  if (status === 'disabled') return null;
  const label = SNMP_STATUS_LABELS[status] ?? status;
  const toneClass =
    status === 'ok'
      ? 'text-[#1B6B3A] dark:text-[#2DD4BF] bg-[#EDF7F1] dark:bg-[#0D9488]/15 border-[#A7DFC0] dark:border-[#0D9488]/35'
      : status === 'unknown'
        ? 'text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.04] border-slate-200 dark:border-white/[0.08]'
        : 'text-[#D97706] dark:text-[#D9822B] bg-amber-50 dark:bg-[#C26D1F]/15 border-amber-200 dark:border-[#C26D1F]/35';
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-medium border rounded ${toneClass} whitespace-nowrap`}
    >
      {label}
    </span>
  );
}

export function TicketStatusIndicator({ status }: { status: TicketStatus }) {
  if (status === 'resolved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B6B3A] dark:text-[#2DD4BF] whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#2DD4BF] shrink-0" />
        <span>{TICKET_STATUS_LABELS.resolved}</span>
      </span>
    );
  }
  if (status === 'in_progress') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0A589C] dark:text-[#60A5FA] whitespace-nowrap">
        <Wrench className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA] shrink-0" />
        <span>{TICKET_STATUS_LABELS.in_progress}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#D97706] dark:text-[#D9822B] whitespace-nowrap">
      <Clock className="w-3.5 h-3.5 text-[#F59E0B] dark:text-[#D9822B] shrink-0" />
      <span>{TICKET_STATUS_LABELS.open}</span>
    </span>
  );
}
