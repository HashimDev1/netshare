import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import config from '../config/env.js';

const generateToken = (userOrId, version) => {
  let id = userOrId;
  let authorizationVersion = version;

  if (userOrId && typeof userOrId === 'object' && userOrId._id) {
    id = userOrId._id;
    if (authorizationVersion === undefined && typeof userOrId.authorizationVersion === 'number') {
      authorizationVersion = userOrId.authorizationVersion;
    }
  }

  const payload = {
    id,
    jti: crypto.randomUUID(),
  };

  if (typeof authorizationVersion === 'number') {
    payload.authorizationVersion = authorizationVersion;
  }

  return jwt.sign(
    payload,
    config.jwt.secret,
    {
      algorithm: 'HS256',
      expiresIn: config.jwt.expiresIn,
    }
  );
};

/**
 * Generates a short-lived token strictly scoped to email verification / OTP resend.
 * It omits the `id` claim and carries `purpose` so authentication middleware rejects it.
 */
export const generateVerificationChallengeToken = (user, purpose = 'email_verification') =>
  jwt.sign(
    {
      sub: String(user._id),
      email: user.email,
      purpose,
      authorizationVersion: typeof user.authorizationVersion === 'number' ? user.authorizationVersion : 0,
      jti: crypto.randomUUID(),
    },
    config.jwt.secret,
    {
      algorithm: 'HS256',
      expiresIn: '20m',
    }
  );

/**
 * Generates a single-use short-lived token authorizing password reset after OTP check.
 */
export const generateResetAuthorizationToken = (user) => {
  const jti = crypto.randomUUID();
  const expiresMs = 15 * 60 * 1000;
  const expiresAt = new Date(Date.now() + expiresMs);
  const token = jwt.sign(
    {
      sub: String(user._id),
      email: user.email,
      purpose: 'password_reset_authorization',
      authorizationVersion: typeof user.authorizationVersion === 'number' ? user.authorizationVersion : 0,
      jti,
    },
    config.jwt.secret,
    {
      algorithm: 'HS256',
      expiresIn: '15m',
    }
  );
  return { token, jti, expiresAt };
};

export const verifyScopedToken = (token, expectedPurpose) => {
  const decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] });
  if (!decoded || decoded.purpose !== expectedPurpose || !decoded.sub) {
    throw Object.assign(new Error('Invalid verification context token'), { status: 401 });
  }
  return decoded;
};

export default generateToken;
