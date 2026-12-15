import { relations } from 'drizzle-orm';
import {
  boolean,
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
    snmpCommunity: text('snmp_community').notNull().default('public'),
    snmpVersion: text('snmp_version').notNull().default('2c'), // '1' | '2c'
    snmpPort: integer('snmp_port').notNull().default(161),
    monitorProfile: text('monitor_profile').notNull().default('snmp'), // 'ip-only' | 'snmp' | 'internet'
    internetUrl: text('internet_url').notNull().default('https://www.google.com/generate_204'),
    dnsTarget: text('dns_target').notNull().default('google.com'),
    probeMode: text('probe_mode').notNull().default('live'), // 'live' | 'ip-only' | 'simulation'
    simState: text('sim_state').notNull().default('normal'), // 'normal' | 'down' | 'low_battery'
    upsBatteryThreshold: integer('ups_battery_threshold').notNull().default(25),
    lastStatus: text('last_status').notNull().default('unknown'), // 'up' | 'warning' | 'down' | 'unknown'
    lastLatencyMs: integer('last_latency_ms'),
    sysName: text('sys_name'),
    sysDescr: text('sys_descr'),
    sysUptime: text('sys_uptime'),
    upsBatteryCharge: integer('ups_battery_charge'),
    upsBatteryMinutes: integer('ups_battery_minutes'),
    upsBatteryVoltage: text('ups_battery_voltage'),
    upsBatteryTemp: integer('ups_battery_temp'),
    upsOutputSource: text('ups_output_source'),
    lastError: text('last_error'),
    lastCheckedAt: timestamp('last_checked_at'),
    createdByUid: text('created_by_uid'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [unique('devices_ip_port_unique').on(table.ipAddress, table.snmpPort)],
);

export const deviceLogs = pgTable('device_logs', {
  id: serial('id').primaryKey(),
  deviceId: integer('device_id')
    .references(() => devices.id, { onDelete: 'cascade' })
    .notNull(),
  status: text('status').notNull(), // 'up' | 'warning' | 'down'
  latencyMs: integer('latency_ms'),
  upsBatteryCharge: integer('ups_battery_charge'),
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
  alertOnUpsLow: boolean('alert_on_ups_low').notNull().default(true),
  upsThresholdDefault: integer('ups_threshold_default').notNull().default(25),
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

export const devicesRelations = relations(devices, ({ many }) => ({
  logs: many(deviceLogs),
  probeResults: many(probeResults),
  tickets: many(tickets),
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
