import crypto from 'node:crypto';
import config from '../config/env.js';

const ENC_PREFIX = 'enc:v1:';

const resolveEncryptionKey = () => {
  const explicitKey = String(process.env.MARKETPLACE_VAULT_ENCRYPTION_KEY || '').trim();
  if (explicitKey) {
    if (/^[0-9a-f]{64}$/i.test(explicitKey)) {
      return Buffer.from(explicitKey, 'hex');
    }
    try {
      const b64 = Buffer.from(explicitKey, 'base64');
      if (b64.length === 32) return b64;
    } catch {
      // fall through to deterministic SHA-256 derivation
    }
    return crypto.createHash('sha256').update(explicitKey, 'utf8').digest();
  }

  const secretBase =
    config.jwtSecret ||
    process.env.JWT_SECRET ||
    'netshare-dev-vault-key-do-not-use-in-production';
  return crypto
    .createHmac('sha256', String(secretBase))
    .update('netshare-digital-vault-v1')
    .digest();
};

export const isEncryptedSecret = (value) =>
  typeof value === 'string' && value.startsWith(ENC_PREFIX);

export const encryptVaultSecret = (plaintext) => {
  const clean = String(plaintext ?? '').trim();
  if (!clean) return '';
  if (isEncryptedSecret(clean)) return clean;

  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
};

export const decryptVaultSecret = (stored) => {
  const clean = String(stored ?? '').trim();
  if (!clean) return '';
  if (!isEncryptedSecret(clean)) {
    return clean;
  }

  const payload = clean.slice(ENC_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted vault payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = resolveEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
};

export const maskSecretValue = (plaintext, { preserveTail = true } = {}) => {
  const clean = String(plaintext ?? '').trim();
  if (!clean) return '';
  if (!preserveTail || clean.length < 8) {
    return '••••••••••••';
  }
  const tail = clean.slice(-4);
  return `••••••••${tail}`;
};

export default {
  encryptVaultSecret,
  decryptVaultSecret,
  isEncryptedSecret,
  maskSecretValue,
};
