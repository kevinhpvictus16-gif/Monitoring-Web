import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').unique(),
  username: text('username').notNull().unique(),
  email: text('email'),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  photoUrl: text('photo_url'),
  role: text('role').notNull().default('technician'), // 'admin' | 'technician'
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const devices = pgTable(
  'devices',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    ipAddress: text('ip_address').notNull(),
    category: text('category').notNull(), // 'router' | 'switch' | 'ap' | 'ups'
    switchType: text('switch_type'), // 'access' | 'distri' | 'core' (when category === 'switch')
    location: text('location').notNull().default(''),
    snmpCommunity: text('snmp_community').notNull().default(''),
    snmpVersion: text('snmp_version').notNull().default('2c'), // '1' | '2c'
    snmpPort: integer('snmp_port').notNull().default(161),
    monitorProfile: text('monitor_profile').notNull().default('ip-only'), // 'ip-only' | 'snmp' | 'internet'
    internetUrl: text('internet_url').notNull().default('https://www.google.com/generate_204'),
    dnsTarget: text('dns_target').notNull().default('google.com'),
    probeMode: text('probe_mode').notNull().default('live'), // 'live' | 'simulation'
    simState: text('sim_state').notNull().default('normal'), // 'normal' | 'down' | 'slow' | 'ping_blocked'
    latencyThresholdMs: integer('latency_threshold_ms').notNull().default(100),
    expectedIdentity: text('expected_identity').notNull().default(''),
    identityVerified: boolean('identity_verified').notNull().default(false),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    downSince: timestamp('down_since'),
    lastStatus: text('last_status').notNull().default('unknown'), // 'unknown' | 'up_verified' | 'up_unverified' | 'ping_blocked' | 'slow' | 'unreachable' | 'location_down'
    lastLatencyMs: integer('last_latency_ms'),
    snmpStatus: text('snmp_status').notNull().default('disabled'), // 'unknown' | 'ok' | 'timeout' | 'auth_error' | 'oid_missing' | 'disabled'
    snmpError: text('snmp_error'),
    sysUptime: text('sys_uptime'),
    sysUptimeSeconds: integer('sys_uptime_seconds'),
    sysName: text('sys_name'),
    upsOutputSource: text('ups_output_source'),
    upsBatteryVoltage: text('ups_battery_voltage'),
    upsBackupMinutes: integer('ups_backup_minutes'),
    upsTelemetryMissing: text('ups_telemetry_missing').notNull().default(''),
    upsBatterySince: timestamp('ups_battery_since'),
    lastError: text('last_error'),
    lastCheckedAt: timestamp('last_checked_at'),
    createdByUid: text('created_by_uid'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    unique('devices_ip_port_category_unique').on(
      table.ipAddress,
      table.snmpPort,
      table.category,
    ),
  ],
);

export const deviceLogs = pgTable('device_logs', {
  id: serial('id').primaryKey(),
  deviceId: integer('device_id')
    .references(() => devices.id, { onDelete: 'cascade' })
    .notNull(),
  status: text('status').notNull(),
  latencyMs: integer('latency_ms'),
  message: text('message').notNull().default(''),
  isTransition: boolean('is_transition').notNull().default(false),
  checkedAt: timestamp('checked_at').defaultNow().notNull(),
});

export const probeResults = pgTable(
  'probe_results',
  {
    id: serial('id').primaryKey(),
    deviceId: integer('device_id')
      .references(() => devices.id, { onDelete: 'cascade' })
      .notNull(),
    probeType: text('probe_type').notNull(), // 'icmp' | 'tcp' | 'dns' | 'http' | 'snmp'
    status: text('status').notNull(), // 'ok' | 'failed' | 'skipped'
    latencyMs: integer('latency_ms'),
    target: text('target').notNull().default(''),
    errorDetail: text('error_detail'),
    checkedAt: timestamp('checked_at').defaultNow().notNull(),
  },
  (table) => [
    unique('probe_results_device_type_unique').on(table.deviceId, table.probeType),
  ],
);

export const tickets = pgTable('tickets', {
  id: serial('id').primaryKey(),
  ticketNumber: text('ticket_number').notNull().unique(),
  deviceId: integer('device_id').references(() => devices.id, {
    onDelete: 'set null',
  }),
  deviceName: text('device_name').notNull(),
  deviceIp: text('device_ip').notNull(),
  deviceCategory: text('device_category').notNull().default('router'),
  title: text('title').notNull(),
  cause: text('cause').notNull().default(''),
  actionSummary: text('action_summary').notNull().default(''),
  status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'resolved'
  priority: text('priority').notNull().default('high'), // 'low' | 'medium' | 'high' | 'critical'
  createdByUid: text('created_by_uid').notNull(),
  createdByName: text('created_by_name').notNull(),
  assignedToName: text('assigned_to_name'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  resolvedAt: timestamp('resolved_at'),
});

export const ticketActions = pgTable('ticket_actions', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id')
    .references(() => tickets.id, { onDelete: 'cascade' })
    .notNull(),
  stepNumber: integer('step_number').notNull(),
  actionNote: text('action_note').notNull(),
  causeUpdate: text('cause_update'),
  statusAfter: text('status_after').notNull().default('in_progress'),
  technicianUid: text('technician_uid').notNull(),
  technicianName: text('technician_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const ticketAttachments = pgTable('ticket_attachments', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id')
    .references(() => tickets.id, { onDelete: 'cascade' })
    .notNull(),
  actionId: integer('action_id').references(() => ticketActions.id, {
    onDelete: 'set null',
  }),
  fileName: text('file_name').notNull(),
  originalName: text('original_name').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  fileUrl: text('file_url').notNull(),
  caption: text('caption').notNull().default(''),
  uploadedByUid: text('uploaded_by_uid').notNull(),
  uploadedByName: text('uploaded_by_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const telegramSettings = pgTable('telegram_settings', {
  id: serial('id').primaryKey(),
  chatId: text('chat_id').notNull().default(''),
  enabled: boolean('enabled').notNull().default(true),
  alertOnDown: boolean('alert_on_down').notNull().default(true),
  alertOnRecovery: boolean('alert_on_recovery').notNull().default(true),
  alertOnRestart: boolean('alert_on_restart').notNull().default(true),
  alertOnSnmp: boolean('alert_on_snmp').notNull().default(true),
  referenceIp1: text('reference_ip_1').notNull().default(''),
  referenceIp2: text('reference_ip_2').notNull().default(''),
  pollIntervalSec: integer('poll_interval_sec').notNull().default(60),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const alertLogs = pgTable('alert_logs', {
  id: serial('id').primaryKey(),
  channel: text('channel').notNull().default('telegram'),
  severity: text('severity').notNull().default('info'), // 'critical' | 'warning' | 'info'
  message: text('message').notNull(),
  delivered: boolean('delivered').notNull().default(false),
  errorDetail: text('error_detail'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const routerInterfaces = pgTable(
  'router_interfaces',
  {
    id: serial('id').primaryKey(),
    deviceId: integer('device_id')
      .references(() => devices.id, { onDelete: 'cascade' })
      .notNull(),
    ifIndex: integer('if_index').notNull(),
    ifName: text('if_name').notNull().default(''),
    ifDescr: text('if_descr').notNull().default(''),
    ifAlias: text('if_alias').notNull().default(''),
    ifType: integer('if_type').notNull().default(6),
    operStatus: text('oper_status').notNull().default('unknown'), // 'up' | 'down' | 'unknown'
    speedMbps: integer('speed_mbps'),
    monitored: boolean('monitored').notNull().default(true),
    lastInOctets: text('last_in_octets'),
    lastOutOctets: text('last_out_octets'),
    lastInErrors: text('last_in_errors'),
    lastOutErrors: text('last_out_errors'),
    lastSampledAt: timestamp('last_sampled_at'),
    lastInBps: doublePrecision('last_in_bps'),
    lastOutBps: doublePrecision('last_out_bps'),
    lastIntervalSec: doublePrecision('last_interval_sec'),
    lastCounterWidth: text('last_counter_width'), // '64bit' | '32bit'
    lastSysUptime: integer('last_sys_uptime'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    unique('router_interfaces_device_if_unique').on(table.deviceId, table.ifIndex),
  ],
);

export const routerTrafficSamples = pgTable('router_traffic_samples', {
  id: serial('id').primaryKey(),
  deviceId: integer('device_id')
    .references(() => devices.id, { onDelete: 'cascade' })
    .notNull(),
  ifIndex: integer('if_index').notNull(),
  inBps: doublePrecision('in_bps'),
  outBps: doublePrecision('out_bps'),
  inErrors: doublePrecision('in_errors'),
  outErrors: doublePrecision('out_errors'),
  intervalSec: doublePrecision('interval_sec'),
  inBytes: doublePrecision('in_bytes'),
  outBytes: doublePrecision('out_bytes'),
  counterWidth: text('counter_width'), // '64bit' | '32bit'
  recordedAt: timestamp('recorded_at').defaultNow().notNull(),
});

export const upsTelemetrySamples = pgTable('ups_telemetry_samples', {
  id: serial('id').primaryKey(),
  deviceId: integer('device_id')
    .references(() => devices.id, { onDelete: 'cascade' })
    .notNull(),
  batteryVoltageV: doublePrecision('battery_voltage_v'),
  inputVoltageV: doublePrecision('input_voltage_v'),
  outputVoltageV: doublePrecision('output_voltage_v'),
  backupMinutes: integer('backup_minutes'),
  outputSource: text('output_source'),
  recordedAt: timestamp('recorded_at').defaultNow().notNull(),
});

export const updownEvents = pgTable('updown_events', {
  id: serial('id').primaryKey(),
  deviceId: integer('device_id').references(() => devices.id, {
    onDelete: 'set null',
  }),
  host: text('host').notNull(),
  deviceName: text('device_name').notNull(),
  location: text('location').notNull().default(''),
  eventType: text('event_type').notNull(), // 'UP' | 'DOWN'
  rawStatus: text('raw_status').notNull(),
  durationSeconds: integer('duration_seconds'),
  message: text('message').notNull().default(''),
  occurredAt: timestamp('occurred_at').defaultNow().notNull(),
});

export const devicesRelations = relations(devices, ({ many }) => ({
  logs: many(deviceLogs),
  probeResults: many(probeResults),
  tickets: many(tickets),
  routerInterfaces: many(routerInterfaces),
  routerTrafficSamples: many(routerTrafficSamples),
  upsTelemetrySamples: many(upsTelemetrySamples),
  updownEvents: many(updownEvents),
}));

export const updownEventsRelations = relations(updownEvents, ({ one }) => ({
  device: one(devices, {
    fields: [updownEvents.deviceId],
    references: [devices.id],
  }),
}));

export const upsTelemetrySamplesRelations = relations(
  upsTelemetrySamples,
  ({ one }) => ({
    device: one(devices, {
      fields: [upsTelemetrySamples.deviceId],
      references: [devices.id],
    }),
  }),
);

export const routerInterfacesRelations = relations(routerInterfaces, ({ one }) => ({
  device: one(devices, {
    fields: [routerInterfaces.deviceId],
    references: [devices.id],
  }),
}));

export const routerTrafficSamplesRelations = relations(routerTrafficSamples, ({ one }) => ({
  device: one(devices, {
    fields: [routerTrafficSamples.deviceId],
    references: [devices.id],
  }),
}));

export const probeResultsRelations = relations(probeResults, ({ one }) => ({
  device: one(devices, {
    fields: [probeResults.deviceId],
    references: [devices.id],
  }),
}));

export const deviceLogsRelations = relations(deviceLogs, ({ one }) => ({
  device: one(devices, {
    fields: [deviceLogs.deviceId],
    references: [devices.id],
  }),
}));

export const ticketsRelations = relations(tickets, ({ one, many }) => ({
  device: one(devices, {
    fields: [tickets.deviceId],
    references: [devices.id],
  }),
  actions: many(ticketActions),
  attachments: many(ticketAttachments),
}));

export const ticketActionsRelations = relations(
  ticketActions,
  ({ one, many }) => ({
    ticket: one(tickets, {
      fields: [ticketActions.ticketId],
      references: [tickets.id],
    }),
    attachments: many(ticketAttachments),
  }),
);

export const ticketAttachmentsRelations = relations(
  ticketAttachments,
  ({ one }) => ({
    ticket: one(tickets, {
      fields: [ticketAttachments.ticketId],
      references: [tickets.id],
    }),
    action: one(ticketActions, {
      fields: [ticketAttachments.actionId],
      references: [ticketActions.id],
    }),
  }),
);
