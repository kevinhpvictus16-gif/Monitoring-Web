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
}: {
  status: DeviceStatus | string;
  upsSnmpStatus?: SnmpStatus;
}) {
  if (
    status === 'up_unverified' &&
    upsSnmpStatus !== undefined &&
    upsSnmpStatus !== 'ok'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B6B3A] whitespace-normal">
        <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
        <span>Terjangkau, SNMP tidak menjawab</span>
      </span>
    );
  }
  if (status === 'up_verified') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B6B3A] whitespace-nowrap">
        <ShieldCheck className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
        <span>{STATUS_LABELS.up_verified}</span>
      </span>
    );
  }
  if (status === 'up_unverified') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B6B3A] whitespace-nowrap">
        <ShieldCheck className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
        <span>Terjangkau</span>
      </span>
    );
  }
  if (status === 'ping_blocked') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 text-sky-600 shrink-0" />
        <span>
          {upsSnmpStatus !== undefined
            ? 'Terjangkau, ping diblokir'
            : STATUS_LABELS.ping_blocked}
        </span>
      </span>
    );
  }
  if (status === 'slow') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#D97706] whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
        <span>{STATUS_LABELS.slow}</span>
      </span>
    );
  }
  if (status === 'location_down') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DC2626] whitespace-nowrap">
        <WifiOff className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
        <span>{STATUS_LABELS.location_down}</span>
      </span>
    );
  }
  if (status === 'unreachable') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DC2626] whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
        <span>{STATUS_LABELS.unreachable}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
      <HelpCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
      <span>{STATUS_LABELS.unknown}</span>
    </span>
  );
}

export function RouterSnmpBadge({ status }: { status: SnmpStatus }) {
  if (status === 'disabled') return null;
  const label = SNMP_STATUS_LABELS[status] ?? status;
  const toneClass =
    status === 'ok'
      ? 'text-[#1B6B3A] bg-emerald-50 border-emerald-200'
      : status === 'unknown'
        ? 'text-slate-600 bg-slate-50 border-slate-200'
        : 'text-amber-800 bg-amber-50 border-amber-200';
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium border rounded ${toneClass} whitespace-nowrap`}
    >
      {label}
    </span>
  );
}

export function TicketStatusIndicator({ status }: { status: TicketStatus }) {
  if (status === 'resolved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B6B3A] whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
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
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#D97706] whitespace-nowrap">
      <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
      <span>{TICKET_STATUS_LABELS.open}</span>
    </span>
  );
}
