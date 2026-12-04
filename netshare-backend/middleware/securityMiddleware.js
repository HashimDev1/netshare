
import {
  BROWSER_PAGE_INSPECT,
  isBrowserPageInspectAvailable,
} from "../services/browserPageInspectService.js";
import { SSL_CERTIFICATE_CHECK } from "../services/sslCheckService.js";

/**
 * Security Hardening Middleware for NetShare Distributed Infrastructure
 * Implements in-memory token-bucket / sliding window rate limiting, input sanitization,
 * task authorization, and node permission checks.
 */

const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 120; // 120 requests per minute
const AUTH_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_LOGINS_PER_ACCOUNT = 5;

const rateLimitStores = [];
const loginFailureBuckets = new Map();

const getClientIp = (req) => req.ip || req.socket?.remoteAddress || "global";

const createWindowLimiter = ({ windowMs, max, message, skipInTest = false }) => {
  const buckets = new Map();
  rateLimitStores.push(buckets);
  return (req, res, next) => {
    if (skipInTest && (process.env.NODE_ENV === "test" || process.env.VITEST === "true")) {
      return next();
    }
    const key = getClientIp(req);
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now - entry.startTime > windowMs) {
      entry = { count: 1, startTime: now };
      buckets.set(key, entry);
      return next();
    }
    entry.count++;
    if (entry.count > max) {
      return res.status(429).json({
        message,
        retryAfterSeconds: Math.ceil((entry.startTime + windowMs - now) / 1000),
      });
    }
    return next();
  };
};

export const rateLimiter = createWindowLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: MAX_REQUESTS_PER_WINDOW,
  message: "Too many requests. Please slow down and retry in a minute.",
});

export const registerRateLimiter = createWindowLimiter({
  windowMs: AUTH_WINDOW_MS,
  max: 15,
  message: "Too many registration attempts. Please try again later.",
});

export const loginRateLimiter = createWindowLimiter({
  windowMs: AUTH_WINDOW_MS,
  max: 30,
  message: "Too many login attempts. Please try again later.",
});

export const forgotPasswordRateLimiter = createWindowLimiter({
  windowMs: AUTH_WINDOW_MS,
  max: 10,
  message: "Too many password reset requests. Please try again later.",
});

const loginAttemptKey = (req, email) => {
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  return `${getClientIp(req)}:${normalized}`;
};

export const checkLoginLockout = (req, res, next) => {
  const email = req.body?.email;
  if (typeof email !== "string" || !email.trim()) return next();
  const key = loginAttemptKey(req, email);
  const bucket = loginFailureBuckets.get(key);
  if (!bucket) return next();
  const now = Date.now();
  if (now - bucket.firstFailedAt > AUTH_WINDOW_MS) {
    loginFailureBuckets.delete(key);
    return next();
  }
  if (bucket.count >= MAX_FAILED_LOGINS_PER_ACCOUNT) {
    return res.status(429).json({
      message: "Too many failed login attempts. Please try again later.",
      retryAfterSeconds: Math.ceil((bucket.firstFailedAt + AUTH_WINDOW_MS - now) / 1000),
    });
  }
  return next();
};

export const recordFailedLoginAttempt = (req, email) => {
  if (typeof email !== "string" || !email.trim()) return;
  const key = loginAttemptKey(req, email);
  const now = Date.now();
  const bucket = loginFailureBuckets.get(key);
  if (!bucket || now - bucket.firstFailedAt > AUTH_WINDOW_MS) {
    loginFailureBuckets.set(key, { count: 1, firstFailedAt: now });
  } else {
    bucket.count += 1;
  }
};

export const clearFailedLoginAttempts = (req, email) => {
  if (typeof email !== "string" || !email.trim()) return;
  loginFailureBuckets.delete(loginAttemptKey(req, email));
};

export const resetAuthRateLimitsForTests = () => {
  if (process.env.NODE_ENV !== "test" && process.env.VITEST !== "true") {
    throw new Error("Rate limit reset is restricted to test runtimes");
  }
  for (const store of rateLimitStores) store.clear();
  loginFailureBuckets.clear();
};

/**
 * Sanitize string inputs to prevent injection and XSS
 */
export const sanitizeInputs = (req, res, next) => {
  if (req.body && typeof req.body === "object") {
    for (const key of Object.keys(req.body)) {
      if (typeof req.body[key] === "string") {
        // Strip potential script tags and trim whitespace
        req.body[key] = req.body[key]
          .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
          .trim();
      }
    }
  }
  next();
};

/**
 * Task submission authorization: validates URL scheme, safe hostnames, and service limits
 */
export const validateTaskSubmission = (req, res, next) => {
  const { targetUrl, serviceType, targetRegion, executionLimit, method = 'GET' } = req.body;

  if (!targetUrl || !serviceType || !targetRegion || !executionLimit) {
    return res.status(400).json({
      message: "targetUrl, serviceType, targetRegion, and executionLimit are required",
    });
  }

  try {
    const parsed = new URL(targetUrl);
    if (parsed.username || parsed.password) {
      return res.status(400).json({ message: 'Target URL must not contain credentials' });
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return res.status(400).json({
        message: "Invalid target URL protocol. Only HTTP and HTTPS are permitted.",
      });
    }

    // Disallow local loopback addresses for external security testing
    const hostname = parsed.hostname.toLowerCase();
    const disallowed = ["127.0.0.1", "localhost", "0.0.0.0", "169.254.169.254"];
    if (disallowed.includes(hostname) && process.env.NODE_ENV === "production") {
      return res.status(400).json({
        message: "Prohibited target host. Loopback and internal addresses are blocked.",
      });
    }
  } catch (err) {
    return res.status(400).json({
      message: "Malformed target URL. Must be a valid full URL.",
    });
  }

  if (serviceType === 'ad_verification') {
    return res.status(400).json({ message: 'Ad verification requires an expected ad identifier and is not supported yet' });
  }
  const supportedServices = [
    "accessibility_testing",
    "localization_testing",
    "performance_testing",
    ...(process.env.PUBLIC_DATA_FETCH_ENABLED === 'true' ? ['PUBLIC_DATA_FETCH'] : []),
    ...(isBrowserPageInspectAvailable(process.env.BROWSER_PAGE_INSPECT_ENABLED === 'true')
      ? [BROWSER_PAGE_INSPECT]
      : []),
    ...(process.env.SSL_CERTIFICATE_MONITOR_ENABLED === 'true'
      ? [SSL_CERTIFICATE_CHECK]
      : []),
  ];
  if (!supportedServices.includes(serviceType)) {
    return res.status(400).json({ message: "Unsupported service type" });
  }
  if (method !== 'GET') {
    return res.status(400).json({ message: 'Only GET requests are supported for client tasks' });
  }

  if (typeof targetRegion !== "string" || !targetRegion.trim() || targetRegion.length > 80) {
    return res.status(400).json({ message: "Target region must be between 1 and 80 characters" });
  }

  const limitNum = Number(executionLimit);
  if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 100) {
    return res.status(400).json({
      message: "Execution limit must be a positive integer between 1 and 100",
    });
  }

  next();
};

export default {
  rateLimiter,
  sanitizeInputs,
  validateTaskSubmission,
};
