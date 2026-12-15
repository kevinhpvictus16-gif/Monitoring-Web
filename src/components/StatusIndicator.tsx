import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  STATUS_LABELS,
  TICKET_STATUS_LABELS,
  type DeviceStatus,
  type TicketStatus,
} from '../types/monitoring';

export function DeviceStatusIndicator({
  status,
  upsOutputSource,
  upsBatteryCharge,
  upsBatteryThreshold,
}: {
  status: DeviceStatus;
  upsOutputSource?: string | null;
  upsBatteryCharge?: number | null;
  upsBatteryThreshold?: number;
}) {
  if (status === 'up') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span>{STATUS_LABELS.up}</span>
      </span>
    );
  }
  if (status === 'warning') {
    const isLow =
      upsBatteryCharge !== null &&
      upsBatteryCharge !== undefined &&
      upsBatteryThreshold !== undefined &&
      upsBatteryCharge <= upsBatteryThreshold;
    const label = isLow
      ? `Baterai Lemah (${upsBatteryCharge}%)`
      : upsOutputSource === 'Baterai'
        ? 'Backup Baterai'
        : STATUS_LABELS.warning;

    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'degraded') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-orange-700 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 text-orange-600 shrink-0" />
        <span>Internet terganggu</span>
      </span>
    );
  }
  if (status === 'down') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
        <span>{STATUS_LABELS.down}</span>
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

export function TicketStatusIndicator({ status }: { status: TicketStatus }) {
  if (status === 'resolved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span>{TICKET_STATUS_LABELS.resolved}</span>
      </span>
    );
  }
  if (status === 'in_progress') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
        <Wrench className="w-3.5 h-3.5 text-blue-600 shrink-0" />
        <span>{TICKET_STATUS_LABELS.in_progress}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
      <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
      <span>{TICKET_STATUS_LABELS.open}</span>
    </span>
  );
}
