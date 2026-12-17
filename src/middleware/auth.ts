import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { getLocalFallbackSecrets } from '../lib/localSecrets.ts';

export interface AppUser {
  id: number;
  uid: string;
  username: string;
  displayName: string;
  email: string | null;
  role: 'admin' | 'technician';
  isActive: boolean;
  createdAt?: Date;
}

export interface AuthRequest extends Request {
  appUser?: AppUser;
}

const SESSION_SECRET =
  process.env['SESSION_SECRET']?.trim() || getLocalFallbackSecrets().sessionSecret;

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return /^[a-z0-9_.-]{3,32}$/.test(username);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function signSessionToken(user: { id: number; username: string }): string {
  const payload = Buffer.from(
    JSON.stringify({
      userId: user.id,
      username: user.username,
      exp: Date.now() + SESSION_TTL_MS,
    }),
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

export function verifySessionToken(
  token: string,
): { userId: number; username: string } | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as { userId?: number; username?: string; exp?: number };
    if (
      typeof parsed.userId !== 'number' ||
      typeof parsed.username !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return { userId: parsed.userId, username: parsed.username };
  } catch {
    return null;
  }
}

export function toPublicAppUser(row: typeof users.$inferSelect): AppUser {
  return {
    id: row.id,
    uid: row.uid ?? `user-${row.id}`,
    username: row.username,
    displayName: row.displayName,
    email: row.email ?? null,
    role: row.role === 'admin' ? 'admin' : 'technician',
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res
      .status(401)
      .json({ error: 'Sesi login tidak ditemukan. Silakan masuk terlebih dahulu.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const decoded = verifySessionToken(token);
  if (!decoded) {
    res
      .status(401)
      .json({ error: 'Sesi login tidak valid atau telah berakhir. Silakan masuk kembali.' });
    return;
  }

  try {
    const found = await db
      .select()
      .from(users)
      .where(eq(users.id, decoded.userId))
      .limit(1);

    if (found.length === 0) {
      res.status(401).json({ error: 'Akun pengguna tidak ditemukan.' });
      return;
    }

    if (!found[0].isActive) {
      res.status(403).json({
        error: 'Akun Anda sedang dinonaktifkan oleh Admin. Hubungi Admin jaringan.',
      });
      return;
    }

    req.appUser = toPublicAppUser(found[0]);
    next();
  } catch (error) {
    console.error('Session verification error:', error);
    res.status(500).json({ error: 'Gagal memverifikasi sesi pengguna.' });
  }
};

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.appUser || req.appUser.role !== 'admin') {
    res.status(403).json({
      error: 'Akses ditolak. Fitur ini hanya tersedia untuk Admin.',
    });
    return;
  }
  next();
};
