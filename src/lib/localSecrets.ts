import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface LocalSecrets {
  sessionSecret: string;
  encryptionKey: string;
}

declare global {
  var _netgovLocalSecrets: LocalSecrets | undefined;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const SECRETS_FILE = path.join(DATA_DIR, 'local-keys.json');

export function getLocalFallbackSecrets(): LocalSecrets {
  if (global._netgovLocalSecrets) {
    return global._netgovLocalSecrets;
  }

  try {
    if (fs.existsSync(SECRETS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8')) as Partial<LocalSecrets>;
      if (
        typeof parsed.sessionSecret === 'string' &&
        parsed.sessionSecret.length >= 32 &&
        typeof parsed.encryptionKey === 'string' &&
        parsed.encryptionKey.length >= 32
      ) {
        global._netgovLocalSecrets = {
          sessionSecret: parsed.sessionSecret,
          encryptionKey: parsed.encryptionKey,
        };
        return global._netgovLocalSecrets;
      }
    }
  } catch {
    // Regenerate below if unreadable
  }

  const generated: LocalSecrets = {
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    encryptionKey: crypto.randomBytes(32).toString('hex'),
  };

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SECRETS_FILE, JSON.stringify(generated, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Fallback to in-memory if filesystem is read-only
  }

  global._netgovLocalSecrets = generated;
  return generated;
}
