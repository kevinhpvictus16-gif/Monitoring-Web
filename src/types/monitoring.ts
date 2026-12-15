export type UserRole = 'admin' | 'technician';

export type DeviceCategory = 'router' | 'switch' | 'ap' | 'ups';
export type SwitchType = 'access' | 'distri' | 'core';
export type DeviceStatus = 'up' | 'warning' | 'degraded' | 'down' | 'unknown';
export type ProbeMode = 'live' | 'ip-only' | 'simulation';
export type MonitorProfile = 'ip-only' | 'snmp' | 'internet';
export type ProbeType = 'icmp' | 'tcp' | 'dns' | 'http' | 'snmp';
export type ProbeStatus = 'ok' | 'failed' | 'skipped';
export type SimState = 'normal' | 'down' | 'low_battery';

export type TicketStatus = 'open' | 'in_progress' | 'resolved';
export type TicketPriority = 'low' | 'medium' | 'high' | 'critical';

export interface AppUser {
  id: number;
  uid: string;
  username: string;
  displayName: string;
  email?: string | null;
  role: UserRole;
  isActive: boolean;
  createdAt?: string;
}

export interface Device {
  id: number;
  name: string;
  ipAddress: string;
  category: DeviceCategory | 'distri';
  switchType?: SwitchType | string | null;
  location: string;
  snmpCommunity: string;
  snmpVersion: string;
  snmpPort: number;
  monitorProfile: MonitorProfile;
  internetUrl: string;
  dnsTarget: string;
  probeMode: ProbeMode;
  simState: SimState;
  upsBatteryThreshold: number;
  lastStatus: DeviceStatus;
  lastLatencyMs: number | null;
  sysName: string | null;
  sysDescr: string | null;
  sysUptime: string | null;
  upsBatteryCharge: number | null;
  upsBatteryMinutes: number | null;
  upsBatteryVoltage: string | null;
  upsBatteryTemp: number | null;
  upsOutputSource: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  probeResults?: ProbeResult[];
  createdAt: string;
}

export interface ProbeResult {
  id: number;
  deviceId: number;
  probeType: ProbeType;
  status: ProbeStatus;
  latencyMs: number | null;
  target: string;
  errorDetail: string | null;
  checkedAt: string;
}

export interface DeviceLog {
  id: number;
  deviceId: number;
  status: string;
  latencyMs: number | null;
  upsBatteryCharge: number | null;
  message: string;
  isTransition: boolean;
  checkedAt: string;
}

export interface MonitorSummary {
  total: number;
  up: number;
  warning: number;
  degraded: number;
  down: number;
  upsCount: number;
  upsLowCount: number;
  avgUpsCharge: number | null;
}

export interface MonitorRuntime {
  isPolling: boolean;
  pollIntervalSec: number;
  lastPollStartedAt: string | null;
  lastPollFinishedAt: string | null;
  lastPollDurationMs: number | null;
  nextPollAt: string | null;
  lastCycleCount: number;
}

export interface DevicesResponse {
  devices: Device[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  summary: MonitorSummary;
  runtime: MonitorRuntime;
}

export interface Ticket {
  id: number;
  ticketNumber: string;
  deviceId: number | null;
  deviceName: string;
  deviceIp: string;
  deviceCategory: DeviceCategory | string;
  title: string;
  cause: string;
  actionSummary: string;
  status: TicketStatus;
  priority: TicketPriority;
  createdByUid: string;
  createdByName: string;
  assignedToName: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  actionsCount?: number;
  attachmentsCount?: number;
}

export interface TicketAction {
  id: number;
  ticketId: number;
  stepNumber: number;
  actionNote: string;
  causeUpdate: string | null;
  statusAfter: TicketStatus;
  technicianUid: string;
  technicianName: string;
  createdAt: string;
}

export interface TicketAttachment {
  id: number;
  ticketId: number;
  actionId: number | null;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  fileUrl: string;
  caption: string;
  uploadedByUid: string;
  uploadedByName: string;
  createdAt: string;
}

export interface TelegramSettings {
  id: number;
  chatId: string;
  enabled: boolean;
  alertOnDown: boolean;
  alertOnRecovery: boolean;
  alertOnUpsLow: boolean;
  upsThresholdDefault: number;
  pollIntervalSec: number;
  updatedAt: string;
}

export interface AlertLog {
  id: number;
  channel: string;
  severity: 'critical' | 'warning' | 'info' | string;
  message: string;
  delivered: boolean;
  errorDetail: string | null;
  createdAt: string;
}

export const CATEGORY_LABELS: Record<DeviceCategory, string> = {
  router: 'Router',
  switch: 'Switch',
  ap: 'Access Point',
  ups: 'Baterai UPS',
};

export const SWITCH_TYPE_LABELS: Record<SwitchType, string> = {
  access: 'Switch Akses',
  distri: 'Switch Distribusi',
  core: 'Core Switch',
};

export function normalizeDeviceCategory(
  category: string | null | undefined,
): DeviceCategory {
  if (category === 'distri' || category === 'switch') return 'switch';
  if (category === 'router' || category === 'ap' || category === 'ups') {
    return category;
  }
  return 'switch';
}

export function getDeviceCategoryDisplay(device: {
  category: string;
  switchType?: string | null;
}): string {
  if (device.category === 'distri') {
    return SWITCH_TYPE_LABELS.distri;
  }
  if (device.category === 'switch') {
    if (
      device.switchType === 'distri' ||
      device.switchType === 'core' ||
      device.switchType === 'access'
    ) {
      return SWITCH_TYPE_LABELS[device.switchType];
    }
    return CATEGORY_LABELS.switch;
  }
  return CATEGORY_LABELS[normalizeDeviceCategory(device.category)];
}

export const STATUS_LABELS: Record<DeviceStatus, string> = {
  up: 'Probe Berhasil',
  warning: 'Backup / Lemah',
  degraded: 'Internet Terganggu',
  down: 'Perangkat Mati',
  unknown: 'Menunggu Cek',
};

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Terbuka',
  in_progress: 'Ditangani',
  resolved: 'Selesai',
};

export const PRIORITY_LABELS: Record<TicketPriority, string> = {
  low: 'Rendah',
  medium: 'Sedang',
  high: 'Tinggi',
  critical: 'Kritis',
};

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getSnmpDisplayInfo(device: Device): {
  label: string;
  sublabel?: string;
  tone: 'ok' | 'warn' | 'muted';
} {
  if (device.lastStatus === 'down') {
    return { label: 'Tidak terjangkau', tone: 'muted' };
  }

  if (device.monitorProfile === 'internet') {
    return device.lastStatus === 'degraded'
      ? { label: 'Internet terganggu', tone: 'warn' }
      : { label: 'Gateway & Internet OK', tone: 'ok' };
  }

  if (device.monitorProfile === 'ip-only' || device.probeMode === 'ip-only') {
    return {
      label: 'IP Only',
      sublabel: 'SNMP dinonaktifkan',
      tone: 'muted',
    };
  }

  const pingOnly =
    device.lastError?.includes('Ping') ||
    (device.lastLatencyMs !== null &&
      !device.sysName &&
      !device.sysDescr &&
      !device.sysUptime &&
      device.upsBatteryCharge === null &&
      device.upsOutputSource === null);

  if (pingOnly) {
    return { label: 'IP terjangkau — SNMP tidak tersedia', tone: 'warn' };
  }

  const upsMissingOid =
    device.category === 'ups' &&
    device.upsBatteryCharge === null &&
    device.upsOutputSource === null &&
    device.upsBatteryVoltage === null;

  if (device.sysName) {
    return {
      label: device.sysName,
      sublabel: upsMissingOid ? 'OID UPS belum terbaca' : undefined,
      tone: 'ok',
    };
  }

  if (
    device.sysDescr ||
    device.sysUptime ||
    device.upsBatteryCharge !== null ||
    device.upsOutputSource !== null
  ) {
    return {
      label: 'SNMP aktif',
      sublabel: upsMissingOid ? 'OID UPS belum terbaca' : undefined,
      tone: 'ok',
    };
  }

  return { label: 'Menunggu cek', tone: 'muted' };
}
