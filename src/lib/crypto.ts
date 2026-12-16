import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ENC_PREFIX = 'enc:v1:';

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

function getOrCreateLocalSecret(): string {
  const keyPath = path.resolve(process.cwd(), '.netgov-monitor.key');

  try {
    const storedSecret = fs.readFileSync(keyPath, 'utf8').trim();
    if (storedSecret) return storedSecret;
    throw new Error('Local encryption key file is empty.');
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw new Error('Unable to read the persistent local encryption key.');
    }
  }

  const generatedSecret = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(keyPath, generatedSecret, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    return generatedSecret;
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      const storedSecret = fs.readFileSync(keyPath, 'utf8').trim();
      if (storedSecret) return storedSecret;
    }
    throw new Error('Unable to create the persistent local encryption key.');
  }
}

function getDerivedKey(): Buffer {
  const envSecret =
    process.env['ENCRYPTION_KEY']?.trim() || process.env['SESSION_SECRET']?.trim();

  return crypto.createHash('sha256').update(envSecret || getOrCreateLocalSecret()).digest();
}

export function assertSecretEncryptionConfigured(): void {
  getDerivedKey();
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

export function encryptSecret(plain: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return '';

  const key = getDerivedKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  const value = stored.trim();
  if (!value) return '';

  if (!value.startsWith(ENC_PREFIX)) {
    // Legacy plaintext value stored before encryption upgrade
    return value;
  }

  const body = value.slice(ENC_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 3) {
    throw new Error('Stored secret is malformed; verify the encryption configuration.');
  }

  try {
    const [ivHex, tagHex, dataHex] = parts;
    const key = getDerivedKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    throw new Error('Stored secret cannot be decrypted; verify the encryption configuration.');
  }
}

export function maskSecretValue(hasValue: boolean): string {
  return hasValue ? '****' : '';
}
