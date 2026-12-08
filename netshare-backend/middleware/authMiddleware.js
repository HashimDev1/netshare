import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import config from '../config/env.js';
import { isTokenRevoked } from '../services/tokenRevocationService.js';

export const protect = async (req, res, next) => {
  try {
    let token = req.headers.authorization;

    if (!token || !token.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: { code: 'NO_TOKEN', message: 'No token provided', requestId: req.requestId },
      });
    }

    token = token.split(' ')[1];

    const decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] });

    // Never allow scoped challenge/reset tokens to authenticate API requests
    if (!decoded?.id || (decoded.purpose && decoded.purpose !== 'access')) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_TOKEN', message: 'Invalid or unverified session token', requestId: req.requestId },
      });
    }

    let revoked = false;
    try {
      revoked = await isTokenRevoked(token);
    } catch (revocationError) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Authentication verification service temporarily unavailable',
          requestId: req.requestId,
        },
      });
    }

    if (revoked) {
      return res.status(401).json({
        success: false,
        error: { code: 'TOKEN_REVOKED', message: 'Token has been revoked', requestId: req.requestId },
      });
    }

    req.user = await User.findById(decoded.id).select('-password');

    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'User not found', requestId: req.requestId },
      });
    }

    if (req.user.status === 'blocked') {
      return res.status(403).json({
        success: false,
        error: { code: 'ACCOUNT_BLOCKED', message: 'User account is blocked', requestId: req.requestId },
      });
    }

    // Check authorizationVersion (global session invalidation on password change/reset)
    const currentAuthVersion = typeof req.user.authorizationVersion === 'number' ? req.user.authorizationVersion : 0;
    const tokenAuthVersion = typeof decoded.authorizationVersion === 'number' ? decoded.authorizationVersion : null;
    const isProd = config.isProduction || process.env.NODE_ENV === 'production';

    if (tokenAuthVersion === null) {
      if (isProd) {
        return res.status(401).json({
          success: false,
          error: { code: 'TOKEN_REVOKED', message: 'Session invalidated: missing authorization version claim', requestId: req.requestId },
        });
      }
    } else {
      if (tokenAuthVersion < currentAuthVersion) {
        return res.status(401).json({
          success: false,
          error: { code: 'TOKEN_REVOKED', message: 'Session invalidated due to password or security update', requestId: req.requestId },
        });
      }
      if (tokenAuthVersion > currentAuthVersion) {
        return res.status(401).json({
          success: false,
          error: { code: 'INVALID_TOKEN', message: 'Unexpected future authorization version claim', requestId: req.requestId },
        });
      }
    }

    if (req.user.isVerified !== true) {
      return res.status(403).json({
        success: false,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Email verification is required before accessing NetShare.',
        error: {
          code: 'EMAIL_VERIFICATION_REQUIRED',
          message: 'Email verification is required before accessing NetShare.',
          requestId: req.requestId,
        },
      });
    }
    if (req.user.status === 'restricted' && !['GET', 'HEAD'].includes(req.method)) {
      return res.status(403).json({ message: 'Account restricted: read-only access. Contact support.' });
    }
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      error: { code: 'INVALID_TOKEN', message: 'Invalid or expired token', requestId: req.requestId },
    });
  }
};
