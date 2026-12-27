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
export const SESSION_COOKIE_NAME = 'sixtysnet_session';
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export function isValidPasswordLength(password: string): boolean {
  return password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH;
}

function computePasswordVersion(passwordHash: string): string {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`pwv:${passwordHash}`)
    .digest('hex')
    .slice(0, 16);
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const https = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    attrs.push('Secure', 'Partitioned');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    attrs.push('Secure', 'Partitioned');
  }
  res.append('Set-Cookie', attrs.join('; '));
}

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
  if (!password || password.length > MAX_PASSWORD_LENGTH) return false;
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

export function signSessionToken(user: {
  id: number;
  username: string;
  passwordHash: string;
}): string {
  const payload = Buffer.from(
    JSON.stringify({
      userId: user.id,
      username: user.username,
      pwv: computePasswordVersion(user.passwordHash),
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
): { userId: number; username: string; pwv: string } | null {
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
    ) as { userId?: number; username?: string; pwv?: string; exp?: number };
    if (
      typeof parsed.userId !== 'number' ||
      typeof parsed.username !== 'string' ||
      typeof parsed.pwv !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return { userId: parsed.userId, username: parsed.username, pwv: parsed.pwv };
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
  let token: string | null = null;
  let usedCookieAuth = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      usedCookieAuth = true;
    }
  }

  if (!token) {
    res
      .status(401)
      .json({ error: 'Sesi login tidak ditemukan. Silakan masuk terlebih dahulu.' });
    return;
  }

  // CSRF defense-in-depth for cookie-authenticated mutating requests
  const method = req.method.toUpperCase();
  if (usedCookieAuth && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const requestedWith = req.headers['x-requested-with'];
    const originHeader = req.headers.origin;
    const hostHeader = req.get('host');
    let originValid = true;
    if (typeof originHeader === 'string' && originHeader.trim()) {
      try {
        originValid = Boolean(hostHeader && new URL(originHeader).host === hostHeader);
      } catch {
        originValid = false;
      }
    }
    if (requestedWith !== 'SixtysNet' || !originValid) {
      res.status(403).json({
        error: 'Permintaan tidak diizinkan tanpa validasi asal sesi yang sah.',
      });
      return;
    }
  }

  const decoded = verifySessionToken(token);
  if (!decoded) {
    if (usedCookieAuth) {
      clearSessionCookie(req, res);
    }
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
      if (usedCookieAuth) clearSessionCookie(req, res);
      res.status(401).json({ error: 'Akun pengguna tidak ditemukan.' });
      return;
    }

    if (!found[0].isActive) {
      if (usedCookieAuth) clearSessionCookie(req, res);
      res.status(403).json({
        error: 'Akun Anda sedang dinonaktifkan oleh Admin. Hubungi Admin jaringan.',
      });
      return;
    }

    const expectedPwv = computePasswordVersion(found[0].passwordHash);
    const actualPwvBuf = Buffer.from(decoded.pwv);
    const expectedPwvBuf = Buffer.from(expectedPwv);
    if (
      actualPwvBuf.length !== expectedPwvBuf.length ||
      !crypto.timingSafeEqual(actualPwvBuf, expectedPwvBuf)
    ) {
      if (usedCookieAuth) clearSessionCookie(req, res);
      res.status(401).json({
        error: 'Sesi login telah kedaluwarsa karena password berubah. Silakan masuk kembali.',
      });
      return;
    }

    if (decoded.username !== found[0].username) {
      if (usedCookieAuth) clearSessionCookie(req, res);
      res.status(401).json({
        error: 'Sesi login telah kedaluwarsa karena kredensial akun berubah. Silakan masuk kembali.',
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
