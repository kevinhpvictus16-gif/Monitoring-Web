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
  alertOnSnmp: boolean;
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
  open: 'Menunggu',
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
  if (device.category === 'ups') {
    return {
      label: 'SNMP UPS',
      sublabel: 'ICMP + SNMP (UDP 161)',
      tone:
        device.snmpStatus === 'ok'
          ? 'ok'
          : device.snmpStatus === 'timeout'
            ? 'warn'
            : 'muted',
    };
  }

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

export type CounterWidth = '64bit' | '32bit';

export interface RouterInterface {
  id: number;
  deviceId: number;
  ifIndex: number;
  ifName: string;
  ifDescr: string;
  ifAlias: string;
  ifType: number;
  operStatus: 'up' | 'down' | 'unknown';
  speedMbps: number | null;
  monitored: boolean;
  lastInBps: number | null;
  lastOutBps: number | null;
  lastSampledAt: string | null;
  lastIntervalSec: number | null;
  lastCounterWidth: CounterWidth | null;
  displayLabel: string;
}

export interface TrafficSamplePoint {
  recordedAt: string;
  inBps: number | null;
  outBps: number | null;
  inErrors: number | null;
  outErrors: number | null;
  intervalSec?: number | null;
  inBytes?: number | null;
  outBytes?: number | null;
  counterWidth?: CounterWidth | null;
  avgInBps?: number | null;
  avgOutBps?: number | null;
  sampleCount?: number | null;
}

export interface TrafficInterfaceStats {
  currentInBps: number | null;
  currentOutBps: number | null;
  avgInBps: number | null;
  avgOutBps: number | null;
  maxInBps: number | null;
  maxOutBps: number | null;
  p95InBps: number | null;
  p95OutBps: number | null;
  totalInBytes: number;
  totalOutBytes: number;
  avgUtilInPct: number | null;
  avgUtilOutPct: number | null;
  peakUtilInPct: number | null;
  peakUtilOutPct: number | null;
  totalInErrors: number;
  totalOutErrors: number;
  sampleCount: number;
  gapCount: number;
  lastIntervalSec: number | null;
  counterWidth: CounterWidth | null;
}

export interface TrafficInterfaceSeries {
  interface: RouterInterface;
  samples: TrafficSamplePoint[];
  stats: TrafficInterfaceStats;
}

export interface RouterTrafficResponse {
  router: Device;
  from: string;
  to: string;
  pollIntervalSec: number;
  interfaces: RouterInterface[];
  series: TrafficInterfaceSeries[];
}

export function formatIfDisplayLabel(iface: {
  ifName?: string | null;
  ifDescr?: string | null;
  ifAlias?: string | null;
  ifIndex: number;
}): string {
  const name = (iface.ifName ?? '').trim();
  const descr = (iface.ifDescr ?? '').trim();
  const alias = (iface.ifAlias ?? '').trim();
  const primary = name || descr || `ifIndex-${iface.ifIndex}`;
  if (alias && alias.toLowerCase() !== primary.toLowerCase()) {
    return `${primary} (${alias})`;
  }
  if (descr && descr.toLowerCase() !== primary.toLowerCase()) {
    return `${primary} (${descr})`;
  }
  return primary;
}

export function formatTrafficBps(bps: number | null | undefined, compact = false): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '-';
  const abs = Math.abs(bps);
  if (abs === 0) return compact ? '0' : '0 bps';
  if (abs >= 1_000_000_000) {
    return `${(abs / 1_000_000_000).toFixed(2)}${compact ? 'G' : ' Gbps'}`;
  }
  if (abs >= 1_000_000) {
    return `${(abs / 1_000_000).toFixed(1)}${compact ? 'M' : ' Mbps'}`;
  }
  if (abs >= 1_000) {
    return `${(abs / 1_000).toFixed(1)}${compact ? 'K' : ' Kbps'}`;
  }
  return `${Math.round(abs)}${compact ? '' : ' bps'}`;
}

export function formatTrafficMbps(bps: number | null | undefined, compact = false): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '-';
  const abs = Math.abs(bps);
  if (abs === 0) return compact ? '0' : '0.00 Mbps';
  const mbps = abs / 1_000_000;
  if (compact) {
    if (mbps >= 100) return `${mbps.toFixed(0)}`;
    if (mbps >= 10) return `${mbps.toFixed(1)}`;
    if (mbps >= 0.1) return `${mbps.toFixed(2)}`;
    return `${mbps.toFixed(3)}`;
  }
  const decimals = mbps < 0.01 ? 4 : 2;
  return `${mbps.toFixed(decimals)} Mbps`;
}

export function formatTrafficBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '-';
  const abs = Math.max(0, Math.round(bytes));
  if (abs === 0) return '0 B';
  if (abs >= 1_000_000_000_000) {
    return `${(abs / 1_000_000_000_000).toFixed(2)} TB`;
  }
  if (abs >= 1_000_000_000) {
    return `${(abs / 1_000_000_000).toFixed(2)} GB`;
  }
  if (abs >= 1_000_000) {
    return `${(abs / 1_000_000).toFixed(2)} MB`;
  }
  if (abs >= 1_000) {
    return `${(abs / 1_000).toFixed(1)} KB`;
  }
  return `${abs.toLocaleString('id-ID')} B`;
}

export function computePercentile95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rankIdx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return Math.round(sorted[rankIdx] * 100) / 100;
}

export interface UpsTelemetrySamplePoint {
  recordedAt: string;
  batteryVoltageV: number | null;
  inputVoltageV: number | null;
  outputVoltageV: number | null;
  backupMinutes: number | null;
  outputSource: string | null;
}

export interface VoltageMetricSummary {
  current: number | null;
  min: number | null;
  avg: number | null;
  max: number | null;
}

export interface UpsTelemetryStats {
  battery: VoltageMetricSummary;
  input: VoltageMetricSummary;
  output: VoltageMetricSummary;
  latestSource: string | null;
  latestBackupMinutes: number | null;
  hasBatteryData: boolean;
  hasAcVoltageData: boolean;
  batteryEventsCount: number;
  sampleCount: number;
  gapCount: number;
}

export interface UpsTelemetryResponse {
  ups: Device;
  from: string;
  to: string;
  pollIntervalSec: number;
  samples: UpsTelemetrySamplePoint[];
  stats: UpsTelemetryStats;
}

export function formatVoltageV(volts: number | null | undefined): string {
  if (volts === null || volts === undefined || !Number.isFinite(volts)) return '-';
  return `${volts.toFixed(1)} V`;
}

export type DashboardChartRange = '24h' | '7d';

export type DashboardDonutCategoryKey = 'router' | 'switch' | 'ap' | 'ups';

export interface DashboardCategoryItem {
  key: DashboardDonutCategoryKey;
  label: string;
  count: number;
}

export interface DashboardTrendPoint {
  bucketKey: string;
  label: string;
  fullLabel: string;
  unreachable: number;
  slow: number;
}

export interface DashboardChartsResponse {
  range: DashboardChartRange;
  trends: DashboardTrendPoint[];
  totals: {
    unreachable: number;
    slow: number;
  };
  totalUnits: number;
  categoryDistribution: DashboardCategoryItem[];
}

export type UpDownEventType = 'UP' | 'DOWN' | 'SNMP_UP' | 'SNMP_DOWN';

export interface UpDownEventItem {
  id: number;
  deviceId: number | null;
  host: string;
  deviceName: string;
  location: string;
  eventType: UpDownEventType;
  rawStatus: string;
  durationSeconds: number | null;
  message: string;
  occurredAt: string;
  isOngoingDown?: boolean;
  isOngoingSnmpDown?: boolean;
}

export interface UpDownEventsResponse {
  events: UpDownEventItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  summary: {
    totalEvents: number;
    upCount: number;
    downCount: number;
    activeDownCount: number;
    snmpUpCount: number;
    snmpDownCount: number;
    activeSnmpDownCount: number;
  };
}

export function formatIsoDateTimeWib(value: string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = wib.getUTCFullYear();
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mi = String(wib.getUTCMinutes()).padStart(2, '0');
  const ss = String(wib.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function formatDurationCompact(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds)) {
    return '-';
  }
  const safe = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (days > 0) return `${days}h ${hours}j ${mins}m`;
  if (hours > 0) return `${hours}j ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}d`;
  return `${secs}d`;
}

export type SlaCalculationMode = 'monitored' | 'calendar';
export type SlaStatus = 'met' | 'breached' | 'no_data';

export interface SlaDeviceRow {
  deviceId: number;
  name: string;
  ipAddress: string;
  category: DeviceCategory | string;
  switchType: SwitchType | null;
  location: string;
  lastStatus: DeviceStatus | string;
  probeMode: ProbeMode | string;
  monitoredSeconds: number;
  uptimeSeconds: number;
  downtimeSeconds: number;
  uptimePct: number | null;
  incidentCount: number;
  slowCount: number;
  mttrSeconds: number | null;
  mtbfSeconds: number | null;
  allowedDowntimeSeconds: number;
  remainingBudgetSeconds: number | null;
  isOngoingDown: boolean;
  slaStatus: SlaStatus;
}

export interface SlaLocationRow {
  location: string;
  deviceCount: number;
  metCount: number;
  breachedCount: number;
  noDataCount: number;
  uptimePct: number | null;
  siteOutageSeconds: number;
  totalDeviceDowntimeSeconds: number;
  incidentCount: number;
  slowCount: number;
  mttrSeconds: number | null;
  slaStatus: SlaStatus;
}

export interface SlaReportSummary {
  overallUptimePct: number | null;
  totalDevices: number;
  metDevices: number;
  breachedDevices: number;
  noDataDevices: number;
  totalLocations: number;
  metLocations: number;
  breachedLocations: number;
  totalIncidents: number;
  totalDowntimeSeconds: number;
  avgMttrSeconds: number | null;
}

export interface SlaReportResponse {
  from: string;
  to: string;
  periodSeconds: number;
  mode: SlaCalculationMode;
  targetPct: number;
  monthlyAllowanceSeconds: number;
  activeMonitoringSeconds: number;
  monitoringCoveragePct: number;
  summary: SlaReportSummary;
  devices: SlaDeviceRow[];
  locations: SlaLocationRow[];
}

