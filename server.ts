import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { createPool, db } from './src/db/index.ts';
import {
  alertLogs,
  deviceLogs,
  devices,
  probeResults,
  routerInterfaces,
  routerTrafficSamples,
  telegramSettings,
  ticketActions,
  ticketAttachments,
  tickets,
  updownEvents,
  upsTelemetrySamples,
  users,
} from './src/db/schema.ts';
import {
  assertSecretEncryptionConfigured,
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  maskSecretValue,
} from './src/lib/crypto.ts';
import {
  clearSessionCookie,
  hashPassword,
  isValidPasswordLength,
  isValidUsername,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  normalizeUsername,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  signSessionToken,
  toPublicAppUser,
  verifyPassword,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  backfillUpDownEventsIfEmpty,
  formatWibTime,
  getEffectiveTelegramChatId,
  getMonitorRuntimeState,
  getOrCreateTelegramSettings,
  persistAndNotifySingleProbe,
  probeSingleDevice,
  runFullPollCycle,
  sendTelegramNotification,
  startMonitorScheduler,
  validatePublicInternetUrl,
  validateTargetIpv4,
} from './src/services/monitorEngine.ts';
import {
  collectSingleRouterTraffic,
  discoverRouterInterfaces,
  getRouterTrafficSeries,
  startRouterTrafficScheduler,
  toPublicRouterInterface,
} from './src/services/trafficEngine.ts';
import {
  DEFAULT_SLA_TARGET_PCT,
  computeSlaReport,
} from './src/services/slaEngine.ts';
import {
  getUpsTelemetrySeries,
} from './src/services/upsTelemetryEngine.ts';
import {
  isReachableStatus,
  isUnreachableStatus,
  normalizeDeviceCategory,
  type LocationSummary,
} from './src/types/monitoring.ts';

const PORT = Number(process.env.PORT) || 3000;
const VALID_CATEGORIES = ['router', 'switch', 'ap', 'ups'] as const;
const VALID_SWITCH_TYPES = ['access', 'distri', 'core'] as const;
const VALID_TICKET_STATUSES = ['open', 'in_progress', 'resolved'] as const;
const VALID_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
const VALID_DEVICE_STATUSES = [
  'unknown',
  'up_verified',
  'up_unverified',
  'ping_blocked',
  'slow',
  'unreachable',
  'location_down',
] as const;

function normalizeMonitorProfile(
  value: unknown,
  category?: string,
): 'ip-only' | 'snmp' | 'internet' {
  if (category === 'router') {
    return value === 'internet' ? 'internet' : 'snmp';
  }
  if (category === 'ups') return 'snmp';
  return 'ip-only';
}

function sanitizeSnmpErrorText(value: string | null | undefined): string | null {
  if (value == null) return null;
  return value.startsWith('Gagal query SNMP:') ? 'Gagal query SNMP' : value;
}

function sanitizeSnmpLogMessage(message: string): string {
  const match = /^(SNMP (?:Router|UPS) Error \([^)]*\): )Gagal query SNMP:/i.exec(message);
  return match ? `${match[1]}Gagal query SNMP` : message;
}

function toPublicDevice(row: typeof devices.$inferSelect) {
  const category = normalizeDeviceCategory(row.category);
  const usesSnmp = category === 'router' || category === 'ups';
  const upsTelemetryMissing =
    category === 'ups'
      ? (row.upsTelemetryMissing ?? '').split(',').filter(Boolean)
      : [];
  const hasCurrentUpsSnmp = category === 'ups' && row.snmpStatus === 'ok';
  return {
    id: row.id,
    name: row.name,
    ipAddress: row.ipAddress,
    category,
    switchType: category === 'switch' ? row.switchType ?? 'access' : null,
    location: row.location,
    hasSnmpCommunity: Boolean(usesSnmp && row.snmpCommunity),
    snmpVersion: row.snmpVersion,
    snmpPort: row.snmpPort,
    monitorProfile: normalizeMonitorProfile(row.monitorProfile, category),
    internetUrl: row.internetUrl,
    dnsTarget: row.dnsTarget,
    probeMode: row.probeMode === 'simulation' ? 'simulation' : 'live',
    simState:
      row.simState === 'down' || row.simState === 'slow' || row.simState === 'ping_blocked'
        ? row.simState
        : 'normal',
    latencyThresholdMs: row.latencyThresholdMs ?? 100,
    expectedIdentity: row.expectedIdentity ?? '',
    identityVerified: Boolean(row.identityVerified),
    consecutiveFailures: row.consecutiveFailures ?? 0,
    downSince: row.downSince ? new Date(row.downSince).toISOString() : null,
    lastStatus: row.lastStatus,
    lastLatencyMs: row.lastLatencyMs ?? null,
    snmpStatus: usesSnmp ? row.snmpStatus ?? 'unknown' : 'disabled',
    snmpError: usesSnmp ? sanitizeSnmpErrorText(row.snmpError) : null,
    sysUptime:
      usesSnmp &&
      (category !== 'ups' || hasCurrentUpsSnmp) &&
      !(category === 'ups' && upsTelemetryMissing.includes('sysUpTime'))
        ? row.sysUptime ?? null
        : null,
    sysUptimeSeconds:
      usesSnmp &&
      (category !== 'ups' || hasCurrentUpsSnmp) &&
      !(category === 'ups' && upsTelemetryMissing.includes('sysUpTime'))
        ? row.sysUptimeSeconds ?? null
        : null,
    sysName:
      usesSnmp &&
      (category !== 'ups' || hasCurrentUpsSnmp) &&
      !(category === 'ups' && upsTelemetryMissing.includes('sysName'))
        ? row.sysName ?? null
        : null,
    upsOutputSource:
      hasCurrentUpsSnmp && !upsTelemetryMissing.includes('upsOutputSource')
        ? row.upsOutputSource ?? null
        : null,
    upsBatteryVoltage:
      hasCurrentUpsSnmp && !upsTelemetryMissing.includes('upsBatteryVoltage')
        ? row.upsBatteryVoltage ?? null
        : null,
    upsBackupMinutes:
      hasCurrentUpsSnmp && !upsTelemetryMissing.includes('upsBackupMinutes')
        ? row.upsBackupMinutes ?? null
        : null,
    upsTelemetryMissing,
    lastError: sanitizeSnmpErrorText(row.lastError),
    lastCheckedAt: row.lastCheckedAt ? new Date(row.lastCheckedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function toPublicTelegramSettings(row: typeof telegramSettings.$inferSelect) {
  const effective = getEffectiveTelegramChatId(row);
  const hasChatId = Boolean(effective.chatId);
  return {
    id: row.id,
    hasChatId,
    chatIdMask: maskSecretValue(hasChatId),
    chatIdSource: effective.source,
    enabled: row.enabled,
    alertOnDown: row.alertOnDown,
    alertOnRecovery: row.alertOnRecovery,
    alertOnRestart: row.alertOnRestart,
    alertOnSnmp: row.alertOnSnmp ?? true,
    referenceIp1: row.referenceIp1 ?? '',
    referenceIp2: row.referenceIp2 ?? '',
    pollIntervalSec: row.pollIntervalSec,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function resolveCategoryAndSwitchType(
  rawCategory: unknown,
  rawSwitchType: unknown,
): { valid: boolean; category: string; switchType: string | null } {
  const cat = typeof rawCategory === 'string' ? rawCategory.trim().toLowerCase() : '';
  const st = typeof rawSwitchType === 'string' ? rawSwitchType.trim().toLowerCase() : '';

  if (cat === 'distri') {
    return { valid: true, category: 'switch', switchType: 'distri' };
  }
  if (cat === 'access' || cat === 'core') {
    return { valid: true, category: 'switch', switchType: cat };
  }
  if (cat === 'switch:distri' || cat === 'switch:access' || cat === 'switch:core') {
    return { valid: true, category: 'switch', switchType: cat.split(':')[1] };
  }
  if (cat === 'switch') {
    const resolvedSt = (VALID_SWITCH_TYPES as readonly string[]).includes(st) ? st : 'access';
    return { valid: true, category: 'switch', switchType: resolvedSt };
  }
  if ((VALID_CATEGORIES as readonly string[]).includes(cat)) {
    return { valid: true, category: cat, switchType: null };
  }
  return { valid: false, category: '', switchType: null };
}

const uploadsDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const ALLOWED_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = ALLOWED_MIME_EXT[file.mimetype] ?? '.bin';
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (Object.prototype.hasOwnProperty.call(ALLOWED_MIME_EXT, file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Format file harus JPG, PNG, WEBP, atau PDF (maks. 5 MB).'));
    }
  },
});

function verifyUploadedFileMagic(filePath: string, mimeType: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    if (mimeType === 'image/jpeg') {
      return bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mimeType === 'image/png') {
      return (
        bytesRead >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    }
    if (mimeType === 'image/webp') {
      return (
        bytesRead >= 12 &&
        buf.toString('ascii', 0, 4) === 'RIFF' &&
        buf.toString('ascii', 8, 12) === 'WEBP'
      );
    }
    if (mimeType === 'application/pdf') {
      return bytesRead >= 5 && buf.toString('ascii', 0, 5) === '%PDF-';
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

const AUTH_RATE_WINDOW_MS = 5 * 60 * 1000;
const AUTH_RATE_MAX_ATTEMPTS = 25;
const authAttemptMap = new Map<string, { count: number; resetAt: number }>();

function checkAuthRateLimit(req: express.Request): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  if (authAttemptMap.size > 2000) {
    for (const [key, entry] of authAttemptMap.entries()) {
      if (now >= entry.resetAt) authAttemptMap.delete(key);
    }
  }
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const entry = authAttemptMap.get(ip);
  if (!entry || now >= entry.resetAt) {
    authAttemptMap.set(ip, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    return { allowed: true };
  }
  if (entry.count >= AUTH_RATE_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { allowed: true };
}

function resolveSafeUploadPath(fileName: string): string | null {
  if (!/^[a-zA-Z0-9_-]+\.(jpg|png|webp|pdf)$/.test(fileName)) {
    return null;
  }
  const resolved = path.resolve(uploadsDir, fileName);
  if (!resolved.startsWith(uploadsDir + path.sep)) {
    return null;
  }
  return resolved;
}

async function generateTicketNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const [{ value }] = await db.select({ value: count() }).from(tickets);
  let seq = Number(value) + 1;
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = `TKT-${year}-${String(seq + attempt).padStart(4, '0')}`;
    const existing = await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(eq(tickets.ticketNumber, candidate))
      .limit(1);
    if (existing.length === 0) return candidate;
  }
  return `TKT-${year}-${Date.now().toString().slice(-5)}`;
}

async function runStartupMigrations(sqlPool: ReturnType<typeof createPool>) {
  if (sqlPool) {
    const ddlStatements = [
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS switch_type text',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS latency_threshold_ms integer NOT NULL DEFAULT 100',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS expected_identity text NOT NULL DEFAULT \'\'',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS identity_verified boolean NOT NULL DEFAULT false',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS consecutive_failures integer NOT NULL DEFAULT 0',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS down_since timestamp',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS snmp_status text NOT NULL DEFAULT \'disabled\'',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS snmp_error text',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS sys_uptime_seconds integer',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS sys_name text',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS ups_output_source text',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS ups_battery_voltage text',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS ups_backup_minutes integer',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS ups_telemetry_missing text NOT NULL DEFAULT \'\'',
      'ALTER TABLE devices ADD COLUMN IF NOT EXISTS ups_battery_since timestamp',
      'ALTER TABLE devices ALTER COLUMN snmp_community SET DEFAULT \'\'',
      'ALTER TABLE devices ALTER COLUMN monitor_profile SET DEFAULT \'ip-only\'',
      'ALTER TABLE devices ALTER COLUMN last_status SET DEFAULT \'unknown\'',
      'ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_ip_unique',
      'ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_ip_port_unique',
      'CREATE UNIQUE INDEX IF NOT EXISTS devices_ip_port_category_unique ON devices (ip_address, snmp_port, category)',
      'ALTER TABLE telegram_settings ADD COLUMN IF NOT EXISTS alert_on_restart boolean NOT NULL DEFAULT true',
      'ALTER TABLE telegram_settings ADD COLUMN IF NOT EXISTS alert_on_snmp boolean NOT NULL DEFAULT true',
      'ALTER TABLE telegram_settings ADD COLUMN IF NOT EXISTS reference_ip_1 text NOT NULL DEFAULT \'\'',
      'ALTER TABLE telegram_settings ADD COLUMN IF NOT EXISTS reference_ip_2 text NOT NULL DEFAULT \'\'',
      `CREATE TABLE IF NOT EXISTS router_interfaces (
        id serial PRIMARY KEY,
        device_id integer NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        if_index integer NOT NULL,
        if_name text NOT NULL DEFAULT '',
        if_descr text NOT NULL DEFAULT '',
        if_alias text NOT NULL DEFAULT '',
        if_type integer NOT NULL DEFAULT 6,
        oper_status text NOT NULL DEFAULT 'unknown',
        speed_mbps integer,
        monitored boolean NOT NULL DEFAULT true,
        last_in_octets text,
        last_out_octets text,
        last_in_errors text,
        last_out_errors text,
        last_sampled_at timestamp,
        last_in_bps double precision,
        last_out_bps double precision,
        last_sys_uptime integer,
        updated_at timestamp NOT NULL DEFAULT now()
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS router_interfaces_device_if_unique ON router_interfaces (device_id, if_index)',
      'ALTER TABLE router_interfaces ADD COLUMN IF NOT EXISTS last_interval_sec double precision',
      'ALTER TABLE router_interfaces ADD COLUMN IF NOT EXISTS last_counter_width text',
      `CREATE TABLE IF NOT EXISTS router_traffic_samples (
        id serial PRIMARY KEY,
        device_id integer NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        if_index integer NOT NULL,
        in_bps double precision,
        out_bps double precision,
        in_errors double precision,
        out_errors double precision,
        interval_sec double precision,
        in_bytes double precision,
        out_bytes double precision,
        counter_width text,
        recorded_at timestamp NOT NULL DEFAULT now()
      )`,
      'ALTER TABLE router_traffic_samples ADD COLUMN IF NOT EXISTS interval_sec double precision',
      'ALTER TABLE router_traffic_samples ADD COLUMN IF NOT EXISTS in_bytes double precision',
      'ALTER TABLE router_traffic_samples ADD COLUMN IF NOT EXISTS out_bytes double precision',
      'ALTER TABLE router_traffic_samples ADD COLUMN IF NOT EXISTS counter_width text',
      'CREATE INDEX IF NOT EXISTS router_traffic_samples_lookup_idx ON router_traffic_samples (device_id, if_index, recorded_at)',
      `CREATE TABLE IF NOT EXISTS ups_telemetry_samples (
        id serial PRIMARY KEY,
        device_id integer NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        battery_voltage_v double precision,
        input_voltage_v double precision,
        output_voltage_v double precision,
        backup_minutes integer,
        output_source text,
        recorded_at timestamp NOT NULL DEFAULT now()
      )`,
      'CREATE INDEX IF NOT EXISTS ups_telemetry_samples_lookup_idx ON ups_telemetry_samples (device_id, recorded_at)',
      `CREATE TABLE IF NOT EXISTS updown_events (
        id serial PRIMARY KEY,
        device_id integer REFERENCES devices(id) ON DELETE SET NULL,
        host text NOT NULL,
        device_name text NOT NULL,
        location text NOT NULL DEFAULT '',
        event_type text NOT NULL,
        raw_status text NOT NULL,
        duration_seconds integer,
        message text NOT NULL DEFAULT '',
        occurred_at timestamp NOT NULL DEFAULT now()
      )`,
      'CREATE INDEX IF NOT EXISTS updown_events_occurred_idx ON updown_events (occurred_at DESC)',
      'CREATE INDEX IF NOT EXISTS updown_events_type_idx ON updown_events (event_type, occurred_at DESC)',
      'CREATE INDEX IF NOT EXISTS updown_events_device_idx ON updown_events (device_id, occurred_at DESC)',
    ];
    for (const stmt of ddlStatements) {
      await sqlPool.query(stmt).catch((err) => {
        console.warn(`Optional migration statement skipped (${stmt}):`, err);
      });
    }
  }

  // Keep SNMP credentials only for categories that actively use SNMP.
  const existingDevices = await db.select().from(devices);
  for (const dev of existingDevices) {
    const normalizedCat = normalizeDeviceCategory(dev.category);
    const updates: Partial<typeof devices.$inferInsert> = {};

    if (dev.category === 'distri') {
      updates.category = 'switch';
      updates.switchType = 'distri';
    }

    if (normalizedCat !== 'router' && normalizedCat !== 'ups') {
      if (
        dev.monitorProfile !== 'ip-only' ||
        dev.snmpCommunity !== '' ||
        dev.snmpStatus !== 'disabled' ||
        dev.sysUptime !== null ||
        dev.sysUptimeSeconds !== null
      ) {
        updates.monitorProfile = 'ip-only';
        updates.snmpCommunity = '';
        updates.snmpStatus = 'disabled';
        updates.snmpError = null;
        updates.sysUptime = null;
        updates.sysUptimeSeconds = null;
      }
    } else {
      const normalizedProf = normalizeMonitorProfile(dev.monitorProfile, normalizedCat);
      if (normalizedProf !== dev.monitorProfile) {
        updates.monitorProfile = normalizedProf;
      }
      if (dev.snmpCommunity && isEncryptedSecret(dev.snmpCommunity)) {
        if (!decryptSecret(dev.snmpCommunity).trim()) updates.snmpCommunity = '';
      } else if (dev.snmpCommunity) {
        updates.snmpCommunity = encryptSecret(dev.snmpCommunity);
      }
      if (normalizedCat === 'ups' && dev.snmpStatus === 'disabled') {
        updates.snmpStatus = 'unknown';
      }
      if (normalizedProf !== 'snmp' && dev.snmpCommunity) {
        updates.snmpStatus = 'disabled';
        updates.sysUptime = null;
        updates.sysUptimeSeconds = null;
      }
    }

    if (dev.probeMode !== 'simulation' && dev.probeMode !== 'live') {
      updates.probeMode = 'live';
    }

    if (dev.lastStatus === 'up' || dev.lastStatus === 'up_unverified') {
      updates.lastStatus = 'up_verified';
    }
    else if (dev.lastStatus === 'down') updates.lastStatus = 'unreachable';
    else if (dev.lastStatus === 'warning' || dev.lastStatus === 'degraded') {
      updates.lastStatus = 'slow';
    }

    if (Object.keys(updates).length > 0) {
      await db.update(devices).set(updates).where(eq(devices.id, dev.id));
    }
  }

  // Encrypt legacy plaintext Telegram chatId if stored in DB
  const tgRows = await db.select().from(telegramSettings).limit(1);
  if (tgRows.length > 0 && tgRows[0].chatId && !isEncryptedSecret(tgRows[0].chatId)) {
    await db
      .update(telegramSettings)
      .set({ chatId: encryptSecret(tgRows[0].chatId) })
      .where(eq(telegramSettings.id, tgRows[0].id));
  }

  await backfillUpDownEventsIfEmpty().catch((err) => {
    console.warn('Up/Down backfill warning:', err);
  });
}

function isPgUniqueViolation(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : typeof error === 'object' &&
          error !== null &&
          'cause' in error &&
          typeof error.cause === 'object' &&
          error.cause !== null &&
          'code' in error.cause
        ? error.cause.code
        : null;
  return code === '23505';
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  // Only trust X-Forwarded-* when explicitly configured (e.g. TRUST_PROXY=1
  // behind a single reverse proxy). Trusting it by default lets any client
  // forge req.ip and bypass the auth rate limiter.
  const trustProxyRaw = process.env['TRUST_PROXY']?.trim();
  if (trustProxyRaw) {
    app.set(
      'trust proxy',
      /^\d+$/.test(trustProxyRaw) ? Number(trustProxyRaw) : trustProxyRaw,
    );
  }
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  assertSecretEncryptionConfigured();
  const sqlPool = createPool();
  await runStartupMigrations(sqlPool);

  // Serve uploaded documentation files safely with strict path confinement and sandboxed CSP
  app.get('/api/uploads/:filename', requireAuth, (req, res) => {
    const safePath = resolveSafeUploadPath(req.params.filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'File dokumentasi tidak ditemukan.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(safePath);
  });

  // Public auth status check
  app.get('/api/auth/status', async (_req, res) => {
    try {
      const [{ value: userCount }] = await db.select({ value: count() }).from(users);
      res.json({ needsBootstrap: Number(userCount) === 0 });
    } catch (error) {
      console.error('Auth status check failed:', error);
      res.status(500).json({ error: 'Gagal memeriksa status sistem akun.' });
    }
  });

  // Restore current logged-in session on browser refresh
  app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.appUser });
  });

  // One-time atomic bootstrap to create the first Admin account
  app.post('/api/auth/bootstrap', async (req, res) => {
    try {
      const rate = checkAuthRateLimit(req);
      if (!rate.allowed) {
        res.status(429).json({
          error: `Terlalu banyak percobaan. Coba lagi dalam ${rate.retryAfterSec ?? 60} detik.`,
        });
        return;
      }

      const username = normalizeUsername(
        typeof req.body?.username === 'string' ? req.body.username : '',
      );
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!isValidUsername(username)) {
        res.status(400).json({
          error:
            'Username harus 3–32 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
        });
        return;
      }
      if (!displayName || displayName.length > 80) {
        res.status(400).json({ error: 'Nama lengkap wajib diisi (maks. 80 karakter).' });
        return;
      }
      if (!isValidPasswordLength(password)) {
        res.status(400).json({
          error: `Password harus ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} karakter.`,
        });
        return;
      }

      const created = await db.transaction(async (tx) => {
        // Serialize concurrent bootstrap attempts; without this, two requests
        // can both observe zero users under READ COMMITTED and create two admins.
        if (sqlPool) {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(771122)`);
        }
        const [{ value: existingCount }] = await tx
          .select({ value: count() })
          .from(users);
        if (Number(existingCount) > 0) {
          return null;
        }
        const [inserted] = await tx
          .insert(users)
          .values({
            uid: `user:${username}`,
            username,
            displayName,
            passwordHash: hashPassword(password),
            role: 'admin',
            isActive: true,
          })
          .returning();
        return inserted;
      });

      if (!created) {
        res.status(403).json({
          error: 'Akun Admin sudah terdaftar. Silakan masuk menggunakan form login.',
        });
        return;
      }

      const token = signSessionToken({
        id: created.id,
        username: created.username,
        passwordHash: created.passwordHash,
      });
      setSessionCookie(req, res, token);
      res.status(201).json({ token, user: toPublicAppUser(created) });
    } catch (error) {
      console.error('Bootstrap admin failed:', error);
      res.status(500).json({ error: 'Gagal membuat akun Admin pertama.' });
    }
  });

  // Username & Password login
  app.post('/api/auth/login', async (req, res) => {
    try {
      const rate = checkAuthRateLimit(req);
      if (!rate.allowed) {
        res.status(429).json({
          error: `Terlalu banyak percobaan login. Coba lagi dalam ${rate.retryAfterSec ?? 60} detik.`,
        });
        return;
      }

      const username = normalizeUsername(
        typeof req.body?.username === 'string' ? req.body.username : '',
      );
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!username || !password) {
        res.status(400).json({ error: 'Username dan password wajib diisi.' });
        return;
      }
      if (password.length > MAX_PASSWORD_LENGTH) {
        res.status(401).json({ error: 'Username atau password salah.' });
        return;
      }

      const found = await db
        .select()
        .from(users)
        .where(eq(users.username, username))
        .limit(1);

      if (found.length === 0 || !verifyPassword(password, found[0].passwordHash)) {
        res.status(401).json({ error: 'Username atau password salah.' });
        return;
      }

      if (!found[0].isActive) {
        res.status(403).json({
          error: 'Akun Anda sedang dinonaktifkan. Hubungi Admin jaringan.',
        });
        return;
      }

      const token = signSessionToken({
        id: found[0].id,
        username: found[0].username,
        passwordHash: found[0].passwordHash,
      });
      setSessionCookie(req, res, token);
      res.json({ token, user: toPublicAppUser(found[0]) });
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({ error: 'Gagal memproses login.' });
    }
  });

  // Clear HttpOnly session cookie on logout
  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Change own password
  app.post('/api/auth/change-password', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rate = checkAuthRateLimit(req);
      if (!rate.allowed) {
        res.status(429).json({
          error: `Terlalu banyak percobaan. Coba lagi dalam ${rate.retryAfterSec ?? 60} detik.`,
        });
        return;
      }

      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword =
        typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!currentPassword || !isValidPasswordLength(newPassword)) {
        res.status(400).json({
          error: `Password lama wajib diisi dan password baru harus ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} karakter.`,
        });
        return;
      }

      const found = await db
        .select()
        .from(users)
        .where(eq(users.id, req.appUser!.id))
        .limit(1);
      if (found.length === 0 || !verifyPassword(currentPassword, found[0].passwordHash)) {
        res.status(400).json({ error: 'Password lama tidak sesuai.' });
        return;
      }

      const nextPasswordHash = hashPassword(newPassword);
      await db
        .update(users)
        .set({ passwordHash: nextPasswordHash, updatedAt: new Date() })
        .where(eq(users.id, req.appUser!.id));

      // Rotate current session so this browser stays logged in while all other sessions are invalidated
      const rotatedToken = signSessionToken({
        id: found[0].id,
        username: found[0].username,
        passwordHash: nextPasswordHash,
      });
      setSessionCookie(req, res, rotatedToken);

      res.json({ ok: true, token: rotatedToken });
    } catch (error) {
      console.error('Change password error:', error);
      res.status(500).json({ error: 'Gagal memperbarui password.' });
    }
  });

  // Update own profile (displayName and/or username; username change requires current password)
  app.patch('/api/auth/profile', requireAuth, async (req: AuthRequest, res) => {
    try {
      const found = await db
        .select()
        .from(users)
        .where(eq(users.id, req.appUser!.id))
        .limit(1);
      if (found.length === 0) {
        res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
        return;
      }

      const current = found[0];
      const updates: Partial<typeof users.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (typeof req.body?.displayName === 'string') {
        const nextDisplayName = req.body.displayName.trim();
        if (!nextDisplayName || nextDisplayName.length > 80) {
          res
            .status(400)
            .json({ error: 'Nama lengkap wajib diisi (maks. 80 karakter).' });
          return;
        }
        updates.displayName = nextDisplayName;
      }

      let usernameChanged = false;
      if (typeof req.body?.username === 'string') {
        const nextUsername = normalizeUsername(req.body.username);
        if (!isValidUsername(nextUsername)) {
          res.status(400).json({
            error:
              'Username harus 3–32 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
          });
          return;
        }
        if (nextUsername !== current.username) {
          const rate = checkAuthRateLimit(req);
          if (!rate.allowed) {
            res.status(429).json({
              error: `Terlalu banyak percobaan. Coba lagi dalam ${rate.retryAfterSec ?? 60} detik.`,
            });
            return;
          }
          const currentPassword =
            typeof req.body?.currentPassword === 'string'
              ? req.body.currentPassword
              : '';
          if (!currentPassword || !verifyPassword(currentPassword, current.passwordHash)) {
            res
              .status(400)
              .json({ error: 'Konfirmasi password saat ini tidak sesuai.' });
            return;
          }
          const duplicate = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.username, nextUsername), ne(users.id, current.id)))
            .limit(1);
          if (duplicate.length > 0) {
            res
              .status(409)
              .json({ error: `Username "${nextUsername}" sudah dipakai.` });
            return;
          }
          updates.username = nextUsername;
          usernameChanged = true;
        }
      }

      if (updates.displayName === undefined && updates.username === undefined) {
        res.status(400).json({ error: 'Tidak ada perubahan profil untuk disimpan.' });
        return;
      }

      const [updated] = await db
        .update(users)
        .set(updates)
        .where(eq(users.id, current.id))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
        return;
      }

      if (usernameChanged) {
        const rotatedToken = signSessionToken({
          id: updated.id,
          username: updated.username,
          passwordHash: updated.passwordHash,
        });
        setSessionCookie(req, res, rotatedToken);
        res.json({ user: toPublicAppUser(updated), token: rotatedToken });
        return;
      }

      res.json({ user: toPublicAppUser(updated) });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        res.status(409).json({ error: 'Username tersebut sudah dipakai.' });
        return;
      }
      console.error('Update profile error:', error);
      res.status(500).json({ error: 'Gagal memperbarui profil akun.' });
    }
  });

  app.get('/api/me', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.appUser });
  });

  app.get('/api/users', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const rows = await db
        .select()
        .from(users)
        .orderBy(asc(users.createdAt));
      res.json({ users: rows.map(toPublicAppUser) });
    } catch (error) {
      console.error('Failed to list users:', error);
      res.status(500).json({ error: 'Gagal memuat daftar pengguna.' });
    }
  });

  app.post('/api/users', requireAuth, requireAdmin, async (req, res) => {
    try {
      const username = normalizeUsername(
        typeof req.body?.username === 'string' ? req.body.username : '',
      );
      const displayName =
        typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const role = req.body?.role === 'admin' ? 'admin' : 'technician';

      if (!isValidUsername(username)) {
        res.status(400).json({
          error:
            'Username harus 3–32 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
        });
        return;
      }
      if (!displayName || displayName.length > 80) {
        res.status(400).json({ error: 'Nama lengkap wajib diisi (maks. 80 karakter).' });
        return;
      }
      if (!isValidPasswordLength(password)) {
        res.status(400).json({
          error: `Password awal harus ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} karakter.`,
        });
        return;
      }

      const duplicate = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, username))
        .limit(1);
      if (duplicate.length > 0) {
        res.status(409).json({ error: `Username "${username}" sudah dipakai.` });
        return;
      }

      const [created] = await db
        .insert(users)
        .values({
          uid: `user:${username}`,
          username,
          displayName,
          passwordHash: hashPassword(password),
          role,
          isActive: true,
        })
        .returning();

      res.status(201).json({ user: toPublicAppUser(created) });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        res.status(409).json({ error: 'Username tersebut sudah dipakai.' });
        return;
      }
      console.error('Failed to create user:', error);
      res.status(500).json({ error: 'Gagal membuat akun pengguna baru.' });
    }
  });

  app.patch('/api/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'ID pengguna tidak valid.' });
        return;
      }

      const existing = await db
        .select()
        .from(users)
        .where(eq(users.id, targetId))
        .limit(1);
      if (existing.length === 0) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
        return;
      }

      const updates: Partial<typeof users.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (req.body?.role === 'admin' || req.body?.role === 'technician') {
        updates.role = req.body.role;
      }
      if (typeof req.body?.isActive === 'boolean') {
        updates.isActive = req.body.isActive;
      }
      if (typeof req.body?.displayName === 'string') {
        const nextDisplayName = req.body.displayName.trim();
        if (!nextDisplayName || nextDisplayName.length > 80) {
          res
            .status(400)
            .json({ error: 'Nama lengkap wajib diisi (maks. 80 karakter).' });
          return;
        }
        updates.displayName = nextDisplayName;
      }
      if (typeof req.body?.username === 'string') {
        const nextUsername = normalizeUsername(req.body.username);
        if (!isValidUsername(nextUsername)) {
          res.status(400).json({
            error:
              'Username harus 3–32 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
          });
          return;
        }
        if (nextUsername !== existing[0].username) {
          const duplicate = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.username, nextUsername), ne(users.id, targetId)))
            .limit(1);
          if (duplicate.length > 0) {
            res
              .status(409)
              .json({ error: `Username "${nextUsername}" sudah dipakai.` });
            return;
          }
          updates.username = nextUsername;
        }
      }
      if (typeof req.body?.newPassword === 'string' && req.body.newPassword.length > 0) {
        if (!isValidPasswordLength(req.body.newPassword)) {
          res.status(400).json({
            error: `Password baru harus ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} karakter.`,
          });
          return;
        }
        updates.passwordHash = hashPassword(req.body.newPassword);
      }

      const nextRole = updates.role ?? existing[0].role;
      const nextActive =
        typeof updates.isActive === 'boolean' ? updates.isActive : existing[0].isActive;
      if (existing[0].role === 'admin' && (nextRole !== 'admin' || !nextActive)) {
        const [{ value: activeAdminCount }] = await db
          .select({ value: count() })
          .from(users)
          .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));
        if (Number(activeAdminCount) <= 1) {
          res.status(400).json({
            error: 'Tidak dapat menonaktifkan atau menurunkan satu-satunya Admin aktif.',
          });
          return;
        }
      }

      const [updated] = await db
        .update(users)
        .set(updates)
        .where(eq(users.id, targetId))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Akun pengguna tidak ditemukan.' });
        return;
      }

      if ((updates.passwordHash || updates.username) && req.appUser?.id === updated.id) {
        const rotatedToken = signSessionToken({
          id: updated.id,
          username: updated.username,
          passwordHash: updated.passwordHash,
        });
        setSessionCookie(req, res, rotatedToken);
        res.json({ user: toPublicAppUser(updated), token: rotatedToken });
        return;
      }

      res.json({ user: toPublicAppUser(updated) });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        res.status(409).json({ error: 'Username tersebut sudah dipakai.' });
        return;
      }
      console.error('Failed to update user:', error);
      res.status(500).json({ error: 'Gagal memperbarui akun pengguna.' });
    }
  });

  app.delete('/api/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        res.status(400).json({ error: 'ID pengguna tidak valid.' });
        return;
      }
      if (req.appUser?.id === targetId) {
        res.status(400).json({ error: 'Tidak dapat menghapus akun Anda sendiri.' });
        return;
      }
      const deleted = await db
        .delete(users)
        .where(eq(users.id, targetId))
        .returning({ id: users.id });
      if (deleted.length === 0) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
        return;
      }
      res.json({ deletedId: targetId });
    } catch (error) {
      console.error('Failed to delete user:', error);
      res.status(500).json({ error: 'Gagal menghapus pengguna.' });
    }
  });

  // List devices with filtering, search, pagination, location summary, and scheduler state
  app.get('/api/devices', requireAuth, async (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
      const switchType =
        typeof req.query.switchType === 'string' ? req.query.switchType.trim() : 'all';
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
      const locationFilter =
        typeof req.query.location === 'string' ? req.query.location.trim() : '';
      const sortByRaw = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'default';
      const sortBy = (['default', 'name', 'ip', 'status', 'latency'] as const).includes(
        sortByRaw as 'default' | 'name' | 'ip' | 'status' | 'latency',
      )
        ? (sortByRaw as 'default' | 'name' | 'ip' | 'status' | 'latency')
        : 'default';
      const sortDir = req.query.sortDir === 'desc' ? 'desc' : 'asc';
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize ?? 25) || 25));

      const conditions = [];
      if (search) {
        conditions.push(
          or(
            ilike(devices.name, `%${search}%`),
            ilike(devices.ipAddress, `%${search}%`),
            ilike(devices.location, `%${search}%`),
          ),
        );
      }
      if (locationFilter) {
        if (locationFilter.toLowerCase() === 'tanpa lokasi') {
          conditions.push(
            or(
              eq(devices.location, ''),
              isNull(devices.location),
              ilike(devices.location, 'Tanpa Lokasi'),
            ),
          );
        } else {
          conditions.push(ilike(devices.location, locationFilter));
        }
      }
      if (category === 'switch') {
        conditions.push(or(eq(devices.category, 'switch'), eq(devices.category, 'distri')));
        if (switchType === 'distri') {
          conditions.push(or(eq(devices.switchType, 'distri'), eq(devices.category, 'distri')));
        } else if (switchType === 'core') {
          conditions.push(eq(devices.switchType, 'core'));
        } else if (switchType === 'access') {
          conditions.push(
            and(
              eq(devices.category, 'switch'),
              or(eq(devices.switchType, 'access'), isNull(devices.switchType)),
            ),
          );
        }
      } else if (category !== 'all' && (VALID_CATEGORIES as readonly string[]).includes(category)) {
        conditions.push(eq(devices.category, category));
      }

      if (status === 'reachable') {
        conditions.push(
          inArray(devices.lastStatus, ['up_verified', 'up_unverified', 'ping_blocked', 'slow']),
        );
      } else if (status === 'unreachable_all') {
        conditions.push(inArray(devices.lastStatus, ['unreachable', 'location_down']));
      } else if (
        status !== 'all' &&
        (VALID_DEVICE_STATUSES as readonly string[]).includes(status)
      ) {
        conditions.push(eq(devices.lastStatus, status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      let filteredTotal = 0;
      let rows: Array<typeof devices.$inferSelect> = [];

      if (sortBy === 'default') {
        const [{ value: countVal }] = await db
          .select({ value: count() })
          .from(devices)
          .where(whereClause);
        filteredTotal = Number(countVal);

        rows = await db
          .select()
          .from(devices)
          .where(whereClause)
          .orderBy(
            sql`CASE ${devices.lastStatus} WHEN 'location_down' THEN 0 WHEN 'unreachable' THEN 1 WHEN 'slow' THEN 2 WHEN 'ping_blocked' THEN 3 WHEN 'up_unverified' THEN 4 WHEN 'unknown' THEN 5 ELSE 6 END`,
            asc(devices.name),
          )
          .limit(pageSize)
          .offset((page - 1) * pageSize);
      } else if (sortBy === 'name') {
        // Name sorting stays in SQL: the generic branch below loads every
        // matching row into memory, which is wasteful for paginated reads.
        const [{ value: countVal }] = await db
          .select({ value: count() })
          .from(devices)
          .where(whereClause);
        filteredTotal = Number(countVal);

        rows = await db
          .select()
          .from(devices)
          .where(whereClause)
          .orderBy(
            sortDir === 'asc' ? asc(devices.name) : desc(devices.name),
            asc(devices.id),
          )
          .limit(pageSize)
          .offset((page - 1) * pageSize);
      } else {
        const matched = await db.select().from(devices).where(whereClause);
        const dir = sortDir === 'asc' ? 1 : -1;
        const STATUS_RANK: Record<string, number> = {
          location_down: 0,
          unreachable: 1,
          slow: 2,
          ping_blocked: 3,
          up_unverified: 4,
          unknown: 5,
          up_verified: 6,
        };
        const ipToNum = (ip: string) => {
          const p = ip.split('.').map((x) => Number(x) || 0);
          if (p.length !== 4) return 0;
          return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
        };

        matched.sort((a, b) => {
          let cmp = 0;
          if (sortBy === 'ip') {
            cmp = (ipToNum(a.ipAddress) - ipToNum(b.ipAddress)) * dir;
          } else if (sortBy === 'status') {
            cmp = ((STATUS_RANK[a.lastStatus] ?? 9) - (STATUS_RANK[b.lastStatus] ?? 9)) * dir;
          } else if (sortBy === 'latency') {
            const la = a.lastLatencyMs;
            const lb = b.lastLatencyMs;
            if (la === null && lb === null) cmp = 0;
            else if (la === null) cmp = 1;
            else if (lb === null) cmp = -1;
            else cmp = (la - lb) * dir;
          }
          return cmp !== 0 ? cmp : a.name.localeCompare(b.name, 'id');
        });

        filteredTotal = matched.length;
        rows = matched.slice((page - 1) * pageSize, page * pageSize);
      }

      const allStats = await db
        .select({
          lastStatus: devices.lastStatus,
          location: devices.location,
        })
        .from(devices);

      let upVerified = 0;
      let upUnverified = 0;
      let pingBlocked = 0;
      let slow = 0;
      let unreachable = 0;
      let unknown = 0;

      const locMap = new Map<
        string,
        {
          location: string;
          total: number;
          reachable: number;
          slow: number;
          unreachable: number;
          unknown: number;
          hasLocationDownFlag: boolean;
        }
      >();

      for (const item of allStats) {
        if (item.lastStatus === 'up_verified') upVerified++;
        else if (item.lastStatus === 'up_unverified') upUnverified++;
        else if (item.lastStatus === 'ping_blocked') pingBlocked++;
        else if (item.lastStatus === 'slow') slow++;
        else if (isUnreachableStatus(item.lastStatus)) unreachable++;
        else unknown++;

        const locName = (item.location ?? '').trim() || 'Tanpa Lokasi';
        const locKey = locName.toLowerCase();
        const entry = locMap.get(locKey) ?? {
          location: locName,
          total: 0,
          reachable: 0,
          slow: 0,
          unreachable: 0,
          unknown: 0,
          hasLocationDownFlag: false,
        };
        entry.total++;
        if (item.lastStatus === 'slow') {
          entry.slow++;
          entry.reachable++;
        } else if (isReachableStatus(item.lastStatus)) {
          entry.reachable++;
        } else if (isUnreachableStatus(item.lastStatus)) {
          entry.unreachable++;
          if (item.lastStatus === 'location_down') entry.hasLocationDownFlag = true;
        } else {
          entry.unknown++;
        }
        locMap.set(locKey, entry);
      }

      const locationSummary: LocationSummary[] = Array.from(locMap.values())
        .map((entry) => ({
          location: entry.location,
          total: entry.total,
          reachable: entry.reachable,
          slow: entry.slow,
          unreachable: entry.unreachable,
          unknown: entry.unknown,
          isLocationDown:
            entry.location !== 'Tanpa Lokasi' &&
            (entry.hasLocationDownFlag ||
              entry.unreachable >= 2 ||
              (entry.total >= 2 && entry.unreachable === entry.total)),
        }))
        .sort((a, b) => {
          if (a.isLocationDown !== b.isLocationDown) return a.isLocationDown ? -1 : 1;
          if (a.unreachable !== b.unreachable) return b.unreachable - a.unreachable;
          return a.location.localeCompare(b.location);
        });

      res.json({
        devices: rows.map(toPublicDevice),
        pagination: {
          page,
          pageSize,
          total: Number(filteredTotal),
          totalPages: Math.max(1, Math.ceil(Number(filteredTotal) / pageSize)),
        },
        summary: {
          total: allStats.length,
          reachable: upVerified + upUnverified + pingBlocked + slow,
          upVerified,
          upUnverified,
          pingBlocked,
          slow,
          unreachable,
          unknown,
          locationSummary,
        },
        runtime: getMonitorRuntimeState(),
      });
    } catch (error) {
      console.error('Failed to load devices:', error);
      res.status(500).json({ error: 'Gagal memuat daftar perangkat.' });
    }
  });

  app.get('/api/dashboard/charts', requireAuth, async (req, res) => {
    try {
      const range = req.query.range === '7d' ? '7d' : '24h';
      const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
      const MONTHS_ID = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'Mei',
        'Jun',
        'Jul',
        'Agu',
        'Sep',
        'Okt',
        'Nov',
        'Des',
      ];
      const nowMs = Date.now();
      const wibNow = new Date(nowMs + WIB_OFFSET_MS);

      const buckets: Array<{
        bucketKey: string;
        label: string;
        fullLabel: string;
        unreachable: number;
        slow: number;
      }> = [];
      const bucketMap = new Map<string, (typeof buckets)[number]>();

      let fromUtcDate: Date;

      if (range === '7d') {
        const todayStartWibMs = Date.UTC(
          wibNow.getUTCFullYear(),
          wibNow.getUTCMonth(),
          wibNow.getUTCDate(),
        );
        const startWibMs = todayStartWibMs - 6 * 86_400_000;
        fromUtcDate = new Date(startWibMs - WIB_OFFSET_MS);

        for (let i = 0; i < 7; i++) {
          const dayWibMs = startWibMs + i * 86_400_000;
          const d = new Date(dayWibMs);
          const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
          const shortDate = `${d.getUTCDate()} ${MONTHS_ID[d.getUTCMonth()]}`;
          const entry = {
            bucketKey: key,
            label: shortDate,
            fullLabel: `${shortDate} ${d.getUTCFullYear()} (WIB)`,
            unreachable: 0,
            slow: 0,
          };
          buckets.push(entry);
          bucketMap.set(key, entry);
        }
      } else {
        const currentHourWibMs = Date.UTC(
          wibNow.getUTCFullYear(),
          wibNow.getUTCMonth(),
          wibNow.getUTCDate(),
          wibNow.getUTCHours(),
        );
        const startWibMs = currentHourWibMs - 23 * 3_600_000;
        fromUtcDate = new Date(startWibMs - WIB_OFFSET_MS);

        for (let i = 0; i < 24; i++) {
          const hourWibMs = startWibMs + i * 3_600_000;
          const d = new Date(hourWibMs);
          const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCHours()).padStart(2, '0')}`;
          const hh = String(d.getUTCHours()).padStart(2, '0');
          const entry = {
            bucketKey: key,
            label: `${hh}:00`,
            fullLabel: `${d.getUTCDate()} ${MONTHS_ID[d.getUTCMonth()]}, ${hh}:00 WIB`,
            unreachable: 0,
            slow: 0,
          };
          buckets.push(entry);
          bucketMap.set(key, entry);
        }
      }

      const [logs, allDeviceRows] = await Promise.all([
        db
          .select({
            status: deviceLogs.status,
            message: deviceLogs.message,
            checkedAt: deviceLogs.checkedAt,
          })
          .from(deviceLogs)
          .where(
            and(
              gte(deviceLogs.checkedAt, fromUtcDate),
              inArray(deviceLogs.status, ['unreachable', 'location_down', 'slow']),
            ),
          ),
        db
          .select({
            category: devices.category,
          })
          .from(devices),
      ]);

      let totalUnreachable = 0;
      let totalSlow = 0;

      for (const log of logs) {
        const msg = log.message ?? '';
        if (
          msg.startsWith('SNMP ') ||
          msg.startsWith('Sumber daya UPS:') ||
          msg.startsWith('Router restart')
        ) {
          continue;
        }
        const ts = new Date(log.checkedAt).getTime();
        if (!Number.isFinite(ts)) continue;
        const wibDate = new Date(ts + WIB_OFFSET_MS);
        const key =
          range === '7d'
            ? `${wibDate.getUTCFullYear()}-${String(wibDate.getUTCMonth() + 1).padStart(2, '0')}-${String(wibDate.getUTCDate()).padStart(2, '0')}`
            : `${wibDate.getUTCFullYear()}-${String(wibDate.getUTCMonth() + 1).padStart(2, '0')}-${String(wibDate.getUTCDate()).padStart(2, '0')}-${String(wibDate.getUTCHours()).padStart(2, '0')}`;
        const bucket = bucketMap.get(key);
        if (!bucket) continue;

        if (log.status === 'slow') {
          bucket.slow += 1;
          totalSlow += 1;
        } else if (log.status === 'unreachable' || log.status === 'location_down') {
          bucket.unreachable += 1;
          totalUnreachable += 1;
        }
      }

      const categoryCounts: Record<'router' | 'switch' | 'ap' | 'ups', number> = {
        router: 0,
        switch: 0,
        ap: 0,
        ups: 0,
      };

      for (const d of allDeviceRows) {
        const rawCat = String(d.category ?? '').toLowerCase();
        if (rawCat === 'router') {
          categoryCounts.router += 1;
        } else if (rawCat === 'ap') {
          categoryCounts.ap += 1;
        } else if (rawCat === 'ups') {
          categoryCounts.ups += 1;
        } else {
          categoryCounts.switch += 1;
        }
      }

      const categoryDistribution = [
        { key: 'router' as const, label: 'Router', count: categoryCounts.router },
        { key: 'switch' as const, label: 'Switch', count: categoryCounts.switch },
        { key: 'ap' as const, label: 'Access Point', count: categoryCounts.ap },
        { key: 'ups' as const, label: 'UPS', count: categoryCounts.ups },
      ];

      res.json({
        range,
        trends: buckets,
        totals: {
          unreachable: totalUnreachable,
          slow: totalSlow,
        },
        totalUnits: allDeviceRows.length,
        categoryDistribution,
      });
    } catch (error) {
      console.error('Failed to load dashboard charts:', error);
      res.status(500).json({ error: 'Gagal memuat grafik dashboard.' });
    }
  });

  // UP/Down Transition Report API
  app.get('/api/updown-events', requireAuth, async (req, res) => {
    try {
      const fromDateRaw =
        typeof req.query.fromDate === 'string' ? req.query.fromDate.trim() : '';
      const toDateRaw =
        typeof req.query.toDate === 'string' ? req.query.toDate.trim() : '';
      const statusRaw =
        typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : 'ALL';
      const categoryRaw =
        typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : 'all';
      const searchRaw =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const sortByRaw =
        typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'occurredAt';
      const sortDirRaw =
        typeof req.query.sortDir === 'string' ? req.query.sortDir.trim().toLowerCase() : 'desc';
      const exportAll =
        req.query.exportAll === '1' || req.query.exportAll === 'true';

      const requestedPageSize = Number(req.query.pageSize) || 10;
      const pageSize = exportAll
        ? 5000
        : [10, 25, 50, 100].includes(requestedPageSize)
          ? requestedPageSize
          : 10;
      const requestedPage = Math.max(1, Number(req.query.page) || 1);

      const conditions = [];
      let eventTypeCondition: ReturnType<typeof eq> | null = null;

      const isCategoryFiltered =
        categoryRaw === 'router' ||
        categoryRaw === 'switch' ||
        categoryRaw === 'ap' ||
        categoryRaw === 'ups';
      let categoryDeviceIds: number[] | null = null;

      if (isCategoryFiltered) {
        const matchedCategoryDevices = await db
          .select({ id: devices.id })
          .from(devices)
          .where(
            categoryRaw === 'switch'
              ? inArray(devices.category, ['switch', 'distri'])
              : eq(devices.category, categoryRaw),
          );
        categoryDeviceIds = matchedCategoryDevices.map((d) => d.id);
        if (categoryDeviceIds.length === 0) {
          res.json({
            events: [],
            pagination: {
              page: 1,
              pageSize,
              total: 0,
              totalPages: 1,
            },
            summary: {
              totalEvents: 0,
              upCount: 0,
              downCount: 0,
              activeDownCount: 0,
              snmpUpCount: 0,
              snmpDownCount: 0,
              activeSnmpDownCount: 0,
            },
          });
          return;
        }
        conditions.push(inArray(updownEvents.deviceId, categoryDeviceIds));
      }

      const parseWibFilterDate = (raw: string, bound: 'start' | 'end'): Date | null => {
        if (!raw) return null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
          const suffix = bound === 'start' ? 'T00:00:00.000+07:00' : 'T23:59:59.999+07:00';
          const dt = new Date(`${raw}${suffix}`);
          return Number.isNaN(dt.getTime()) ? null : dt;
        }
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) {
          const suffix = bound === 'start' ? ':00.000+07:00' : ':59.999+07:00';
          const dt = new Date(`${raw}${suffix}`);
          return Number.isNaN(dt.getTime()) ? null : dt;
        }
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
          const suffix = bound === 'start' ? '.000+07:00' : '.999+07:00';
          const dt = new Date(`${raw}${suffix}`);
          return Number.isNaN(dt.getTime()) ? null : dt;
        }
        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      };

      const fromDt = parseWibFilterDate(fromDateRaw, 'start');
      if (fromDt) {
        conditions.push(gte(updownEvents.occurredAt, fromDt));
      }

      const toDt = parseWibFilterDate(toDateRaw, 'end');
      if (toDt) {
        conditions.push(lte(updownEvents.occurredAt, toDt));
      }

      if (
        statusRaw === 'UP' ||
        statusRaw === 'DOWN' ||
        statusRaw === 'SNMP_UP' ||
        statusRaw === 'SNMP_DOWN'
      ) {
        eventTypeCondition = eq(updownEvents.eventType, statusRaw);
        conditions.push(eventTypeCondition);
      }

      if (searchRaw) {
        const term = `%${searchRaw}%`;
        conditions.push(
          or(
            ilike(updownEvents.host, term),
            ilike(updownEvents.deviceName, term),
            ilike(updownEvents.location, term),
          ),
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      // Header summary describes the whole (date/search) selection, not the
      // event-type tab the user picked, so drop only the status condition.
      const summaryConditions = eventTypeCondition
        ? conditions.filter((condition) => condition !== eventTypeCondition)
        : conditions;
      const summaryWhereClause =
        summaryConditions.length > 0 ? and(...summaryConditions) : undefined;

      const [{ value: totalRaw }] = await db
        .select({ value: count() })
        .from(updownEvents)
        .where(whereClause);
      const total = Number(totalRaw);

      const [{ value: summaryTotalRaw }] = await db
        .select({ value: count() })
        .from(updownEvents)
        .where(summaryWhereClause);
      const summaryTotal = Number(summaryTotalRaw);
      const totalPages = exportAll ? 1 : Math.max(1, Math.ceil(total / pageSize));
      const page = exportAll ? 1 : Math.min(requestedPage, totalPages);
      const offset = exportAll ? 0 : (page - 1) * pageSize;

      const dirFn = sortDirRaw === 'asc' ? asc : desc;
      const orderExpr =
        sortByRaw === 'host'
          ? [dirFn(updownEvents.host), desc(updownEvents.occurredAt), desc(updownEvents.id)]
          : sortByRaw === 'deviceName'
            ? [dirFn(updownEvents.deviceName), desc(updownEvents.occurredAt), desc(updownEvents.id)]
            : sortByRaw === 'eventType'
              ? [dirFn(updownEvents.eventType), desc(updownEvents.occurredAt), desc(updownEvents.id)]
              : [dirFn(updownEvents.occurredAt), dirFn(updownEvents.id)];

      const rows = await db
        .select()
        .from(updownEvents)
        .where(whereClause)
        .orderBy(...orderExpr)
        .limit(pageSize)
        .offset(offset);

      const countByEventType = async (eventType: string): Promise<number> => {
        const [{ value }] = await db
          .select({ value: count() })
          .from(updownEvents)
          .where(
            summaryWhereClause
              ? and(summaryWhereClause, eq(updownEvents.eventType, eventType))
              : eq(updownEvents.eventType, eventType),
          );
        return Number(value);
      };
      const upCount = await countByEventType('UP');
      const downCount = await countByEventType('DOWN');
      const snmpUpCount = await countByEventType('SNMP_UP');
      const snmpDownCount = await countByEventType('SNMP_DOWN');

      const downDevices = await db
        .select({ id: devices.id })
        .from(devices)
        .where(
          categoryDeviceIds
            ? and(
                inArray(devices.id, categoryDeviceIds),
                inArray(devices.lastStatus, ['unreachable', 'location_down']),
              )
            : inArray(devices.lastStatus, ['unreachable', 'location_down']),
        );
      const downDeviceIds = downDevices.map((d) => d.id);

      const latestDownEventIds = new Set<number>();
      if (downDeviceIds.length > 0) {
        const latestEvents = await db
          .select({
            id: updownEvents.id,
            deviceId: updownEvents.deviceId,
            eventType: updownEvents.eventType,
          })
          .from(updownEvents)
          .where(
            and(
              inArray(updownEvents.deviceId, downDeviceIds),
              inArray(updownEvents.eventType, ['UP', 'DOWN']),
            ),
          )
          .orderBy(desc(updownEvents.occurredAt), desc(updownEvents.id));

        const seenDevices = new Set<number>();
        for (const ev of latestEvents) {
          if (!ev.deviceId || seenDevices.has(ev.deviceId)) continue;
          seenDevices.add(ev.deviceId);
          if (ev.eventType === 'DOWN') {
            latestDownEventIds.add(ev.id);
          }
        }
      }

      const snmpDownDevices = await db
        .select({ id: devices.id })
        .from(devices)
        .where(
          categoryDeviceIds
            ? and(
                inArray(devices.id, categoryDeviceIds),
                eq(devices.snmpStatus, 'timeout'),
                inArray(devices.lastStatus, [
                  'up_verified',
                  'up_unverified',
                  'ping_blocked',
                  'slow',
                ]),
              )
            : and(
                eq(devices.snmpStatus, 'timeout'),
                inArray(devices.lastStatus, [
                  'up_verified',
                  'up_unverified',
                  'ping_blocked',
                  'slow',
                ]),
              ),
        );
      const snmpDownDeviceIds = snmpDownDevices.map((d) => d.id);

      const latestSnmpDownEventIds = new Set<number>();
      if (snmpDownDeviceIds.length > 0) {
        const latestSnmpEvents = await db
          .select({
            id: updownEvents.id,
            deviceId: updownEvents.deviceId,
            eventType: updownEvents.eventType,
          })
          .from(updownEvents)
          .where(
            and(
              inArray(updownEvents.deviceId, snmpDownDeviceIds),
              inArray(updownEvents.eventType, ['SNMP_UP', 'SNMP_DOWN']),
            ),
          )
          .orderBy(desc(updownEvents.occurredAt), desc(updownEvents.id));

        const seenSnmpDevices = new Set<number>();
        for (const ev of latestSnmpEvents) {
          if (!ev.deviceId || seenSnmpDevices.has(ev.deviceId)) continue;
          seenSnmpDevices.add(ev.deviceId);
          if (ev.eventType === 'SNMP_DOWN') {
            latestSnmpDownEventIds.add(ev.id);
          }
        }
      }

      res.json({
        events: rows.map((row) => ({
          id: row.id,
          deviceId: row.deviceId,
          host: row.host,
          deviceName: row.deviceName,
          location: row.location,
          eventType:
            row.eventType === 'DOWN' ||
            row.eventType === 'SNMP_UP' ||
            row.eventType === 'SNMP_DOWN'
              ? row.eventType
              : 'UP',
          rawStatus: row.rawStatus,
          durationSeconds: row.durationSeconds ?? null,
          message: sanitizeSnmpLogMessage(row.message),
          occurredAt: new Date(row.occurredAt).toISOString(),
          isOngoingDown: latestDownEventIds.has(row.id),
          isOngoingSnmpDown: latestSnmpDownEventIds.has(row.id),
        })),
        pagination: {
          page,
          pageSize,
          total,
          totalPages,
        },
        summary: {
          totalEvents: summaryTotal,
          upCount,
          downCount,
          activeDownCount: downDeviceIds.length,
          snmpUpCount,
          snmpDownCount,
          activeSnmpDownCount: snmpDownDeviceIds.length,
        },
      });
    } catch (error) {
      console.error('Failed to load UP/DOWN events:', error);
      res.status(500).json({ error: 'Gagal memuat riwayat event UP/Down.' });
    }
  });

  // SLA (Service Level Agreement) Report API
  app.get('/api/sla', requireAuth, async (req, res) => {
    try {
      const fromDateRaw =
        typeof req.query.fromDate === 'string' ? req.query.fromDate.trim() : '';
      const toDateRaw =
        typeof req.query.toDate === 'string' ? req.query.toDate.trim() : '';
      const targetRaw =
        typeof req.query.target === 'string'
          ? Number(req.query.target)
          : DEFAULT_SLA_TARGET_PCT;
      const modeRaw =
        typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'monitored';

      const parseWibFilterDate = (raw: string, bound: 'start' | 'end'): Date | null => {
        if (!raw) return null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
          const suffix = bound === 'start' ? 'T00:00:00.000+07:00' : 'T23:59:59.999+07:00';
          const dt = new Date(`${raw}${suffix}`);
          return Number.isNaN(dt.getTime()) ? null : dt;
        }
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) {
          const suffix = bound === 'start' ? ':00.000+07:00' : ':59.999+07:00';
          const dt = new Date(`${raw}${suffix}`);
          return Number.isNaN(dt.getTime()) ? null : dt;
        }
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
          const suffix = bound === 'start' ? '.000+07:00' : '.999+07:00';
          const dt = new Date(`${raw}${suffix}`);
          return Number.isNaN(dt.getTime()) ? null : dt;
        }
        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      };

      const now = new Date();
      const parsedTo = parseWibFilterDate(toDateRaw, 'end');
      const parsedFrom = parseWibFilterDate(fromDateRaw, 'start');
      const to = parsedTo ?? now;
      const from = parsedFrom ?? new Date(to.getTime() - 30 * 24 * 3600 * 1000);

      if (from.getTime() >= to.getTime()) {
        res.status(400).json({
          error: 'Rentang tanggal tidak valid (tanggal mulai harus sebelum tanggal akhir).',
        });
        return;
      }

      const targetPct = Number.isFinite(targetRaw)
        ? Math.max(50, Math.min(100, targetRaw))
        : DEFAULT_SLA_TARGET_PCT;
      const mode = modeRaw === 'calendar' ? 'calendar' : 'monitored';

      const report = await computeSlaReport({
        from,
        to,
        targetPct,
        mode,
      });

      res.json(report);
    } catch (error) {
      console.error('Failed to compute SLA report:', error);
      res.status(500).json({ error: 'Gagal menghitung laporan SLA.' });
    }
  });

  // Add single device manually (Admin only) - triggers initial probe & returns probe results
  app.post('/api/devices', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const ipAddress =
        typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : '';
      const catResolved = resolveCategoryAndSwitchType(
        req.body?.category,
        req.body?.switchType,
      );
      const location =
        typeof req.body?.location === 'string' ? req.body.location.trim().slice(0, 120) : '';
      const probeMode = req.body?.probeMode === 'simulation' ? 'simulation' : 'live';
      const simState =
        probeMode === 'simulation' &&
        typeof req.body?.simState === 'string' &&
        ['normal', 'down', 'slow', 'ping_blocked'].includes(req.body.simState)
          ? req.body.simState
          : 'normal';
      const monitorProfile = normalizeMonitorProfile(
        req.body?.monitorProfile,
        catResolved.category,
      );
      const usesSnmp = ['router', 'ups'].includes(catResolved.category) && monitorProfile === 'snmp';

      const rawCommunity =
        typeof req.body?.snmpCommunity === 'string' ? req.body.snmpCommunity.trim() : '';
      const snmpCommunity = usesSnmp
        ? rawCommunity
          ? encryptSecret(rawCommunity.slice(0, 64))
          : catResolved.category === 'ups' && probeMode === 'simulation'
            ? encryptSecret('netgov-ups-sim')
            : ''
        : '';
      const snmpVersion = req.body?.snmpVersion === '1' ? '1' : '2c';
      const snmpPort = Math.min(
        65535,
        Math.max(1, Number(req.body?.snmpPort ?? 161) || 161),
      );
      const rawInternetUrl =
        typeof req.body?.internetUrl === 'string' ? req.body.internetUrl.trim() : '';
      const internetUrlCheck = validatePublicInternetUrl(rawInternetUrl);
      if (!internetUrlCheck.valid) {
        res.status(400).json({ error: internetUrlCheck.reason });
        return;
      }
      const internetUrl = internetUrlCheck.url;
      const dnsTarget =
        typeof req.body?.dnsTarget === 'string' && req.body.dnsTarget.trim()
          ? req.body.dnsTarget.trim().slice(0, 253)
          : 'google.com';
      const latencyThresholdMs = Math.min(
        5000,
        Math.max(10, Math.round(Number(req.body?.latencyThresholdMs ?? 100) || 100)),
      );
      const expectedIdentity =
        typeof req.body?.expectedIdentity === 'string'
          ? req.body.expectedIdentity.trim().slice(0, 120)
          : '';

      if (!name || name.length > 100) {
        res.status(400).json({ error: 'Nama perangkat wajib diisi (maks. 100 karakter).' });
        return;
      }
      const ipCheck = validateTargetIpv4(ipAddress);
      if (!ipCheck.valid) {
        res.status(400).json({ error: ipCheck.reason });
        return;
      }
      if (!catResolved.valid) {
        res.status(400).json({
          error: 'Kategori harus salah satu dari: router, switch, ap, ups.',
        });
        return;
      }
      if (catResolved.category === 'ups' && probeMode === 'live' && !rawCommunity) {
        res.status(400).json({ error: 'Community SNMP wajib diisi untuk perangkat UPS.' });
        return;
      }

      // Allow the same address for different SNMP ports or device categories.
      const duplicate = await db
        .select({ id: devices.id, name: devices.name })
        .from(devices)
        .where(
          and(
            eq(devices.ipAddress, ipAddress),
            eq(devices.snmpPort, snmpPort),
            eq(devices.category, catResolved.category),
          ),
        )
        .limit(1);
      if (duplicate.length > 0) {
        res.status(409).json({
          error: `${ipAddress}:${snmpPort} untuk kategori ${catResolved.category} sudah terdaftar pada perangkat "${duplicate[0].name}".`,
        });
        return;
      }

      const [created] = await db
        .insert(devices)
        .values({
          name,
          ipAddress,
          category: catResolved.category,
          switchType: catResolved.switchType,
          location,
          snmpCommunity,
          snmpVersion,
          snmpPort,
          monitorProfile,
          internetUrl,
          dnsTarget,
          probeMode,
          simState,
          latencyThresholdMs,
          expectedIdentity,
          snmpStatus: usesSnmp ? 'unknown' : 'disabled',
          lastStatus: 'unknown',
          createdByUid: req.appUser?.uid ?? null,
        })
        .returning();

      const outcome = await probeSingleDevice(created);
      const updated = await persistAndNotifySingleProbe(created, outcome);

      res.status(201).json({
        device: toPublicDevice(updated),
        probes: outcome.probeResults,
      });
    } catch (error) {
      console.error('Failed to create device:', error);
      res.status(500).json({ error: 'Gagal menambahkan perangkat.' });
    }
  });

  // Seed sample government lab devices in simulation mode (Admin only)
  app.post('/api/devices/seed-demo', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const sampleDevices: Array<typeof devices.$inferInsert> = [
        {
          name: 'Core Router Pusat Data',
          ipAddress: '10.10.0.1',
          category: 'router',
          location: 'Ruang NOC Lt. 1',
          snmpCommunity: encryptSecret('netgov-noc-ro'),
          snmpVersion: '2c',
          snmpPort: 161,
          monitorProfile: 'snmp',
          probeMode: 'simulation',
          simState: 'normal',
          expectedIdentity: 'ROUTER-10-10-0-1',
          snmpStatus: 'unknown',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Switch Distribusi Gedung A',
          ipAddress: '10.10.1.2',
          category: 'switch',
          switchType: 'distri',
          location: 'Rak Distribusi Lt. 2',
          snmpCommunity: '',
          monitorProfile: 'ip-only',
          probeMode: 'simulation',
          simState: 'normal',
          expectedIdentity: 'Switch Distribusi Gedung A',
          snmpStatus: 'disabled',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Switch Akses Pelayanan Publik',
          ipAddress: '10.10.2.15',
          category: 'switch',
          switchType: 'access',
          location: 'Loket Pelayanan Terpadu',
          snmpCommunity: '',
          monitorProfile: 'ip-only',
          probeMode: 'simulation',
          simState: 'slow',
          latencyThresholdMs: 100,
          snmpStatus: 'disabled',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Access Point Aula Rapat Utama',
          ipAddress: '10.10.3.21',
          category: 'ap',
          location: 'Aula Lt. 3',
          snmpCommunity: '',
          monitorProfile: 'ip-only',
          probeMode: 'simulation',
          simState: 'ping_blocked',
          snmpStatus: 'disabled',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Access Point Ruang Pimpinan',
          ipAddress: '10.10.3.22',
          category: 'ap',
          location: 'Ruang Pimpinan Lt. 4',
          snmpCommunity: '',
          monitorProfile: 'ip-only',
          probeMode: 'simulation',
          simState: 'down',
          consecutiveFailures: 2,
          snmpStatus: 'disabled',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'UPS Server Utama Rack A',
          ipAddress: '10.10.9.10',
          category: 'ups',
          location: 'Ruang NOC Lt. 1',
          snmpCommunity: encryptSecret('netgov-ups-ro'),
          snmpVersion: '2c',
          snmpPort: 161,
          monitorProfile: 'snmp',
          probeMode: 'simulation',
          simState: 'normal',
          expectedIdentity: 'UPS-10-10-9-10',
          snmpStatus: 'unknown',
          createdByUid: req.appUser?.uid ?? null,
        },
      ];

      const inserted = await db
        .insert(devices)
        .values(sampleDevices)
        .onConflictDoNothing({
          target: [devices.ipAddress, devices.snmpPort, devices.category],
        })
        .returning();

      await runFullPollCycle();
      res.status(201).json({ insertedCount: inserted.length });
    } catch (error) {
      console.error('Failed to seed demo devices:', error);
      res.status(500).json({ error: 'Gagal membuat data contoh perangkat.' });
    }
  });

  // Update device settings (Admin) or simulation state (Admin/Technician)
  app.patch('/api/devices/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }

      const existing = await db
        .select()
        .from(devices)
        .where(eq(devices.id, id))
        .limit(1);
      if (existing.length === 0) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }

      const isAdmin = req.appUser?.role === 'admin';
      const updates: Partial<typeof devices.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (
        typeof req.body?.simState === 'string' &&
        ['normal', 'down', 'slow', 'ping_blocked'].includes(req.body.simState)
      ) {
        updates.simState = req.body.simState;
      }

      if (isAdmin) {
        if (typeof req.body?.name === 'string' && req.body.name.trim()) {
          updates.name = req.body.name.trim().slice(0, 100);
        }
        if (typeof req.body?.ipAddress === 'string' && req.body.ipAddress.trim()) {
          const check = validateTargetIpv4(req.body.ipAddress.trim());
          if (!check.valid) {
            res.status(400).json({ error: check.reason });
            return;
          }
          updates.ipAddress = req.body.ipAddress.trim();
        }
        if (typeof req.body?.category === 'string') {
          const catResolved = resolveCategoryAndSwitchType(
            req.body.category,
            req.body?.switchType ?? existing[0].switchType,
          );
          if (catResolved.valid) {
            updates.category = catResolved.category;
            updates.switchType = catResolved.switchType;
          }
        } else if (
          existing[0].category === 'switch' &&
          typeof req.body?.switchType === 'string' &&
          (VALID_SWITCH_TYPES as readonly string[]).includes(req.body.switchType)
        ) {
          updates.switchType = req.body.switchType;
        }
        if (typeof req.body?.location === 'string') {
          updates.location = req.body.location.trim().slice(0, 120);
        }
        if (req.body?.snmpVersion === '1' || req.body?.snmpVersion === '2c') {
          updates.snmpVersion = req.body.snmpVersion;
        }
        if (typeof req.body?.snmpPort === 'number' || typeof req.body?.snmpPort === 'string') {
          const parsedPort = Number(req.body.snmpPort);
          if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
            updates.snmpPort = parsedPort;
          }
        }
        if (req.body?.probeMode === 'live' || req.body?.probeMode === 'simulation') {
          updates.probeMode = req.body.probeMode;
        }
        if (
          req.body?.monitorProfile === 'ip-only' ||
          req.body?.monitorProfile === 'snmp' ||
          req.body?.monitorProfile === 'internet'
        ) {
          updates.monitorProfile = req.body.monitorProfile;
        }
        if (req.body?.internetUrl !== undefined) {
          const rawUrl = typeof req.body.internetUrl === 'string' ? req.body.internetUrl.trim() : '';
          const urlCheck = validatePublicInternetUrl(rawUrl);
          if (!urlCheck.valid) {
            res.status(400).json({ error: urlCheck.reason });
            return;
          }
          updates.internetUrl = urlCheck.url;
        }
        if (typeof req.body?.dnsTarget === 'string') {
          const dnsTarget = req.body.dnsTarget.trim().slice(0, 253);
          if (dnsTarget) updates.dnsTarget = dnsTarget;
        }
        if (typeof req.body?.latencyThresholdMs === 'number') {
          updates.latencyThresholdMs = Math.min(
            5000,
            Math.max(10, Math.round(req.body.latencyThresholdMs)),
          );
        }
        if (typeof req.body?.expectedIdentity === 'string') {
          updates.expectedIdentity = req.body.expectedIdentity.trim().slice(0, 120);
        }

        const effectiveCategory = updates.category ?? existing[0].category;
        const effectiveProfile = normalizeMonitorProfile(
          updates.monitorProfile ?? existing[0].monitorProfile,
          effectiveCategory,
        );
        updates.monitorProfile = effectiveProfile;

        const effectiveProbeMode = updates.probeMode ?? existing[0].probeMode;
        if (effectiveCategory === 'router' || effectiveCategory === 'ups') {
          const rawComm =
            typeof req.body?.snmpCommunity === 'string' ? req.body.snmpCommunity.trim() : '';
          if (
            effectiveCategory === 'ups' &&
            effectiveProbeMode === 'live' &&
            !rawComm &&
            (existing[0].category !== 'ups' || !existing[0].snmpCommunity)
          ) {
            res.status(400).json({
              error: 'Community SNMP wajib diisi untuk perangkat UPS.',
            });
            return;
          }
          if (rawComm) {
            updates.snmpCommunity = encryptSecret(rawComm.slice(0, 64));
          } else if (
            effectiveCategory === 'ups' &&
            effectiveProbeMode === 'simulation' &&
            !existing[0].snmpCommunity
          ) {
            updates.snmpCommunity = encryptSecret('netgov-ups-sim');
          }
        }
        if (effectiveCategory !== 'ups') {
          updates.upsOutputSource = null;
          updates.upsBatteryVoltage = null;
          updates.upsBackupMinutes = null;
          updates.upsTelemetryMissing = '';
          updates.upsBatterySince = null;
        }
        if (
          (effectiveCategory !== 'router' && effectiveCategory !== 'ups') ||
          effectiveProfile !== 'snmp'
        ) {
          // Non-SNMP category or Internet profile: disable SNMP while retaining the stored secret.
          updates.snmpStatus = 'disabled';
          updates.snmpError = null;
          updates.sysUptime = null;
          updates.sysUptimeSeconds = null;
        }
      }

      const targetIp = updates.ipAddress ?? existing[0].ipAddress;
      const targetPort = updates.snmpPort ?? existing[0].snmpPort;
      const targetCategory = updates.category ?? existing[0].category;
      const targetProbeMode = updates.probeMode ?? existing[0].probeMode;
      const conflict = await db
        .select({ id: devices.id, name: devices.name })
        .from(devices)
        .where(
          and(
            eq(devices.ipAddress, targetIp),
            eq(devices.snmpPort, targetPort),
            eq(devices.category, targetCategory),
            ne(devices.id, id),
          ),
        )
        .limit(1);
      if (conflict.length > 0) {
        res.status(409).json({
          error: `${targetIp}:${targetPort} untuk kategori ${targetCategory} sudah terdaftar pada perangkat "${conflict[0].name}".`,
        });
        return;
      }

      const modeOrCategoryChanged =
        targetProbeMode !== existing[0].probeMode ||
        targetCategory !== existing[0].category;
      const hostAddressChanged =
        targetIp !== existing[0].ipAddress || targetPort !== existing[0].snmpPort;

      if (modeOrCategoryChanged || (targetCategory === 'router' && hostAddressChanged)) {
        await db.delete(routerTrafficSamples).where(eq(routerTrafficSamples.deviceId, id));
        await db.delete(routerInterfaces).where(eq(routerInterfaces.deviceId, id));
      }
      if (modeOrCategoryChanged || (targetCategory === 'ups' && hostAddressChanged)) {
        await db.delete(upsTelemetrySamples).where(eq(upsTelemetrySamples.deviceId, id));
      }

      const [updated] = await db
        .update(devices)
        .set(updates)
        .where(eq(devices.id, id))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }

      const outcome = await probeSingleDevice(updated);
      const probed = await persistAndNotifySingleProbe(updated, outcome);

      res.json({
        device: toPublicDevice(probed),
        probes: outcome.probeResults,
      });
    } catch (error) {
      console.error('Failed to update device:', error);
      res.status(500).json({ error: 'Gagal memperbarui perangkat.' });
    }
  });

  app.delete('/api/devices/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const deleted = await db
        .delete(devices)
        .where(eq(devices.id, id))
        .returning({ id: devices.id });
      if (deleted.length === 0) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }
      res.json({ deletedId: id });
    } catch (error) {
      console.error('Failed to delete device:', error);
      res.status(500).json({ error: 'Gagal menghapus perangkat.' });
    }
  });

  app.get('/api/devices/:id/logs', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const logs = await db
        .select()
        .from(deviceLogs)
        .where(eq(deviceLogs.deviceId, id))
        .orderBy(desc(deviceLogs.checkedAt))
        .limit(40);
      res.json({
        logs: logs.map((log) => ({
          ...log,
          message: sanitizeSnmpLogMessage(log.message),
        })),
      });
    } catch (error) {
      console.error('Failed to fetch device logs:', error);
      res.status(500).json({ error: 'Gagal memuat riwayat perangkat.' });
    }
  });

  app.get('/api/devices/:id/probes', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const results = await db
        .select()
        .from(probeResults)
        .where(eq(probeResults.deviceId, id))
        .orderBy(desc(probeResults.checkedAt));
      res.json({
        probes: results.map((probe) => ({
          ...probe,
          errorDetail:
            probe.probeType === 'snmp'
              ? sanitizeSnmpErrorText(probe.errorDetail)
              : probe.errorDetail,
        })),
      });
    } catch (error) {
      console.error('Failed to fetch probe results:', error);
      res.status(500).json({ error: 'Gagal memuat hasil probe perangkat.' });
    }
  });

  // Router interface inventory (Router only)
  app.get('/api/devices/:id/interfaces', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const rows = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }
      const dev = rows[0];
      if (normalizeDeviceCategory(dev.category) !== 'router') {
        res.status(400).json({ error: 'Interface traffic hanya tersedia untuk kategori Router.' });
        return;
      }

      let ifaces = await db
        .select()
        .from(routerInterfaces)
        .where(eq(routerInterfaces.deviceId, id))
        .orderBy(asc(routerInterfaces.ifIndex));

      if (ifaces.length === 0 && dev.probeMode === 'simulation') {
        await discoverRouterInterfaces(dev);
        ifaces = await db
          .select()
          .from(routerInterfaces)
          .where(eq(routerInterfaces.deviceId, id))
          .orderBy(asc(routerInterfaces.ifIndex));
      }

      res.json({
        router: toPublicDevice(dev),
        interfaces: ifaces.map(toPublicRouterInterface),
      });
    } catch (error) {
      console.error('Failed to fetch router interfaces:', error);
      res.status(500).json({ error: 'Gagal memuat daftar interface router.' });
    }
  });

  // Discover interfaces via SNMP IF-MIB or Simulation (Admin only)
  app.post('/api/devices/:id/interfaces/discover', requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const rows = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }
      const dev = rows[0];
      if (normalizeDeviceCategory(dev.category) !== 'router') {
        res.status(400).json({ error: 'Scan interface hanya berlaku untuk kategori Router.' });
        return;
      }

      const result = await discoverRouterInterfaces(dev);
      if (result.interfaces.some((i) => i.monitored)) {
        await collectSingleRouterTraffic(dev, {
          isReachable: isReachableStatus(dev.lastStatus),
        }).catch(() => {});
      }

      res.json({
        interfaces: result.interfaces,
        warning: result.error,
      });
    } catch (error) {
      console.error('Failed to discover router interfaces:', error);
      res.status(500).json({ error: 'Gagal memindai interface router.' });
    }
  });

  // Toggle monitored interfaces for a Router (Admin only)
  app.patch('/api/devices/:id/interfaces', requireAuth, requireAdmin, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const rows = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }
      if (normalizeDeviceCategory(rows[0].category) !== 'router') {
        res.status(400).json({ error: 'Pengaturan interface hanya berlaku untuk kategori Router.' });
        return;
      }

      const rawIndices: unknown[] = Array.isArray(req.body?.monitoredIfIndices)
        ? req.body.monitoredIfIndices
        : [];
      const selectedSet = new Set<number>(
        rawIndices
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0),
      );

      const existing = await db
        .select()
        .from(routerInterfaces)
        .where(eq(routerInterfaces.deviceId, id))
        .orderBy(asc(routerInterfaces.ifIndex));

      for (const iface of existing) {
        const shouldMonitor = selectedSet.has(iface.ifIndex);
        if (Boolean(iface.monitored) !== shouldMonitor) {
          await db
            .update(routerInterfaces)
            .set({ monitored: shouldMonitor, updatedAt: new Date() })
            .where(eq(routerInterfaces.id, iface.id));
        }
      }

      const updated = await db
        .select()
        .from(routerInterfaces)
        .where(eq(routerInterfaces.deviceId, id))
        .orderBy(asc(routerInterfaces.ifIndex));

      res.json({
        interfaces: updated.map(toPublicRouterInterface),
      });
    } catch (error) {
      console.error('Failed to update monitored router interfaces:', error);
      res.status(500).json({ error: 'Gagal menyimpan pilihan interface router.' });
    }
  });

  const parseTimeSeriesRange = (
    query: express.Request['query'],
  ): { ok: true; fromDate: Date; toDate: Date } | { ok: false; error: string } => {
    const now = new Date();
    let toDate = now;
    let fromDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    if (typeof query.to === 'string' && query.to.trim()) {
      const parsedTo = new Date(query.to.trim());
      if (Number.isNaN(parsedTo.getTime())) {
        return { ok: false, error: 'Parameter waktu akhir (to) tidak valid.' };
      }
      toDate = parsedTo;
    }
    if (typeof query.from === 'string' && query.from.trim()) {
      const parsedFrom = new Date(query.from.trim());
      if (Number.isNaN(parsedFrom.getTime())) {
        return { ok: false, error: 'Parameter waktu awal (from) tidak valid.' };
      }
      fromDate = parsedFrom;
    }
    if (fromDate >= toDate) {
      return { ok: false, error: 'Waktu awal harus lebih awal dari waktu akhir.' };
    }

    const maxSpanMs = 30 * 24 * 60 * 60 * 1000;
    if (toDate.getTime() - fromDate.getTime() > maxSpanMs) {
      fromDate = new Date(toDate.getTime() - maxSpanMs);
    }
    return { ok: true, fromDate, toDate };
  };

  // Fetch bidirectional router traffic time series (Router only)
  app.get('/api/traffic/router/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID router tidak valid.' });
        return;
      }

      const rows = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Router tidak ditemukan.' });
        return;
      }
      const dev = rows[0];
      if (normalizeDeviceCategory(dev.category) !== 'router') {
        res.status(400).json({ error: 'Grafik traffic saat ini khusus untuk perangkat kategori Router.' });
        return;
      }

      const range = parseTimeSeriesRange(req.query);
      if (!range.ok) {
        res.status(400).json({ error: range.error });
        return;
      }

      const rawIfIndex = req.query.ifIndex ? Number(req.query.ifIndex) : null;
      const ifIndexFilter =
        rawIfIndex !== null && Number.isInteger(rawIfIndex) && rawIfIndex > 0
          ? rawIfIndex
          : null;

      const { interfaces, series } = await getRouterTrafficSeries({
        device: dev,
        from: range.fromDate,
        to: range.toDate,
        ifIndexFilter,
      });

      res.json({
        router: toPublicDevice(dev),
        from: range.fromDate.toISOString(),
        to: range.toDate.toISOString(),
        pollIntervalSec: 60,
        interfaces,
        series,
      });
    } catch (error) {
      console.error('Failed to fetch router traffic:', error);
      res.status(500).json({ error: 'Gagal memuat data traffic router.' });
    }
  });

  // Fetch UPS AC/Battery voltage & power telemetry time series (UPS only)
  app.get('/api/traffic/ups/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID UPS tidak valid.' });
        return;
      }

      const rows = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Perangkat UPS tidak ditemukan.' });
        return;
      }
      const dev = rows[0];
      if (normalizeDeviceCategory(dev.category) !== 'ups') {
        res.status(400).json({ error: 'Grafik voltase ini khusus untuk perangkat kategori UPS.' });
        return;
      }

      const range = parseTimeSeriesRange(req.query);
      if (!range.ok) {
        res.status(400).json({ error: range.error });
        return;
      }

      const { samples, stats } = await getUpsTelemetrySeries({
        device: dev,
        from: range.fromDate,
        to: range.toDate,
      });

      res.json({
        ups: toPublicDevice(dev),
        from: range.fromDate.toISOString(),
        to: range.toDate.toISOString(),
        pollIntervalSec: 60,
        samples,
        stats,
      });
    } catch (error) {
      console.error('Failed to fetch UPS telemetry:', error);
      res.status(500).json({ error: 'Gagal memuat data voltase UPS.' });
    }
  });

  // Trigger manual poll across all devices
  app.post('/api/monitor/poll', requireAuth, async (_req, res) => {
    try {
      const result = await runFullPollCycle();
      res.json({ result, runtime: getMonitorRuntimeState() });
    } catch (error) {
      console.error('Manual poll failed:', error);
      res.status(500).json({ error: 'Gagal menjalankan pemindaian perangkat.' });
    }
  });

  // Probe a single device immediately
  app.post('/api/devices/:id/probe', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID perangkat tidak valid.' });
        return;
      }
      const rows = await db
        .select()
        .from(devices)
        .where(eq(devices.id, id))
        .limit(1);
      if (rows.length === 0) {
        res.status(404).json({ error: 'Perangkat tidak ditemukan.' });
        return;
      }
      const outcome = await probeSingleDevice(rows[0]);
      const updated = await persistAndNotifySingleProbe(rows[0], outcome);
      res.json({ device: toPublicDevice(updated), probes: outcome.probeResults });
    } catch (error) {
      console.error('Single probe failed:', error);
      res.status(500).json({ error: 'Gagal menembak IP perangkat.' });
    }
  });

  // Ticketing system routes
  app.get('/api/tickets', requireAuth, async (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      const conditions = [];
      if (
        status !== 'all' &&
        (VALID_TICKET_STATUSES as readonly string[]).includes(status)
      ) {
        conditions.push(eq(tickets.status, status));
      }
      if (search) {
        conditions.push(
          or(
            ilike(tickets.ticketNumber, `%${search}%`),
            ilike(tickets.deviceName, `%${search}%`),
            ilike(tickets.deviceIp, `%${search}%`),
            ilike(tickets.title, `%${search}%`),
            ilike(tickets.cause, `%${search}%`),
          ),
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const ticketRows = await db
        .select()
        .from(tickets)
        .where(whereClause)
        .orderBy(desc(tickets.updatedAt))
        .limit(100);

      const ticketIds = ticketRows.map((t) => t.id);
      const actionsMap = new Map<number, number>();
      const attachmentsMap = new Map<number, number>();

      if (ticketIds.length > 0) {
        const actionCounts = await db
          .select({
            ticketId: ticketActions.ticketId,
            total: count(),
          })
          .from(ticketActions)
          .where(inArray(ticketActions.ticketId, ticketIds))
          .groupBy(ticketActions.ticketId);
        for (const row of actionCounts) {
          actionsMap.set(row.ticketId, Number(row.total));
        }

        const attachCounts = await db
          .select({
            ticketId: ticketAttachments.ticketId,
            total: count(),
          })
          .from(ticketAttachments)
          .where(inArray(ticketAttachments.ticketId, ticketIds))
          .groupBy(ticketAttachments.ticketId);
        for (const row of attachCounts) {
          attachmentsMap.set(row.ticketId, Number(row.total));
        }
      }

      const enriched = ticketRows.map((t) => ({
        ...t,
        actionsCount: actionsMap.get(t.id) ?? 0,
        attachmentsCount: attachmentsMap.get(t.id) ?? 0,
      }));

      res.json({ tickets: enriched });
    } catch (error) {
      console.error('Failed to list tickets:', error);
      res.status(500).json({ error: 'Gagal memuat daftar tiket.' });
    }
  });

  app.post('/api/tickets', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawDeviceId = req.body?.deviceId;
      let deviceId: number | null = null;
      if (rawDeviceId !== undefined && rawDeviceId !== null && rawDeviceId !== '') {
        const parsedDeviceId = Number(rawDeviceId);
        if (!Number.isInteger(parsedDeviceId) || parsedDeviceId <= 0) {
          res.status(400).json({ error: 'ID perangkat tidak valid.' });
          return;
        }
        deviceId = parsedDeviceId;
      }
      let deviceName =
        typeof req.body?.deviceName === 'string'
          ? req.body.deviceName.trim().slice(0, 120)
          : '';
      let deviceIp =
        typeof req.body?.deviceIp === 'string'
          ? req.body.deviceIp.trim().slice(0, 64)
          : '';
      const validDeviceCategories = ['router', 'switch', 'ap', 'ups'] as const;
      let deviceCategory =
        typeof req.body?.deviceCategory === 'string' &&
        (validDeviceCategories as readonly string[]).includes(req.body.deviceCategory.trim())
          ? req.body.deviceCategory.trim()
          : 'router';

      if (deviceId !== null) {
        const found = await db
          .select()
          .from(devices)
          .where(eq(devices.id, deviceId))
          .limit(1);
        if (found.length === 0) {
          res.status(404).json({ error: 'Perangkat untuk tiket ini tidak ditemukan.' });
          return;
        }
        deviceName = found[0].name;
        deviceIp = found[0].ipAddress;
        deviceCategory = found[0].category;
      }

      const title =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 160)
          : `Gangguan pada ${deviceName || deviceIp}`;
      const cause =
        typeof req.body?.cause === 'string' ? req.body.cause.trim().slice(0, 1000) : '';
      const initialAction =
        typeof req.body?.initialAction === 'string'
          ? req.body.initialAction.trim().slice(0, 1000)
          : '';
      const priority =
        typeof req.body?.priority === 'string' &&
        (VALID_PRIORITIES as readonly string[]).includes(req.body.priority)
          ? req.body.priority
          : 'high';
      const rawStatus =
        typeof req.body?.status === 'string' &&
        (VALID_TICKET_STATUSES as readonly string[]).includes(req.body.status)
          ? (req.body.status as (typeof VALID_TICKET_STATUSES)[number])
          : null;
      const status = rawStatus ?? (initialAction ? 'in_progress' : 'open');

      if (!deviceName || !deviceIp) {
        res.status(400).json({ error: 'Nama perangkat dan alamat IP wajib diisi.' });
        return;
      }
      if (status === 'resolved' && !initialAction) {
        res.status(400).json({
          error: 'Isi tindakan penyelesaian jika tiket langsung ditandai Selesai.',
        });
        return;
      }

      const createTicketWithUniqueNumber = async () => {
        for (let attempt = 0; ; attempt++) {
          const ticketNumber = await generateTicketNumber();
          try {
            return await db.transaction(async (tx) => {
              const [ticket] = await tx
                .insert(tickets)
                .values({
                  ticketNumber,
                  deviceId: deviceId ?? null,
                  deviceName,
                  deviceIp,
                  deviceCategory,
                  title,
                  cause,
                  actionSummary:
                    initialAction ||
                    (status === 'in_progress'
                      ? 'Tiket sedang dalam penanganan teknisi.'
                      : 'Tiket dibuat, menunggu pemeriksaan awal.'),
                  status,
                  priority,
                  createdByUid: req.appUser!.uid,
                  createdByName: req.appUser!.displayName,
                  assignedToName: req.appUser!.displayName,
                  resolvedAt: status === 'resolved' ? new Date() : null,
                })
                .returning();

              if (initialAction) {
                await tx.insert(ticketActions).values({
                  ticketId: ticket.id,
                  stepNumber: 1,
                  actionNote: initialAction,
                  causeUpdate: cause || null,
                  statusAfter: status,
                  technicianUid: req.appUser!.uid,
                  technicianName: req.appUser!.displayName,
                });
              }

              return ticket;
            });
          } catch (error) {
            const code =
              typeof error === 'object' && error !== null && 'code' in error
                ? error.code
                : typeof error === 'object' &&
                    error !== null &&
                    'cause' in error &&
                    typeof error.cause === 'object' &&
                    error.cause !== null &&
                    'code' in error.cause
                  ? error.cause.code
                  : null;
            // Another request may have taken this ticket number concurrently.
            if (code === '23505' && attempt < 2) continue;
            throw error;
          }
        }
      };

      const createdTicket = await createTicketWithUniqueNumber();

      res.status(201).json({ ticket: createdTicket });
    } catch (error) {
      console.error('Failed to create ticket:', error);
      res.status(500).json({ error: 'Gagal membuat tiket baru.' });
    }
  });

  app.get('/api/tickets/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID tiket tidak valid.' });
        return;
      }

      const found = await db
        .select()
        .from(tickets)
        .where(eq(tickets.id, id))
        .limit(1);
      if (found.length === 0) {
        res.status(404).json({ error: 'Tiket tidak ditemukan.' });
        return;
      }

      const actions = await db
        .select()
        .from(ticketActions)
        .where(eq(ticketActions.ticketId, id))
        .orderBy(asc(ticketActions.stepNumber), asc(ticketActions.createdAt));

      const attachments = await db
        .select()
        .from(ticketAttachments)
        .where(eq(ticketAttachments.ticketId, id))
        .orderBy(desc(ticketAttachments.createdAt));

      res.json({
        ticket: found[0],
        actions,
        attachments,
      });
    } catch (error) {
      console.error('Failed to load ticket detail:', error);
      res.status(500).json({ error: 'Gagal memuat detail tiket.' });
    }
  });

  app.patch('/api/tickets/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'ID tiket tidak valid.' });
        return;
      }

      const updates: Partial<typeof tickets.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (typeof req.body?.cause === 'string') {
        updates.cause = req.body.cause.trim().slice(0, 1500);
      }
      if (typeof req.body?.title === 'string' && req.body.title.trim()) {
        updates.title = req.body.title.trim().slice(0, 160);
      }
      if (
        typeof req.body?.status === 'string' &&
        (VALID_TICKET_STATUSES as readonly string[]).includes(req.body.status)
      ) {
        updates.status = req.body.status;
        updates.resolvedAt = req.body.status === 'resolved' ? new Date() : null;
      }
      if (
        typeof req.body?.priority === 'string' &&
        (VALID_PRIORITIES as readonly string[]).includes(req.body.priority)
      ) {
        updates.priority = req.body.priority;
      }

      const [updated] = await db
        .update(tickets)
        .set(updates)
        .where(eq(tickets.id, id))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Tiket tidak ditemukan.' });
        return;
      }
      res.json({ ticket: updated });
    } catch (error) {
      console.error('Failed to update ticket:', error);
      res.status(500).json({ error: 'Gagal memperbarui tiket.' });
    }
  });

  app.post('/api/tickets/:id/actions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ticketId = Number(req.params.id);
      if (!Number.isInteger(ticketId) || ticketId <= 0) {
        res.status(400).json({ error: 'ID tiket tidak valid.' });
        return;
      }

      const actionNote =
        typeof req.body?.actionNote === 'string' ? req.body.actionNote.trim() : '';
      const causeUpdate =
        typeof req.body?.causeUpdate === 'string' ? req.body.causeUpdate.trim() : '';
      const statusAfter =
        typeof req.body?.statusAfter === 'string' &&
        (VALID_TICKET_STATUSES as readonly string[]).includes(req.body.statusAfter)
          ? req.body.statusAfter
          : 'in_progress';

      if (!actionNote) {
        res.status(400).json({ error: 'Catatan tindakan (Action) wajib diisi.' });
        return;
      }

      const result = await db.transaction(async (tx) => {
        const existingTicket = await tx
          .select()
          .from(tickets)
          .where(eq(tickets.id, ticketId))
          .limit(1);
        if (existingTicket.length === 0) return null;

        const [{ value: existingCount }] = await tx
          .select({ value: count() })
          .from(ticketActions)
          .where(eq(ticketActions.ticketId, ticketId));

        const [createdAction] = await tx
          .insert(ticketActions)
          .values({
            ticketId,
            stepNumber: Number(existingCount) + 1,
            actionNote: actionNote.slice(0, 1500),
            causeUpdate: causeUpdate ? causeUpdate.slice(0, 1500) : null,
            statusAfter,
            technicianUid: req.appUser!.uid,
            technicianName: req.appUser!.displayName,
          })
          .returning();

        const [updatedTicket] = await tx
          .update(tickets)
          .set({
            actionSummary: actionNote.slice(0, 500),
            cause: causeUpdate ? causeUpdate.slice(0, 1500) : existingTicket[0].cause,
            status: statusAfter,
            assignedToName: req.appUser!.displayName,
            updatedAt: new Date(),
            resolvedAt: statusAfter === 'resolved' ? new Date() : null,
          })
          .where(eq(tickets.id, ticketId))
          .returning();

        return { action: createdAction, ticket: updatedTicket };
      });

      if (!result) {
        res.status(404).json({ error: 'Tiket tidak ditemukan.' });
        return;
      }

      res.status(201).json(result);
    } catch (error) {
      console.error('Failed to add ticket action:', error);
      res.status(500).json({ error: 'Gagal menambahkan baris pada Tabel Action.' });
    }
  });

  app.post(
    '/api/tickets/:id/attachments',
    requireAuth,
    (req, res, next) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          res.status(400).json({
            error:
              err instanceof Error
                ? err.message
                : 'Gagal mengunggah file dokumentasi.',
          });
          return;
        }
        next();
      });
    },
    async (req: AuthRequest, res) => {
      try {
        const ticketId = Number(req.params.id);
        if (!Number.isInteger(ticketId) || ticketId <= 0) {
          if (req.file?.path && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
          }
          res.status(400).json({ error: 'ID tiket tidak valid.' });
          return;
        }

        if (!req.file) {
          res.status(400).json({ error: 'Pilih file foto atau PDF dokumentasi terlebih dahulu.' });
          return;
        }

        if (!verifyUploadedFileMagic(req.file.path, req.file.mimetype)) {
          if (fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
          }
          res.status(400).json({
            error: 'Isi file tidak cocok dengan format JPG, PNG, WEBP, atau PDF yang diizinkan.',
          });
          return;
        }

        const existingTicket = await db
          .select({ id: tickets.id })
          .from(tickets)
          .where(eq(tickets.id, ticketId))
          .limit(1);
        if (existingTicket.length === 0) {
          fs.unlinkSync(req.file.path);
          res.status(404).json({ error: 'Tiket tidak ditemukan.' });
          return;
        }

        const rawActionId = req.body?.actionId;
        let actionId: number | null = null;
        if (rawActionId !== undefined && rawActionId !== null && String(rawActionId).trim() !== '') {
          const parsedActionId = Number(rawActionId);
          if (!Number.isInteger(parsedActionId) || parsedActionId <= 0) {
            if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            res.status(400).json({ error: 'ID aksi tiket tidak valid.' });
            return;
          }
          const actionRow = await db
            .select({ id: ticketActions.id })
            .from(ticketActions)
            .where(
              and(
                eq(ticketActions.id, parsedActionId),
                eq(ticketActions.ticketId, ticketId),
              ),
            )
            .limit(1);
          if (actionRow.length === 0) {
            if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            res.status(400).json({ error: 'Aksi tiket tidak ditemukan pada tiket ini.' });
            return;
          }
          actionId = parsedActionId;
        }
        const caption =
          typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 200) : '';

        const [attachment] = await db
          .insert(ticketAttachments)
          .values({
            ticketId,
            actionId,
            fileName: req.file.filename,
            originalName: req.file.originalname.slice(0, 200),
            mimeType: req.file.mimetype,
            fileSize: req.file.size,
            fileUrl: `/api/uploads/${req.file.filename}`,
            caption,
            uploadedByUid: req.appUser!.uid,
            uploadedByName: req.appUser!.displayName,
          })
          .returning();

        await db
          .update(tickets)
          .set({ updatedAt: new Date() })
          .where(eq(tickets.id, ticketId));

        res.status(201).json({ attachment });
      } catch (error) {
        console.error('Attachment upload failed:', error);
        if (req.file?.path && fs.existsSync(req.file.path)) {
          try {
            fs.unlinkSync(req.file.path);
          } catch {
            // ignore cleanup failure
          }
        }
        res.status(500).json({ error: 'Gagal menyimpan dokumentasi tiket.' });
      }
    },
  );

  app.delete(
    '/api/tickets/:ticketId/attachments/:attachmentId',
    requireAuth,
    async (req, res) => {
      try {
        const ticketId = Number(req.params.ticketId);
        const attachmentId = Number(req.params.attachmentId);
        if (!Number.isInteger(ticketId) || !Number.isInteger(attachmentId)) {
          res.status(400).json({ error: 'Parameter ID tidak valid.' });
          return;
        }

        const deleted = await db
          .delete(ticketAttachments)
          .where(
            and(
              eq(ticketAttachments.id, attachmentId),
              eq(ticketAttachments.ticketId, ticketId),
            ),
          )
          .returning();

        if (deleted.length === 0) {
          res.status(404).json({ error: 'Lampiran tidak ditemukan.' });
          return;
        }

        const safePath = resolveSafeUploadPath(deleted[0].fileName);
        if (safePath && fs.existsSync(safePath)) {
          fs.unlinkSync(safePath);
        }

        res.json({ deletedId: attachmentId });
      } catch (error) {
        console.error('Failed to delete attachment:', error);
        res.status(500).json({ error: 'Gagal menghapus lampiran dokumentasi.' });
      }
    },
  );

  // Admin-only ticket deletion (cascades actions/attachments and removes physical files from uploads/)
  app.delete('/api/tickets/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
      const ticketId = Number(req.params.id);
      if (!Number.isInteger(ticketId) || ticketId <= 0) {
        res.status(400).json({ error: 'ID tiket tidak valid.' });
        return;
      }

      const existing = await db
        .select()
        .from(tickets)
        .where(eq(tickets.id, ticketId))
        .limit(1);

      if (existing.length === 0) {
        res.status(404).json({ error: 'Tiket tidak ditemukan.' });
        return;
      }

      const attachmentsToDelete = await db
        .select()
        .from(ticketAttachments)
        .where(eq(ticketAttachments.ticketId, ticketId));

      await db.delete(tickets).where(eq(tickets.id, ticketId));

      let deletedFiles = 0;
      for (const att of attachmentsToDelete) {
        const safePath = resolveSafeUploadPath(att.fileName);
        if (safePath && fs.existsSync(safePath)) {
          try {
            fs.unlinkSync(safePath);
            deletedFiles += 1;
          } catch (unlinkErr) {
            console.warn('Failed to unlink ticket attachment file:', att.fileName, unlinkErr);
          }
        }
      }

      res.json({
        deletedId: ticketId,
        deletedTicketNumber: existing[0].ticketNumber,
        deletedAttachments: deletedFiles,
      });
    } catch (error) {
      console.error('Failed to delete ticket:', error);
      res.status(500).json({ error: 'Gagal menghapus tiket gangguan.' });
    }
  });

  // Telegram alert settings & reference IP guard (chatId masked as ****)
  app.get('/api/settings/telegram', requireAuth, async (_req, res) => {
    try {
      const settings = await getOrCreateTelegramSettings();
      const logs = await db
        .select()
        .from(alertLogs)
        .orderBy(desc(alertLogs.createdAt))
        .limit(25);
      res.json({
        settings: toPublicTelegramSettings(settings),
        hasBotToken: Boolean(process.env['TELEGRAM_BOT_TOKEN']?.trim()),
        logs,
      });
    } catch (error) {
      console.error('Failed to fetch Telegram settings:', error);
      res.status(500).json({ error: 'Gagal memuat pengaturan Telegram.' });
    }
  });

  app.put('/api/settings/telegram', requireAuth, requireAdmin, async (req, res) => {
    try {
      const current = await getOrCreateTelegramSettings();

      let nextChatId = current.chatId;
      if (req.body?.clearChatId === true) {
        nextChatId = '';
      } else if (typeof req.body?.chatId === 'string') {
        const rawChat = req.body.chatId.trim().slice(0, 64);
        if (rawChat && rawChat !== '****') {
          nextChatId = encryptSecret(rawChat);
        }
      }

      const refIp1 =
        typeof req.body?.referenceIp1 === 'string'
          ? req.body.referenceIp1.trim()
          : current.referenceIp1 ?? '';
      const refIp2 =
        typeof req.body?.referenceIp2 === 'string'
          ? req.body.referenceIp2.trim()
          : current.referenceIp2 ?? '';

      if (refIp1) {
        const check1 = validateTargetIpv4(refIp1);
        if (!check1.valid) {
          res.status(400).json({ error: `IP Referensi 1 tidak valid: ${check1.reason}` });
          return;
        }
      }
      if (refIp2) {
        const check2 = validateTargetIpv4(refIp2);
        if (!check2.valid) {
          res.status(400).json({ error: `IP Referensi 2 tidak valid: ${check2.reason}` });
          return;
        }
      }

      const [updated] = await db
        .update(telegramSettings)
        .set({
          chatId: nextChatId,
          enabled:
            typeof req.body?.enabled === 'boolean' ? req.body.enabled : current.enabled,
          alertOnDown:
            typeof req.body?.alertOnDown === 'boolean'
              ? req.body.alertOnDown
              : current.alertOnDown,
          alertOnRecovery:
            typeof req.body?.alertOnRecovery === 'boolean'
              ? req.body.alertOnRecovery
              : current.alertOnRecovery,
          alertOnRestart:
            typeof req.body?.alertOnRestart === 'boolean'
              ? req.body.alertOnRestart
              : current.alertOnRestart,
          alertOnSnmp:
            typeof req.body?.alertOnSnmp === 'boolean'
              ? req.body.alertOnSnmp
              : (current.alertOnSnmp ?? true),
          referenceIp1: refIp1,
          referenceIp2: refIp2,
          updatedAt: new Date(),
        })
        .where(eq(telegramSettings.id, current.id))
        .returning();

      res.json({
        settings: toPublicTelegramSettings(updated),
        hasBotToken: Boolean(process.env['TELEGRAM_BOT_TOKEN']?.trim()),
      });
    } catch (error) {
      console.error('Failed to update Telegram settings:', error);
      res.status(500).json({ error: 'Gagal menyimpan pengaturan Telegram.' });
    }
  });

  app.post('/api/settings/telegram/test', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const result = await sendTelegramNotification(
        [
          '[TES ALERT NETGOV MONITOR]',
          `Nama: Uji Koneksi Bot Telegram`,
          `IP: -`,
          `Lokasi: Pusat Kontrol`,
          `Status: Terhubung (oleh ${req.appUser?.displayName ?? 'Admin'})`,
          `Perkiraan Penyebab: Monitor`,
          `Waktu: ${formatWibTime()}`,
        ].join('\n'),
        'info',
      );
      const logs = await db
        .select()
        .from(alertLogs)
        .orderBy(desc(alertLogs.createdAt))
        .limit(25);
      res.json({ result, logs });
    } catch (error) {
      console.error('Test Telegram failed:', error);
      res.status(500).json({ error: 'Gagal menguji pengiriman Telegram.' });
    }
  });

  // Uploaded files must only be reachable through the authenticated
  // /api/uploads/:filename route. Without this guard, the Vite dev middleware
  // would serve them directly from the project-root uploads/ directory.
  app.use('/uploads', (_req, res) => {
    res.status(404).end();
  });

  const isProduction =
    process.env.NODE_ENV === 'production' || process.argv.includes('--production');

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NetGov Monitor server listening on http://0.0.0.0:${PORT}`);
    startMonitorScheduler();
    startRouterTrafficScheduler();
  });
}

startServer().catch((err) => {
  console.error('Fatal error starting NetGov Monitor server:', err);
  process.exit(1);
});
