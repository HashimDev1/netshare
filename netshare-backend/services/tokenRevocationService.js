import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import RevokedToken from '../models/RevokedToken.js';
import logger from '../lib/logger.js';

/**
 * Computes a deterministic SHA-256 hash of a bearer token.
 * Raw JWTs are never stored in the database.
 */
export const hashToken = (token) => {
  if (typeof token !== 'string' || !token.trim()) return null;
  return crypto.createHash('sha256').update(token.trim()).digest('hex');
};

/**
 * Revokes a JWT server-side.
 * Idempotent: repeated revocations of the same token return cleanly without errors.
 */
export const revokeToken = async (token, { reason = 'logout', userId = null } = {}) => {
  const tokenHash = hashToken(token);
  if (!tokenHash) return;

  let expiresAt;
  let decodedUserId = userId;

  try {
    const decoded = jwt.decode(token);
    if (decoded && typeof decoded === 'object') {
      if (decoded.exp) {
        expiresAt = new Date(decoded.exp * 1000);
      }
      if (!decodedUserId && decoded.id) {
        decodedUserId = decoded.id;
      }
    }
  } catch {
    // Malformed token still receives a default revocation TTL
  }

  // Default to 7 days if exp claim was not present or unparseable
  if (!expiresAt || isNaN(expiresAt.getTime())) {
    expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  }

  try {
    await RevokedToken.findOneAndUpdate(
      { tokenHash },
      {
        $setOnInsert: {
          tokenHash,
          userId: decodedUserId || null,
          expiresAt,
          reason,
          revokedAt: new Date(),
        },
      },
      { upsert: true, new: true }
    );
  } catch (error) {
    if (error.code === 11000) {
      // Duplicate insertion under race condition is already revoked; ignore safely
      return;
    }
    logger.error({ err: error.message }, 'Failed to persist token revocation');
    const storageError = new Error('Revocation storage unavailable');
    storageError.code = 'REVOCATION_STORAGE_UNAVAILABLE';
    throw storageError;
  }
};

/**
 * Checks whether a token has been revoked server-side.
 * Fails closed: if the revocation datastore cannot be queried, throws REVOCATION_STORAGE_UNAVAILABLE.
 */
export const isTokenRevoked = async (token) => {
  const tokenHash = hashToken(token);
  if (!tokenHash) return false;

  try {
    const revoked = await RevokedToken.findOne({ tokenHash }).lean().exec();
    return Boolean(revoked);
  } catch (error) {
    logger.error({ err: error.message }, 'Failed to check token revocation status');
    const storageError = new Error('Revocation storage unavailable');
    storageError.code = 'REVOCATION_STORAGE_UNAVAILABLE';
    throw storageError;
  }
};
