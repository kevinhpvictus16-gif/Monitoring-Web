import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { createPool, db } from './src/db/index.ts';
import {
  alertLogs,
  deviceLogs,
  devices,
  probeResults,
  ticketActions,
  ticketAttachments,
  tickets,
  users,
} from './src/db/schema.ts';
import {
  hashPassword,
  isValidUsername,
  normalizeUsername,
  requireAdmin,
  requireAuth,
  signSessionToken,
  toPublicAppUser,
  verifyPassword,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  getMonitorRuntimeState,
  getOrCreateTelegramSettings,
  probeSingleDevice,
  runFullPollCycle,
  sendTelegramNotification,
  startMonitorScheduler,
  validateTargetIpv4,
  walkDeviceSnmp,
} from './src/services/monitorEngine.ts';
import { telegramSettings } from './src/db/schema.ts';

const PORT = 3000;
const VALID_CATEGORIES = ['router', 'switch', 'ap', 'ups'] as const;
const VALID_SWITCH_TYPES = ['access', 'distri', 'core'] as const;
const VALID_TICKET_STATUSES = ['open', 'in_progress', 'resolved'] as const;
const VALID_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;

function normalizeMonitorProfile(value: unknown): 'ip-only' | 'snmp' | 'internet' {
  return value === 'ip-only' || value === 'internet' ? value : 'snmp';
}

function normalizeInternetUrl(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return 'https://www.google.com/generate_204';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'https://www.google.com/generate_204';
    }
    return parsed.toString();
  } catch {
    return 'https://www.google.com/generate_204';
  }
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

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '2mb' }));

  // Serve uploaded documentation files safely with strict path confinement
  app.get('/api/uploads/:filename', (req, res) => {
    const safePath = resolveSafeUploadPath(req.params.filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'File dokumentasi tidak ditemukan.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(safePath);
  });

  // Public auth status check (determines whether first-run admin setup is needed)
  app.get('/api/auth/status', async (_req, res) => {
    try {
      const [{ value: userCount }] = await db.select({ value: count() }).from(users);
      res.json({ needsBootstrap: Number(userCount) === 0 });
    } catch (error) {
      console.error('Auth status check failed:', error);
      res.status(500).json({ error: 'Gagal memeriksa status sistem akun.' });
    }
  });

  // One-time atomic bootstrap to create the first Admin account
  app.post('/api/auth/bootstrap', async (req, res) => {
    try {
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
      if (password.length < 6) {
        res.status(400).json({ error: 'Password minimal 6 karakter.' });
        return;
      }

      const created = await db.transaction(async (tx) => {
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

      const token = signSessionToken({ id: created.id, username: created.username });
      res.status(201).json({ token, user: toPublicAppUser(created) });
    } catch (error) {
      console.error('Bootstrap admin failed:', error);
      res.status(500).json({ error: 'Gagal membuat akun Admin pertama.' });
    }
  });

  // Username & Password login
  app.post('/api/auth/login', async (req, res) => {
    try {
      const username = normalizeUsername(
        typeof req.body?.username === 'string' ? req.body.username : '',
      );
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!username || !password) {
        res.status(400).json({ error: 'Username dan password wajib diisi.' });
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

      const token = signSessionToken({ id: found[0].id, username: found[0].username });
      res.json({ token, user: toPublicAppUser(found[0]) });
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({ error: 'Gagal memproses login.' });
    }
  });

  // Change own password
  app.post('/api/auth/change-password', requireAuth, async (req: AuthRequest, res) => {
    try {
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword =
        typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

      if (!currentPassword || newPassword.length < 6) {
        res.status(400).json({
          error: 'Password lama wajib diisi dan password baru minimal 6 karakter.',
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

      await db
        .update(users)
        .set({ passwordHash: hashPassword(newPassword), updatedAt: new Date() })
        .where(eq(users.id, req.appUser!.id));

      res.json({ ok: true });
    } catch (error) {
      console.error('Change password error:', error);
      res.status(500).json({ error: 'Gagal memperbarui password.' });
    }
  });

  // Current authenticated user profile
  app.get('/api/me', requireAuth, (req: AuthRequest, res) => {
    res.json({ user: req.appUser });
  });

  // Admin user management: list all users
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

  // Admin creates a new User (Teknisi) or Admin account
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
      if (password.length < 6) {
        res.status(400).json({ error: 'Password awal minimal 6 karakter.' });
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
      console.error('Failed to create user:', error);
      res.status(500).json({ error: 'Gagal membuat akun pengguna baru.' });
    }
  });

  // Admin updates role, active status, displayName, or resets password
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
      if (typeof req.body?.displayName === 'string' && req.body.displayName.trim()) {
        updates.displayName = req.body.displayName.trim().slice(0, 80);
      }
      if (typeof req.body?.newPassword === 'string' && req.body.newPassword.length > 0) {
        if (req.body.newPassword.length < 6) {
          res.status(400).json({ error: 'Password baru minimal 6 karakter.' });
          return;
        }
        updates.passwordHash = hashPassword(req.body.newPassword);
      }

      // Guard against locking out the last active Admin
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

      res.json({ user: toPublicAppUser(updated) });
    } catch (error) {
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

  // List devices with filtering, search, pagination, KPI summary, and scheduler state
  app.get('/api/devices', requireAuth, async (req, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
      const switchType =
        typeof req.query.switchType === 'string' ? req.query.switchType.trim() : 'all';
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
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
      } else if (category === 'distri') {
        conditions.push(or(eq(devices.category, 'distri'), eq(devices.switchType, 'distri')));
      } else if (category !== 'all' && (VALID_CATEGORIES as readonly string[]).includes(category)) {
        conditions.push(eq(devices.category, category));
      }
      if (
        status !== 'all' &&
        ['up', 'warning', 'degraded', 'down', 'unknown'].includes(status)
      ) {
        conditions.push(eq(devices.lastStatus, status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [{ value: filteredTotal }] = await db
        .select({ value: count() })
        .from(devices)
        .where(whereClause);

      const rows = await db
        .select()
        .from(devices)
        .where(whereClause)
        .orderBy(
          sql`CASE ${devices.lastStatus} WHEN 'down' THEN 0 WHEN 'warning' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END`,
          asc(devices.name),
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      // Summary counts across all devices
      const allStats = await db
        .select({
          lastStatus: devices.lastStatus,
          category: devices.category,
          upsBatteryCharge: devices.upsBatteryCharge,
        })
        .from(devices);

      let upCount = 0;
      let warningCount = 0;
      let degradedCount = 0;
      let downCount = 0;
      let upsCount = 0;
      let upsLowCount = 0;
      let upsChargeSum = 0;
      let upsChargeMeasured = 0;

      for (const item of allStats) {
        if (item.lastStatus === 'up') upCount++;
        else if (item.lastStatus === 'warning') warningCount++;
        else if (item.lastStatus === 'degraded') degradedCount++;
        else if (item.lastStatus === 'down') downCount++;

        if (item.category === 'ups') {
          upsCount++;
          if (item.lastStatus === 'warning' || item.lastStatus === 'down') {
            upsLowCount++;
          }
          if (typeof item.upsBatteryCharge === 'number') {
            upsChargeSum += item.upsBatteryCharge;
            upsChargeMeasured++;
          }
        }
      }

      res.json({
        devices: rows,
        pagination: {
          page,
          pageSize,
          total: Number(filteredTotal),
          totalPages: Math.max(1, Math.ceil(Number(filteredTotal) / pageSize)),
        },
        summary: {
          total: allStats.length,
          up: upCount,
          warning: warningCount,
          degraded: degradedCount,
          down: downCount,
          upsCount,
          upsLowCount,
          avgUpsCharge:
            upsChargeMeasured > 0 ? Math.round(upsChargeSum / upsChargeMeasured) : null,
        },
        runtime: getMonitorRuntimeState(),
      });
    } catch (error) {
      console.error('Failed to load devices:', error);
      res.status(500).json({ error: 'Gagal memuat daftar perangkat.' });
    }
  });

  // Add single device via IP (Admin only)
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
        typeof req.body?.location === 'string' ? req.body.location.trim() : '';
      const snmpCommunity =
        typeof req.body?.snmpCommunity === 'string' && req.body.snmpCommunity.trim()
          ? req.body.snmpCommunity.trim().slice(0, 64)
          : 'public';
      const snmpVersion = req.body?.snmpVersion === '1' ? '1' : '2c';
      const snmpPort = Math.min(
        65535,
        Math.max(1, Number(req.body?.snmpPort ?? 161) || 161),
      );
      const probeMode = req.body?.probeMode === 'simulation' ? 'simulation' : 'live';
      const monitorProfile =
        req.body?.monitorProfile !== undefined
          ? normalizeMonitorProfile(req.body.monitorProfile)
          : req.body?.probeMode === 'ip-only'
            ? 'ip-only'
            : 'snmp';
      const internetUrl = normalizeInternetUrl(req.body?.internetUrl);
      const dnsTarget =
        typeof req.body?.dnsTarget === 'string' && req.body.dnsTarget.trim()
          ? req.body.dnsTarget.trim().slice(0, 253)
          : 'google.com';
      const upsBatteryThreshold = Math.min(
        95,
        Math.max(5, Number(req.body?.upsBatteryThreshold ?? 25) || 25),
      );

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

      const duplicate = await db
        .select({ id: devices.id })
        .from(devices)
        .where(and(eq(devices.ipAddress, ipAddress), eq(devices.snmpPort, snmpPort)))
        .limit(1);
      if (duplicate.length > 0) {
        res.status(409).json({
          error: `IP ${ipAddress} dengan port SNMP ${snmpPort} sudah terdaftar di sistem monitoring.`,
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
          upsBatteryThreshold,
          createdByUid: req.appUser?.uid ?? null,
        })
        .returning();

      // Probe immediately so user sees instant SNMP / connectivity feedback
      const probe = await probeSingleDevice(created);
      const [updated] = await db
        .update(devices)
        .set({
          lastStatus: probe.status,
          lastLatencyMs: probe.latencyMs,
          sysName: probe.sysName,
          sysDescr: probe.sysDescr,
          sysUptime: probe.sysUptime,
          upsBatteryCharge: probe.upsBatteryCharge,
          upsBatteryMinutes: probe.upsBatteryMinutes,
          upsBatteryVoltage: probe.upsBatteryVoltage,
          upsBatteryTemp: probe.upsBatteryTemp,
          upsOutputSource: probe.upsOutputSource,
          lastError: probe.error,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(devices.id, created.id))
        .returning();

      await db.insert(deviceLogs).values({
        deviceId: created.id,
        status: probe.status,
        latencyMs: probe.latencyMs,
        upsBatteryCharge: probe.upsBatteryCharge,
        message: probe.error ?? `Perangkat ditambahkan (${probe.status})`,
        isTransition: true,
      });

      res.status(201).json({ device: updated });
    } catch (error) {
      console.error('Failed to create device:', error);
      res.status(500).json({ error: 'Gagal menambahkan perangkat.' });
    }
  });

  // Bulk IP import for 300+ devices (Admin only)
  app.post('/api/devices/bulk', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const rawText = typeof req.body?.rawText === 'string' ? req.body.rawText : '';
      const defaultResolved = resolveCategoryAndSwitchType(
        req.body?.defaultCategory ?? 'switch',
        req.body?.defaultSwitchType ?? 'access',
      );
      const defaultCategory = defaultResolved.valid ? defaultResolved.category : 'switch';
      const defaultSwitchType =
        defaultCategory === 'switch' ? defaultResolved.switchType : null;
      const defaultCommunity =
        typeof req.body?.snmpCommunity === 'string' && req.body.snmpCommunity.trim()
          ? req.body.snmpCommunity.trim().slice(0, 64)
          : 'public';
      const probeMode = req.body?.probeMode === 'simulation' ? 'simulation' : 'live';
      const monitorProfile =
        req.body?.monitorProfile !== undefined
          ? normalizeMonitorProfile(req.body.monitorProfile)
          : req.body?.probeMode === 'ip-only'
            ? 'ip-only'
            : 'snmp';
      const internetUrl = normalizeInternetUrl(req.body?.internetUrl);
      const dnsTarget =
        typeof req.body?.dnsTarget === 'string' && req.body.dnsTarget.trim()
          ? req.body.dnsTarget.trim().slice(0, 253)
          : 'google.com';

      const lines = rawText
        .split(/\r?\n/)
        .map((line: string) => line.trim())
        .filter((line: string) => line.length > 0 && !line.startsWith('#'));

      if (lines.length === 0) {
        res.status(400).json({ error: 'Daftar IP tidak boleh kosong.' });
        return;
      }
      if (lines.length > 500) {
        res.status(400).json({ error: 'Maksimal 500 perangkat per sekali impor.' });
        return;
      }

      const defaultPort = Math.min(
        65535,
        Math.max(1, Number(req.body?.snmpPort ?? 161) || 161),
      );
      const toInsert: Array<typeof devices.$inferInsert> = [];
      const rejected: Array<{ line: string; reason: string }> = [];
      const seenTargets = new Set<string>();

      for (const line of lines) {
        const parts = line.split(/[,;\t]/).map((p: string) => p.trim());
        const rawTarget = parts[0] ?? '';
        let ip = rawTarget;
        let snmpPort = defaultPort;

        if (rawTarget.includes(':')) {
          const [hostPart, portPart, ...rest] = rawTarget.split(':');
          if (rest.length > 0) {
            rejected.push({ line, reason: 'Format IP:Port tidak valid' });
            continue;
          }
          const parsedPort = Number(portPart);
          if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
            rejected.push({ line, reason: 'Port SNMP harus antara 1 - 65535' });
            continue;
          }
          ip = hostPart.trim();
          snmpPort = parsedPort;
        } else if (parts[4]) {
          const parsedPort = Number(parts[4]);
          if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
            snmpPort = parsedPort;
          }
        }

        const ipCheck = validateTargetIpv4(ip);
        if (!ipCheck.valid) {
          rejected.push({ line, reason: ipCheck.reason ?? 'IP tidak valid' });
          continue;
        }
        const targetKey = `${ip}:${snmpPort}`;
        if (seenTargets.has(targetKey)) {
          rejected.push({ line, reason: `Duplikat ${targetKey} dalam daftar` });
          continue;
        }
        seenTargets.add(targetKey);

        const rawCat = (parts[2] ?? '').trim();
        const lineResolved = rawCat
          ? resolveCategoryAndSwitchType(rawCat, defaultSwitchType ?? 'access')
          : { valid: false, category: defaultCategory, switchType: defaultSwitchType };
        const category = lineResolved.valid ? lineResolved.category : defaultCategory;
        const switchType = lineResolved.valid
          ? lineResolved.switchType
          : category === 'switch'
            ? defaultSwitchType ?? 'access'
            : null;
        const defaultName =
          snmpPort !== 161
            ? `${category.toUpperCase()} ${ip}:${snmpPort}`
            : `${category.toUpperCase()} ${ip}`;
        const name = (parts[1] && parts[1].slice(0, 100)) || defaultName;
        const location = (parts[3] ?? '').slice(0, 120);

        toInsert.push({
          name,
          ipAddress: ip,
          category,
          switchType,
          location,
          snmpCommunity: defaultCommunity,
          snmpVersion: '2c',
          snmpPort,
          monitorProfile,
          internetUrl,
          dnsTarget,
          probeMode,
          upsBatteryThreshold: 25,
          createdByUid: req.appUser?.uid ?? null,
        });
      }

      let insertedCount = 0;
      if (toInsert.length > 0) {
        const result = await db
          .insert(devices)
          .values(toInsert)
          .onConflictDoNothing({ target: [devices.ipAddress, devices.snmpPort] })
          .returning({ id: devices.id });
        insertedCount = result.length;
      }

      // Run background poll cycle right away without blocking HTTP response
      if (insertedCount > 0) {
        runFullPollCycle().catch((err) => console.error('Bulk import poll failed:', err));
      }

      res.status(201).json({
        insertedCount,
        skippedDuplicates: toInsert.length - insertedCount,
        rejected,
      });
    } catch (error) {
      console.error('Bulk import failed:', error);
      res.status(500).json({ error: 'Gagal memproses impor IP massal.' });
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
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'normal',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Switch Distribusi Gedung A',
          ipAddress: '10.10.1.2',
          category: 'switch',
          switchType: 'distri',
          location: 'Rak Distribusi Lt. 2',
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'normal',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Switch Akses Pelayanan Publik',
          ipAddress: '10.10.2.15',
          category: 'switch',
          switchType: 'access',
          location: 'Loket Pelayanan Terpadu',
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'normal',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Access Point Aula Rapat Utama',
          ipAddress: '10.10.3.21',
          category: 'ap',
          location: 'Aula Lt. 3',
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'normal',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'Access Point Ruang Kepala Dinas',
          ipAddress: '10.10.3.22',
          category: 'ap',
          location: 'Ruang Pimpinan Lt. 4',
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'down',
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'UPS Server Utama Rack A',
          ipAddress: '10.10.9.10',
          category: 'ups',
          location: 'Ruang Server NOC',
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'normal',
          upsBatteryThreshold: 25,
          createdByUid: req.appUser?.uid ?? null,
        },
        {
          name: 'UPS Switch Distribusi Gedung B',
          ipAddress: '10.10.9.11',
          category: 'ups',
          location: 'Panel Listrik Gedung B',
          snmpCommunity: 'public',
          probeMode: 'simulation',
          simState: 'low_battery',
          upsBatteryThreshold: 25,
          createdByUid: req.appUser?.uid ?? null,
        },
      ];

      const inserted = await db
        .insert(devices)
        .values(sampleDevices)
        .onConflictDoNothing({ target: [devices.ipAddress, devices.snmpPort] })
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

      // Allow technicians & admins to toggle simulation fault state on simulation devices
      if (
        typeof req.body?.simState === 'string' &&
        ['normal', 'down', 'low_battery'].includes(req.body.simState)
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
        if (typeof req.body?.snmpCommunity === 'string' && req.body.snmpCommunity.trim()) {
          updates.snmpCommunity = req.body.snmpCommunity.trim().slice(0, 64);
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
        if (
          req.body?.probeMode === 'live' ||
          req.body?.probeMode === 'ip-only' ||
          req.body?.probeMode === 'simulation'
        ) {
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
          updates.internetUrl = normalizeInternetUrl(req.body.internetUrl);
        }
        if (typeof req.body?.dnsTarget === 'string') {
          const dnsTarget = req.body.dnsTarget.trim().slice(0, 253);
          if (dnsTarget) updates.dnsTarget = dnsTarget;
        }
        if (typeof req.body?.upsBatteryThreshold === 'number') {
          updates.upsBatteryThreshold = Math.min(
            95,
            Math.max(5, Math.round(req.body.upsBatteryThreshold)),
          );
        }
      }

      const targetIp = updates.ipAddress ?? existing[0].ipAddress;
      const targetPort = updates.snmpPort ?? existing[0].snmpPort;
      if (targetIp !== existing[0].ipAddress || targetPort !== existing[0].snmpPort) {
        const conflict = await db
          .select({ id: devices.id })
          .from(devices)
          .where(
            and(
              eq(devices.ipAddress, targetIp),
              eq(devices.snmpPort, targetPort),
              ne(devices.id, id),
            ),
          )
          .limit(1);
        if (conflict.length > 0) {
          res.status(409).json({
            error: `IP ${targetIp} dengan port SNMP ${targetPort} sudah terdaftar pada perangkat lain.`,
          });
          return;
        }
      }

      const [updated] = await db
        .update(devices)
        .set(updates)
        .where(eq(devices.id, id))
        .returning();

      // Re-probe if simulation state or config changed
      const probe = await probeSingleDevice(updated);
      const prevStatus = updated.lastStatus;
      const isTransition = prevStatus !== 'unknown' && prevStatus !== probe.status;

      const [probed] = await db
        .update(devices)
        .set({
          lastStatus: probe.status,
          lastLatencyMs: probe.latencyMs,
          sysName: probe.sysName,
          sysDescr: probe.sysDescr,
          sysUptime: probe.sysUptime,
          upsBatteryCharge: probe.upsBatteryCharge,
          upsBatteryMinutes: probe.upsBatteryMinutes,
          upsBatteryVoltage: probe.upsBatteryVoltage,
          upsBatteryTemp: probe.upsBatteryTemp,
          upsOutputSource: probe.upsOutputSource,
          lastError: probe.error,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(devices.id, id))
        .returning();

      if (isTransition) {
        await db.insert(deviceLogs).values({
          deviceId: id,
          status: probe.status,
          latencyMs: probe.latencyMs,
          upsBatteryCharge: probe.upsBatteryCharge,
          message: probe.error ?? `Status berubah menjadi ${probe.status}`,
          isTransition: true,
        });
        if (probe.status === 'down') {
          const catTag =
            probed.category === 'switch' && probed.switchType
              ? `SWITCH · ${probed.switchType.toUpperCase()}`
              : probed.category.toUpperCase();
          await sendTelegramNotification(
            `[ALERT GANGGUAN JARINGAN]\nPerangkat: ${probed.name} (${probed.ipAddress})\nKategori: ${catTag}\nStatus: DOWN / Offline`,
            'critical',
          );
        } else if (probe.status === 'warning') {
          await sendTelegramNotification(
            `[PERINGATAN BATERAI UPS]\nPerangkat: ${probed.name} (${probed.ipAddress})\nBaterai: ${probed.upsBatteryCharge ?? '-'}%`,
            'warning',
          );
        } else if (probe.status === 'up' && (prevStatus === 'down' || prevStatus === 'warning')) {
          await sendTelegramNotification(
            `[PEMULIHAN JARINGAN]\nPerangkat: ${probed.name} (${probed.ipAddress}) kembali ONLINE (${probed.lastLatencyMs ?? '-'} ms)`,
            'info',
          );
        }
      }

      res.json({ device: probed });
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
        .limit(30);
      res.json({ logs });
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
      res.json({ probes: results });
    } catch (error) {
      console.error('Failed to fetch probe results:', error);
      res.status(500).json({ error: 'Gagal memuat hasil probe perangkat.' });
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
      const probe = await probeSingleDevice(rows[0]);
      const [updated] = await db
        .update(devices)
        .set({
          lastStatus: probe.status,
          lastLatencyMs: probe.latencyMs,
          sysName: probe.sysName,
          sysDescr: probe.sysDescr,
          sysUptime: probe.sysUptime,
          upsBatteryCharge: probe.upsBatteryCharge,
          upsBatteryMinutes: probe.upsBatteryMinutes,
          upsBatteryVoltage: probe.upsBatteryVoltage,
          upsBatteryTemp: probe.upsBatteryTemp,
          upsOutputSource: probe.upsOutputSource,
          lastError: probe.error,
          lastCheckedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(devices.id, id))
        .returning();

      if (updated.lastStatus === 'down') {
        const settings = await getOrCreateTelegramSettings();
        if (settings.alertOnDown) {
          await sendTelegramNotification(
            `[ALERT GANGGUAN JARINGAN]\nPerangkat: ${updated.name} (${updated.ipAddress})\nStatus: Perangkat Mati / Tidak Terjangkau\nLokasi: ${updated.location || '-'}\n\nSegera tindak lanjuti dan buat tiket di NetGov Monitor.`,
            'critical',
          );
        }
      }
      res.json({ device: updated, probes: probe.probeResults });
    } catch (error) {
      console.error('Single probe failed:', error);
      res.status(500).json({ error: 'Gagal menembak IP perangkat.' });
    }
  });

  app.get('/api/devices/:id/snmp-walk', requireAuth, async (req, res) => {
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
      if (rows[0].probeMode === 'simulation') {
        res.json({
          sysObjectId: '1.3.6.1.4.1.318.1.3.27',
          usedVersion: rows[0].snmpVersion,
          entries: [
            { oid: '1.3.6.1.2.1.1.1.0', value: rows[0].sysDescr ?? 'Simulasi Lab' },
            { oid: '1.3.6.1.2.1.1.5.0', value: rows[0].sysName ?? rows[0].name },
          ],
          error: null,
        });
        return;
      }
      if (rows[0].probeMode === 'ip-only') {
        res.status(400).json({
          error: 'SNMP dinonaktifkan untuk perangkat ini. Pilih mode Live SNMP untuk melakukan scan OID.',
        });
        return;
      }
      const walkResult = await walkDeviceSnmp(rows[0]);
      res.json(walkResult);
    } catch (error) {
      console.error('SNMP walk failed:', error);
      res.status(500).json({ error: 'Gagal melakukan scan OID SNMP.' });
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
      const deviceId = req.body?.deviceId ? Number(req.body.deviceId) : null;
      let deviceName =
        typeof req.body?.deviceName === 'string' ? req.body.deviceName.trim() : '';
      let deviceIp =
        typeof req.body?.deviceIp === 'string' ? req.body.deviceIp.trim() : '';
      let deviceCategory =
        typeof req.body?.deviceCategory === 'string' ? req.body.deviceCategory.trim() : 'router';

      if (deviceId && Number.isInteger(deviceId)) {
        const found = await db
          .select()
          .from(devices)
          .where(eq(devices.id, deviceId))
          .limit(1);
        if (found.length > 0) {
          deviceName = found[0].name;
          deviceIp = found[0].ipAddress;
          deviceCategory = found[0].category;
        }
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

      if (!deviceName || !deviceIp) {
        res.status(400).json({ error: 'Nama perangkat dan alamat IP wajib diisi.' });
        return;
      }

      const ticketNumber = await generateTicketNumber();

      const createdTicket = await db.transaction(async (tx) => {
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
            actionSummary: initialAction || 'Tiket dibuat, menunggu pemeriksaan awal.',
            status: initialAction ? 'in_progress' : 'open',
            priority,
            createdByUid: req.appUser!.uid,
            createdByName: req.appUser!.displayName,
            assignedToName: req.appUser!.displayName,
          })
          .returning();

        if (initialAction) {
          await tx.insert(ticketActions).values({
            ticketId: ticket.id,
            stepNumber: 1,
            actionNote: initialAction,
            causeUpdate: cause || null,
            statusAfter: 'in_progress',
            technicianUid: req.appUser!.uid,
            technicianName: req.appUser!.displayName,
          });
        }

        return ticket;
      });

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
        if (req.body.status === 'resolved') {
          updates.resolvedAt = new Date();
        } else {
          updates.resolvedAt = null;
        }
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

  // Add row to Tabel Action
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

  // Upload documentation photo/file for a ticket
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

        const actionId = req.body?.actionId ? Number(req.body.actionId) : null;
        const caption =
          typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 200) : '';

        const [attachment] = await db
          .insert(ticketAttachments)
          .values({
            ticketId,
            actionId: actionId && Number.isInteger(actionId) ? actionId : null,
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

  // Telegram alert settings & logs
  app.get('/api/settings/telegram', requireAuth, async (_req, res) => {
    try {
      const settings = await getOrCreateTelegramSettings();
      const logs = await db
        .select()
        .from(alertLogs)
        .orderBy(desc(alertLogs.createdAt))
        .limit(25);
      res.json({
        settings,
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
      const chatId =
        typeof req.body?.chatId === 'string'
          ? req.body.chatId.trim().slice(0, 64)
          : current.chatId;

      const [updated] = await db
        .update(telegramSettings)
        .set({
          chatId,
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
          alertOnUpsLow:
            typeof req.body?.alertOnUpsLow === 'boolean'
              ? req.body.alertOnUpsLow
              : current.alertOnUpsLow,
          upsThresholdDefault:
            typeof req.body?.upsThresholdDefault === 'number'
              ? Math.min(95, Math.max(5, Math.round(req.body.upsThresholdDefault)))
              : current.upsThresholdDefault,
          updatedAt: new Date(),
        })
        .where(eq(telegramSettings.id, current.id))
        .returning();

      res.json({
        settings: updated,
        hasBotToken: Boolean(process.env['TELEGRAM_BOT_TOKEN']?.trim()),
      });
    } catch (error) {
      console.error('Failed to update Telegram settings:', error);
      res.status(500).json({ error: 'Gagal menyimpan pengaturan Telegram.' });
    }
  });

  app.post('/api/settings/telegram/test', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const timeLabel = new Date().toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour12: false,
      });
      const result = await sendTelegramNotification(
        `[TES ALERT NETGOV MONITOR]\nWaktu: ${timeLabel}\nDikirim oleh: ${req.appUser?.displayName ?? 'Admin'}\nStatus koneksi alert Telegram siap digunakan untuk monitoring 60 detik.`,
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

  // Mount Vite middleware in dev or serve static dist in production
  if (process.env.NODE_ENV !== 'production') {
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

  const sqlPool = createPool();
  if (sqlPool) {
    await sqlPool
      .query('ALTER TABLE devices ADD COLUMN IF NOT EXISTS switch_type text')
      .catch((err) => console.warn('Optional switch_type migration skipped:', err));
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NetGov Monitor server listening on http://0.0.0.0:${PORT}`);
    startMonitorScheduler();
  });
}

startServer().catch((err) => {
  console.error('Fatal error starting NetGov Monitor server:', err);
  process.exit(1);
});
