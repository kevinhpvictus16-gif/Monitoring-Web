export type UserRole = 'admin' | 'technician';

export type DeviceCategory = 'router' | 'switch' | 'ap' | 'ups';
export type SwitchType = 'access' | 'distri' | 'core';
export type DeviceStatus =
  | 'unknown'
  | 'up_verified'
  | 'up_unverified'
  | 'ping_blocked'
  | 'slow'
  | 'unreachable'
  | 'location_down';
export type SnmpStatus =
  | 'unknown'
  | 'ok'
  | 'timeout'
  | 'auth_error'
  | 'oid_missing'
  | 'disabled';
export type ProbeMode = 'live' | 'simulation';
export type MonitorProfile = 'ip-only' | 'snmp' | 'internet';
export type ProbeType = 'icmp' | 'tcp' | 'dns' | 'http' | 'snmp';
export type ProbeStatus = 'ok' | 'failed' | 'skipped';
export type SimState = 'normal' | 'down' | 'slow' | 'ping_blocked';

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
  category: DeviceCategory;
  switchType?: SwitchType | string | null;
  location: string;
  hasSnmpCommunity: boolean;
  snmpVersion: string;
  snmpPort: number;
  monitorProfile: MonitorProfile;
  internetUrl: string;
  dnsTarget: string;
  probeMode: ProbeMode;
  simState: SimState;
  latencyThresholdMs: number;
  expectedIdentity: string;
  identityVerified: boolean;
  consecutiveFailures: number;
  downSince: string | null;
  lastStatus: DeviceStatus;
  lastLatencyMs: number | null;
  snmpStatus: SnmpStatus;
  snmpError: string | null;
  sysUptime: string | null;
  sysUptimeSeconds: number | null;
  sysName: string | null;
  upsOutputSource: string | null;
  upsBatteryVoltage: string | null;
  upsBackupMinutes: number | null;
  upsTelemetryMissing: string[];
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
  message: string;
  isTransition: boolean;
  checkedAt: string;
}

export interface LocationSummary {
  location: string;
  total: number;
  reachable: number;
  slow: number;
  unreachable: number;
  unknown: number;
  isLocationDown: boolean;
}

export interface MonitorSummary {
  total: number;
  reachable: number;
  upVerified: number;
  upUnverified: number;
  pingBlocked: number;
  slow: number;
  unreachable: number;
  unknown: number;
  locationSummary: LocationSummary[];
}

export interface MonitorRuntime {
  isPolling: boolean;
  pollIntervalSec: number;
  lastPollStartedAt: string | null;
  lastPollFinishedAt: string | null;
  lastPollDurationMs: number | null;
  nextPollAt: string | null;
  lastCycleCount: number;
  monitorDisconnected: boolean;
  monitorDisconnectReason: string | null;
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
  hasChatId: boolean;
  chatIdMask: string;
  chatIdSource: 'env' | 'db' | 'none';
  enabled: boolean;
  alertOnDown: boolean;
  alertOnRecovery: boolean;
  alertOnRestart: boolean;
  referenceIp1: string;
  referenceIp2: string;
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
  ups: 'UPS',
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
  unknown: 'Belum dicek',
  up_verified: 'Terjangkau',
  up_unverified: 'Terjangkau',
  ping_blocked: 'Terjangkau',
  slow: 'Lambat',
  unreachable: 'Tidak terjangkau',
  location_down: 'Lokasi terputus',
};

export const SNMP_STATUS_LABELS: Record<SnmpStatus, string> = {
  unknown: 'SNMP belum dicek',
  ok: 'SNMP aktif',
  timeout: 'SNMP timeout',
  auth_error: 'Community salah',
  oid_missing: 'OID sysUpTime tidak ada',
  disabled: 'Nonaktif',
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

export function isReachableStatus(status: string): boolean {
  return (
    status === 'up_verified' ||
    status === 'up_unverified' ||
    status === 'ping_blocked' ||
    status === 'slow'
  );
}

export function isUnreachableStatus(status: string): boolean {
  return status === 'unreachable' || status === 'location_down';
}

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

export function formatDurationId(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  return `${days} hari ${hours} jam ${mins} menit`;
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
  if (device.category !== 'router') {
    return {
      label: 'IP Only',
      sublabel: 'ICMP + TCP (80/443)',
      tone: 'muted',
    };
  }

  if (device.monitorProfile === 'internet') {
    return {
      label: 'Internet / WAN',
      sublabel: 'ICMP + TCP + DNS/HTTP',
      tone: 'ok',
    };
  }

  if (device.snmpStatus === 'ok') {
    return {
      label: 'SNMP Aktif',
      sublabel: device.sysUptime ? `Uptime: ${device.sysUptime}` : undefined,
      tone: 'ok',
    };
  }

  if (device.snmpStatus === 'auth_error') {
    return {
      label: 'Community salah',
      sublabel: device.snmpError ?? undefined,
      tone: 'warn',
    };
  }

  if (device.snmpStatus === 'oid_missing') {
    return {
      label: 'OID tidak ada',
      sublabel: device.snmpError ?? undefined,
      tone: 'warn',
    };
  }

  if (device.snmpStatus === 'timeout') {
    return {
      label: 'SNMP timeout',
      sublabel: device.snmpError ?? undefined,
      tone: 'warn',
    };
  }

  return {
    label: SNMP_STATUS_LABELS[device.snmpStatus] ?? 'SNMP belum dicek',
    tone: 'muted',
  };
}
