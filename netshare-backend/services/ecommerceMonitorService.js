import crypto from 'node:crypto';
import mongoose from 'mongoose';
import * as cheerio from 'cheerio';
import PDFDocument from 'pdfkit';
import EcommerceMonitor from '../models/EcommerceMonitor.js';
import EcommerceObservation from '../models/EcommerceObservation.js';
import EcommerceProject from '../models/EcommerceProject.js';
import TestingTask from '../models/TestingTask.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import { addCredits, deductCredits, refundCredits, canAfford } from './walletService.js';
import { estimateTaskPrice } from './pricingService.js';
import { validateTarget } from './targetValidationService.js';
import { resolveSupportedCountry } from './geoIpService.js';
import { ensureRegionAvailable } from './regionAvailabilityService.js';
import {
  resolveExecutionRegionAndSource,
  resolveScheduledTaskExecution,
} from './unifiedExecutionService.js';
import { runTransaction } from '../lib/mongoTransaction.js';
import config from '../config/env.js';
import { isAllowedDevLocalhost } from '../config/localhostDevHelper.js';
import { PUBLIC_DATA_FETCH_MAX_BYTES } from './publicDataFetchService.js';
import { emitUserEvent, notifyAndPush, notifyOnce } from './notificationService.js';
import { enqueueTask } from './taskQueueService.js';
import { withSharedProductNames } from './productNameService.js';
import {
  CONDITION_VALUES,
  MATCH_STATUS_VALUES,
  buildCanonicalProductKey,
  buildPriceComparisonGroups,
  describeListingMatch,
  discoverCandidateListingsForClient,
  evaluateListingMatch,
  extractShippingDetails,
  isMonitorObservationStale,
  normalizeCondition,
  normalizeIdentifiers,
  selectPrimaryOffer,
} from './ecommerceIdentityService.js';
import {
  detectPageCurrency,
  extractMicrodataProduct,
  findProductImage,
  findVisiblePrice,
  findVisibleStock,
  loadPage,
  parseStockText,
  readShownVariant,
  resolveProductTitle,
} from './ecommercePageParsing.js';
import { describeMonitorFailure } from './monitorFailureReasons.js';
import { getServiceCapabilityRegistry } from './executionPlannerService.js';
import { isCloudFetchDevAllowedUrl } from './cloudFetchDevAllowlist.js';
import logger from '../lib/logger.js';

export const ECOMMERCE_MONITOR = 'ECOMMERCE_MONITOR';
export const ECOMMERCE_MONITOR_LIMITS = Object.freeze({
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxRuns: 500,
  maxBudgetCredits: 50000,
  maxActivePerClient: 100,
  maxHistory: 500,
  maxResponseBytes: PUBLIC_DATA_FETCH_MAX_BYTES,
  maxPathDepth: 16,
});

const dangerousPathSegments = new Set(['__proto__', 'prototype', 'constructor']);
const jsonNumberText = Symbol('netshare.jsonNumberText');
const currencyCodes = new Set([
  ...(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : []),
  // ISO 4217 currencies omitted from CLDR's regular-use list.
  'CLF', 'XAF', 'XAG', 'XAU', 'XBA', 'XBB', 'XBC', 'XBD', 'XCD', 'XDR', 'XOF', 'XPD', 'XPF', 'XPT', 'XSU', 'XTS', 'XUA', 'XXX',
]);
const fractionDigitOverrides = Object.freeze({ PKR: 2 });
/** ISO 4217 code for "no currency": stored while a monitor waits for its first detected currency. */
const CURRENCY_PENDING = 'XXX';

const fail = (message, status = 400, code = 'INVALID_ECOMMERCE_MONITOR', failureCategory = null) =>
  Object.assign(new Error(message), { status, code, ...(failureCategory ? { failureCategory } : {}) });

const safeError = value => String(value || 'Observation could not be validated').slice(0, 1000)
  .replace(/([?&](?:token|api[_-]?key|password|secret|credential|signature|auth)[^=]*=)[^&#\s]+/gi, '$1[redacted]')
  .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');

const fractionDigitsFor = currency => {
  const code = String(currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || !currencyCodes.has(code) || code === 'XXX') {
    throw fail('Currency must be a supported ISO 4217 currency code');
  }
  return fractionDigitOverrides[code] ?? new Intl.NumberFormat('en', {
    style: 'currency', currency: code,
  }).resolvedOptions().maximumFractionDigits;
};

/** Canonicalize a bounded dotted JSON path (e.g. items[0].price) or HTML extractor (auto, meta:..., css:...). */
export const validateEcommerceFieldPath = (value, { optional = false } = {}) => {
  if ((value == null || value === '') && optional) return null;
  if (typeof value !== 'string' || value.length > 256 || !value.trim()) {
    throw fail('A price/stock field path or HTML selector is required and must not exceed 256 characters');
  }
  const trimmed = value.trim();
  if (/^(?:auto)$/i.test(trimmed)) return 'auto';
  if (/^meta:[A-Za-z0-9_.:-]{1,120}$/i.test(trimmed) && !/(?:__proto__|prototype|constructor)/i.test(trimmed)) {
    return `meta:${trimmed.slice(5).toLowerCase()}`;
  }
  if (/^css:[A-Za-z0-9_.*#\[\]="' :,-]{1,120}$/.test(trimmed) &&
    !/(?:__proto__|prototype|constructor|<|>|javascript:|\$)/i.test(trimmed)) {
    return `css:${trimmed.slice(4).trim()}`;
  }
  const path = trimmed.replace(/\[(0|[1-9]\d*)\]/g, '.$1');
  const segments = path.split('.');
  if (segments.length > ECOMMERCE_MONITOR_LIMITS.maxPathDepth || segments.some(segment =>
    !/^(?:[A-Za-z_][A-Za-z0-9_-]*|0|[1-9]\d*)$/.test(segment) ||
    (/^\d+$/.test(segment) && (!Number.isSafeInteger(Number(segment)) || Number(segment) > 100000)) ||
    dangerousPathSegments.has(segment.toLowerCase()) || segment.startsWith('$')
  )) throw fail('JSON field path contains an unsupported or unsafe property segment');
  return segments.join('.');
};

const readOwnPath = (root, path) => {
  if (!path) return { found: false, value: undefined };
  let value = root;
  for (const segment of path.split('.')) {
    if (Array.isArray(value)) {
      if (!/^(0|[1-9]\d*)$/.test(segment)) return { found: false, value: undefined };
      const index = Number(segment);
      if (!Number.isSafeInteger(index) || index >= value.length || !Object.hasOwn(value, segment)) return { found: false, value: undefined };
      value = value[index];
    } else if (value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      if (!Object.hasOwn(value, segment)) return { found: false, value: undefined };
      value = value[segment];
    } else return { found: false, value: undefined };
  }
  return { found: true, value };
};

const expandScientific = text => {
  const match = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!match) return text;
  const [, whole, fraction = '', rawExponent] = match;
  const exponent = Number(rawExponent);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 32) return null;
  const digits = whole + fraction;
  const decimalAt = whole.length + exponent;
  if (decimalAt <= 0) return `0.${'0'.repeat(-decimalAt)}${digits}`;
  if (decimalAt >= digits.length) return `${digits}${'0'.repeat(decimalAt - digits.length)}`;
  return `${digits.slice(0, decimalAt)}.${digits.slice(decimalAt)}`;
};

/** Converts a JSON decimal to exact integer minor units; no binary-float arithmetic is used for the conversion. */
export const priceToMinorUnits = (value, currency) => {
  const digits = fractionDigitsFor(currency);
  let decimal;
  if (value && typeof value === 'object' && typeof value[jsonNumberText] === 'string') {
    decimal = expandScientific(value[jsonNumberText]);
    if (decimal == null) throw fail('Price is outside the supported decimal range');
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw fail('Price must be a finite non-negative decimal');
    decimal = expandScientific(String(value));
    if (decimal == null) throw fail('Price is outside the supported decimal range');
  } else if (typeof value === 'string') decimal = value.trim();
  else throw fail('Price field must contain a JSON number or decimal string');

  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(decimal)) throw fail('Price field is not a plain non-negative decimal');
  const [whole, fraction = ''] = decimal.split('.');
  if (fraction.length > digits) throw fail(`Price has more than ${digits} fractional digits for ${currency}`);
  const scale = 10n ** BigInt(digits);
  const minor = BigInt(whole) * scale + BigInt((fraction + '0'.repeat(digits)).slice(0, digits) || '0');
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('Price exceeds the supported minor-unit range');
  return Number(minor);
};

// Parse bounded JSON while retaining the original lexeme of every numeric
// token. This avoids IEEE-754 rounding before conversion into minor units.
const parseJsonExactNumbers = text => {
  let index = 0;
  const whitespace = () => { while (/[ \t\n\r]/.test(text[index] || '')) index += 1; };
  const parseString = () => {
    const start = index++;
    while (index < text.length) {
      if (text[index] === '\\') { index += 2; continue; }
      if (text[index++] === '"') return JSON.parse(text.slice(start, index));
    }
    throw new Error('unterminated JSON string');
  };
  const parseValue = depth => {
    if (depth > 64) throw new Error('JSON nesting limit exceeded');
    whitespace();
    const ch = text[index];
    if (ch === '"') return parseString();
    if (ch === '{') {
      index += 1; whitespace();
      const object = Object.create(null);
      if (text[index] === '}') { index += 1; return object; }
      while (index < text.length) {
        whitespace();
        if (text[index] !== '"') throw new Error('invalid JSON object key');
        const key = parseString(); whitespace();
        if (text[index++] !== ':') throw new Error('invalid JSON object separator');
        object[key] = parseValue(depth + 1); whitespace();
        const separator = text[index++];
        if (separator === '}') return object;
        if (separator !== ',') throw new Error('invalid JSON object delimiter');
      }
      throw new Error('unterminated JSON object');
    }
    if (ch === '[') {
      index += 1; whitespace();
      const array = [];
      if (text[index] === ']') { index += 1; return array; }
      while (index < text.length) {
        array.push(parseValue(depth + 1)); whitespace();
        const separator = text[index++];
        if (separator === ']') return array;
        if (separator !== ',') throw new Error('invalid JSON array delimiter');
      }
      throw new Error('unterminated JSON array');
    }
    if (text.startsWith('true', index)) { index += 4; return true; }
    if (text.startsWith('false', index)) { index += 5; return false; }
    if (text.startsWith('null', index)) { index += 4; return null; }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(index));
    if (number) { index += number[0].length; return { [jsonNumberText]: number[0] }; }
    throw new Error('invalid JSON value');
  };
  const parsed = parseValue(0);
  whitespace();
  if (index !== text.length) throw new Error('trailing JSON content');
  return parsed;
};

export const minorUnitsToDecimal = (minorUnits, fractionDigits) => {
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0) return null;
  const digits = Number.isInteger(fractionDigits) ? fractionDigits : 2;
  if (digits === 0) return String(minorUnits);
  const value = String(minorUnits).padStart(digits + 1, '0');
  return `${value.slice(0, -digits)}.${value.slice(-digits)}`;
};

const percentageBasisPoints = (previous, current) => {
  if (!Number.isSafeInteger(previous) || previous <= 0 || !Number.isSafeInteger(current)) return null;
  const difference = BigInt(current) - BigInt(previous);
  const numerator = difference * 10000n;
  const denominator = BigInt(previous);
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  const rounded = ((absolute + denominator / 2n) / denominator) * sign;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER) || rounded < BigInt(Number.MIN_SAFE_INTEGER)) return null;
  return Number(rounded);
};

const percentFromBasisPoints = value => {
  if (!Number.isSafeInteger(value)) return null;
  const sign = value < 0 ? '-' : '';
  const absolute = Math.abs(value);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`;
};

/** Reads a stock field into { available, quantity }. Throws when the value says nothing about stock. */
const readStockValue = value => {
  const fromNumber = number => ({ available: number > 0, quantity: Number.isInteger(number) ? number : null });
  if (typeof value === 'boolean') return { available: value, quantity: null };
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw fail('Stock field must be a non-negative quantity or availability value');
    return fromNumber(value);
  }
  if (value && typeof value === 'object' && typeof value[jsonNumberText] === 'string') {
    const decimal = expandScientific(value[jsonNumberText]);
    if (decimal == null || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(decimal)) throw fail('Stock field must be a non-negative quantity');
    return fromNumber(Number(decimal));
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return fromNumber(Number(text));
    if (['true', 'yes'].includes(text)) return { available: true, quantity: null };
    if (['false', 'no'].includes(text)) return { available: false, quantity: null };
    const parsed = parseStockText(value);
    if (parsed.available !== null) return parsed;
  }
  throw fail('Stock field must be a boolean, non-negative quantity, or recognized availability string');
};

const sanitizeHttpUrl = (raw, baseUrl = '') => {
  if (typeof raw !== 'string') return null;
  const trimmed = decodeBasicEntities(raw).trim();
  if (!trimmed || /^(?:javascript|vbscript|data|file|about):/i.test(trimmed)) return null;
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
    return resolved.toString().slice(0, 1024);
  } catch {
    return null;
  }
};

const safeDomain = url => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const shortOptionalText = (value, max = 240) => {
  if (typeof value !== 'string') return null;
  const decoded = decodeBasicEntities(value.replace(/<[^>]+>/g, ' '));
  const stripped = decoded.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return stripped ? stripped.slice(0, max) : null;
};

const hashText = value => value ? crypto.createHash('sha256').update(value, 'utf8').digest('hex') : null;

const REFERENCE_LISTING_REASON = 'Primary reference listing';

const publicMonitor = monitor => {
  const value = monitor.toObject ? monitor.toObject() : { ...monitor };
  delete value.__v;
  delete value.clientId;
  value.websiteDomain = (value.websiteDomain || safeDomain(value.productUrl))?.replace(/^www\./, '') || null;
  value.currentPrice = minorUnitsToDecimal(value.currentPriceMinorUnits, value.currencyFractionDigits);
  value.previousPrice = minorUnitsToDecimal(value.previousPriceMinorUnits, value.currencyFractionDigits);
  value.originalPrice = minorUnitsToDecimal(value.originalPriceMinorUnits, value.currencyFractionDigits);
  value.shippingPrice = minorUnitsToDecimal(value.shippingMinorUnits, value.currencyFractionDigits);
  value.totalDeliveredPrice = minorUnitsToDecimal(value.totalDeliveredMinorUnits, value.currencyFractionDigits);
  value.lowestObservedPrice = minorUnitsToDecimal(value.lowestObservedPriceMinorUnits, value.currencyFractionDigits);
  value.highestObservedPrice = minorUnitsToDecimal(value.highestObservedPriceMinorUnits, value.currencyFractionDigits);
  value.priceChangePercent = percentFromBasisPoints(value.priceChangeBasisPoints);
  value.isStale = isMonitorObservationStale(value);
  value.currencyPending = value.currencySource === 'pending';
  value.match = describeListingMatch({
    matchStatus: value.matchStatus,
    confidence: value.matchConfidence,
    reason: value.matchReason,
    isReference: value.matchReason === REFERENCE_LISTING_REASON,
    reviewedByClient: Boolean(value.matchReviewedByClient),
  });
  value.matchConfidence = value.match.confidence;
  value.lastFailure = value.lastFailureCategory || value.lastErrorReason
    ? describeMonitorFailure({
      failureCategory: value.lastFailureCategory,
      errorReason: value.lastErrorReason,
      detectedCurrency: value.lastDetectedCurrency,
      monitorCurrency: value.currency,
    })
    : null;
  value.stockVerificationStatus = typeof value.stockAvailable === 'boolean' ? 'verified' : 'unverified';
  value.availabilityLabel = value.stockAvailable === true ? 'In Stock' : value.stockAvailable === false ? 'Out of Stock' : 'Unverified';
  if (value.alertRules && value.alertRules.priceBelowMinorUnits != null) {
    value.alertRules = {
      ...value.alertRules,
      priceBelow: minorUnitsToDecimal(value.alertRules.priceBelowMinorUnits, value.currencyFractionDigits),
    };
  }
  return value;
};

const publicObservation = observation => {
  const value = { ...observation };
  delete value.__v;
  delete value.taskId;
  value.price = minorUnitsToDecimal(value.priceMinorUnits, value.currencyFractionDigits);
  value.previousPrice = minorUnitsToDecimal(value.previousPriceMinorUnits, value.currencyFractionDigits);
  value.originalPrice = minorUnitsToDecimal(value.originalPriceMinorUnits, value.currencyFractionDigits);
  value.shippingPrice = minorUnitsToDecimal(value.shippingMinorUnits, value.currencyFractionDigits);
  value.totalDeliveredPrice = minorUnitsToDecimal(value.totalDeliveredMinorUnits, value.currencyFractionDigits);
  value.direction = value.priceDirection;
  value.priceChangePercent = percentFromBasisPoints(value.priceChangeBasisPoints);
  value.stockVerificationStatus = typeof value.stockAvailable === 'boolean' ? 'verified' : 'unverified';
  value.availabilityLabel = value.stockAvailable === true ? 'In Stock' : value.stockAvailable === false ? 'Out of Stock' : 'Unverified';
  value.stockWarning = value.sourceEvidence?.stockWarning || null;
  value.sourceLabel = value.executionSource === 'cloud' || value.observedExitCountryCode === 'CLOUD'
    ? 'Cloud'
    : (value.nodeRegion || value.region || null);
  value.failure = value.status === 'failed'
    ? describeMonitorFailure({
      failureCategory: value.failureCategory,
      errorReason: value.errorReason,
      httpStatus: value.httpStatus,
      detectedCurrency: value.detectedCurrency,
      monitorCurrency: value.currency,
    })
    : null;
  return value;
};

const safeHistoryObservation = (observation, fractionDigits) => publicObservation({ ...observation, currencyFractionDigits: fractionDigits });

const failRun = (message, status = 400, code = 'INVALID_ECOMMERCE_MONITOR', failureCategory = null) =>
  fail(message, status, code, failureCategory);

export const ensureEcommerceMonitorEnabled = () => {
  if (config.ecommerceMonitorEnabled !== true) throw failRun('E-commerce monitoring is unavailable', 404, 'SERVICE_UNAVAILABLE');
};

export const isEcommerceMonitorExecutable = () =>
  config.ecommerceMonitorEnabled === true && config.publicDataFetchEnabled === true;

const allowedSubmissionFields = new Set([
  'productName', 'productUrl', 'targetRegion', 'executionMode', 'priceFieldPath', 'currency', 'stockFieldPath',
  'intervalMinutes', 'maxRuns', 'creditBudget',
  'projectId', 'productGroupName', 'condition', 'identifiers', 'alertRules', 'seller', 'variant',
]);

export const normalizeAlertRules = (rawRules, currency) => {
  if (!rawRules || typeof rawRules !== 'object' || Array.isArray(rawRules)) {
    return {
      priceBelowMinorUnits: null,
      priceDropPercent: null,
      priceIncreaseEnabled: false,
      restockAlert: true,
      outOfStockAlert: true,
      cooldownMinutes: 60,
    };
  }
  let priceBelowMinorUnits = null;
  if (rawRules.priceBelowMinorUnits != null && rawRules.priceBelowMinorUnits !== '') {
    const n = Number(rawRules.priceBelowMinorUnits);
    if (!Number.isSafeInteger(n) || n < 0) throw failRun('Alert price threshold must be a non-negative integer minor-unit amount');
    priceBelowMinorUnits = n;
  } else if (rawRules.priceBelow != null && rawRules.priceBelow !== '') {
    priceBelowMinorUnits = priceToMinorUnits(normalizeHtmlPriceToken(String(rawRules.priceBelow)), currency);
  }
  let priceDropPercent = null;
  if (rawRules.priceDropPercent != null && rawRules.priceDropPercent !== '') {
    const p = Number(rawRules.priceDropPercent);
    if (!Number.isFinite(p) || p <= 0 || p > 99) throw failRun('Price drop alert percentage must be between 0.1 and 99');
    priceDropPercent = Number(p.toFixed(2));
  }
  const cooldownMinutes = rawRules.cooldownMinutes != null && rawRules.cooldownMinutes !== ''
    ? Math.max(0, Math.min(10080, Math.round(Number(rawRules.cooldownMinutes))))
    : 60;
  if (!Number.isFinite(cooldownMinutes)) throw failRun('Alert cooldown must be a valid number of minutes');
  return {
    priceBelowMinorUnits,
    priceDropPercent,
    priceIncreaseEnabled: Boolean(rawRules.priceIncreaseEnabled),
    restockAlert: rawRules.restockAlert !== false,
    outOfStockAlert: rawRules.outOfStockAlert !== false,
    cooldownMinutes,
  };
};

/** "Cloud" in any case, or a supported country. Monitors and projects share this rule. */
const resolveTargetRegion = value => {
  const region = String(value).trim();
  if (region.toLowerCase() === 'cloud') return 'Cloud';
  const country = resolveSupportedCountry(region);
  if (!country) throw failRun('Target region is not supported');
  return country.countryName;
};

/** A supported ISO 4217 code, or null when the client left it empty ("same as the page"). */
const resolveChosenCurrency = value => {
  if (value == null) return null;
  const code = typeof value === 'string' ? value.trim().toUpperCase() : 'INVALID';
  if (!code) return null;
  fractionDigitsFor(code);
  return code;
};

export const validateEcommerceMonitorSubmission = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowedSubmissionFields.has(key))) {
    throw failRun('Invalid monitor request or unsupported fields');
  }
  const productName = typeof input.productName === 'string' ? input.productName.trim() : '';
  if (!productName || productName.length > 120) throw failRun('Product name must contain 1 to 120 characters');
  if (typeof input.productUrl !== 'string' || !input.productUrl.trim() || input.productUrl.length > 2048) throw failRun('Product URL is required and must not exceed 2048 characters');
  let parsed;
  try { parsed = new URL(input.productUrl); } catch { throw failRun('Product URL is malformed'); }
  if (parsed.username || parsed.password || parsed.hash) {
    throw failRun('Product URL must be a URL without credentials or fragments');
  }
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname) || isCloudFetchDevAllowedUrl(parsed);
  if (!devLocalhost && (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443'))) {
    throw failRun('Product URL must be a public HTTPS URL on port 443 without credentials or fragments');
  }
  if (devLocalhost && !['http:', 'https:'].includes(parsed.protocol)) {
    throw failRun('Product URL must use http:// or https:// protocol');
  }
  if (typeof input.targetRegion !== 'string' || !input.targetRegion.trim()) throw failRun('Target region is required');
  const region = resolveTargetRegion(input.targetRegion);
  const cleanExecMode = ['auto', 'cloud', 'node'].includes(String(input.executionMode || 'auto').trim().toLowerCase())
    ? String(input.executionMode || 'auto').trim().toLowerCase()
    : 'auto';
  if (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < ECOMMERCE_MONITOR_LIMITS.minIntervalMinutes || input.intervalMinutes > ECOMMERCE_MONITOR_LIMITS.maxIntervalMinutes) {
    throw failRun(`Monitoring interval must be between ${ECOMMERCE_MONITOR_LIMITS.minIntervalMinutes} and ${ECOMMERCE_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  if (!Number.isInteger(input.maxRuns) || input.maxRuns < 1 || input.maxRuns > ECOMMERCE_MONITOR_LIMITS.maxRuns) throw failRun(`Maximum runs must be between 1 and ${ECOMMERCE_MONITOR_LIMITS.maxRuns}`);
  if (!Number.isInteger(input.creditBudget) || input.creditBudget < 1 || input.creditBudget > ECOMMERCE_MONITOR_LIMITS.maxBudgetCredits) throw failRun(`Credit budget must be between 1 and ${ECOMMERCE_MONITOR_LIMITS.maxBudgetCredits}`);
  // Leaving the currency out means "use the page's own currency", which the first check detects.
  const chosenCurrency = resolveChosenCurrency(input.currency);
  const currencySource = chosenCurrency ? 'user' : 'pending';
  const currency = chosenCurrency || CURRENCY_PENDING;
  const currencyFractionDigits = chosenCurrency ? fractionDigitsFor(chosenCurrency) : 2;
  const priceFieldPath = validateEcommerceFieldPath(input.priceFieldPath);
  const stockFieldPath = validateEcommerceFieldPath(input.stockFieldPath, { optional: true });
  if (stockFieldPath && stockFieldPath !== 'auto' && stockFieldPath === priceFieldPath) throw failRun('Price and stock paths must be different');

  let projectId = null;
  if (input.projectId != null && input.projectId !== '') {
    if (!mongoose.isValidObjectId(String(input.projectId))) throw failRun('Invalid e-commerce project ID');
    projectId = new mongoose.Types.ObjectId(String(input.projectId));
  }
  const productGroupName = typeof input.productGroupName === 'string' && input.productGroupName.trim()
    ? input.productGroupName.trim().slice(0, 120)
    : productName;
  const condition = input.condition ? normalizeCondition(input.condition) : 'unknown';
  if (input.condition && !CONDITION_VALUES.includes(condition)) throw failRun('Unsupported product condition');
  const identifiers = normalizeIdentifiers({ explicit: input.identifiers });
  // While the currency is open, a target price is held with two decimals and rescaled on detection.
  const alertRules = normalizeAlertRules(input.alertRules, chosenCurrency || 'USD');
  const seller = typeof input.seller === 'string' && input.seller.trim() ? input.seller.trim().slice(0, 160) : null;
  const variant = typeof input.variant === 'string' && input.variant.trim() ? input.variant.trim().slice(0, 160) : null;

  return {
    projectId,
    productName,
    productGroupName,
    productUrl: parsed.toString(),
    targetRegion: region,
    executionMode: cleanExecMode,
    priceFieldPath,
    stockFieldPath,
    currency,
    currencyFractionDigits,
    currencySource,
    intervalMinutes: input.intervalMinutes,
    maxRuns: input.maxRuns,
    creditBudget: input.creditBudget,
    condition,
    identifiers,
    alertRules,
    seller,
    variant,
    productKey: buildCanonicalProductKey({ productGroupName, productName, condition, variant, identifiers }),
  };
};

export const validateEcommerceMonitorTarget = async productUrl => {
  const parsed = new URL(productUrl);
  const devLocalhost = isAllowedDevLocalhost(parsed.hostname) || isCloudFetchDevAllowedUrl(parsed);
  if (isCloudFetchDevAllowedUrl(parsed)) return { valid: true, isLocalhostDevTarget: true };
  const result = await validateTarget(productUrl, devLocalhost ? {} : { allowedPorts: [443] });
  if (!result.valid) throw failRun(`Product URL rejected: ${result.reason}`, 400, 'TARGET_REJECTED');
  return result;
};

const refundAvailableCredits = async (monitor, session, { amount = monitor.availableCredits, keySuffix = 'close' } = {}) => {
  if (!Number.isInteger(amount) || amount <= 0) return 0;
  monitor.availableCredits -= amount;
  monitor.refundedCredits += amount;
  await monitor.save({ session });
  await refundCredits({
    userId: monitor.clientId, taskId: monitor._id, amount,
    description: 'Unused e-commerce monitor credits returned',
    idempotencyKey: `ecommerce-refund:${monitor._id}:${keySuffix}:${monitor.refundedCredits}`, session
  });
  return amount;
};

const maybeFinishMonitor = async (monitor, session) => {
  if (monitor.status === 'active' && monitor.inFlightRuns === 0 && monitor.scheduledRuns >= monitor.maxRuns) {
    monitor.status = 'completed'; monitor.nextRunAt = null; monitor.terminalAt = new Date();
  } else if (monitor.status === 'active' && monitor.inFlightRuns === 0 && monitor.availableCredits < monitor.perRunCredits && monitor.scheduledRuns < monitor.maxRuns) {
    monitor.status = 'budget_exhausted'; monitor.nextRunAt = null; monitor.terminalAt = new Date();
  }
  if (!['active', 'paused'].includes(monitor.status) && monitor.inFlightRuns === 0 && monitor.availableCredits > 0) {
    await refundAvailableCredits(monitor, session, { keySuffix: monitor.status });
  } else await monitor.save({ session });
};

export const createEcommerceMonitor = async ({ clientId, input, listing = null, idempotencyKey, now = new Date() }) => {
  ensureEcommerceMonitorEnabled();
  if (config.publicDataFetchEnabled !== true) throw failRun('Public JSON fetch is unavailable', 404, 'PUBLIC_DATA_FETCH_UNAVAILABLE');
  const submission = validateEcommerceMonitorSubmission(input);
  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) throw failRun('An Idempotency-Key header with 8 to 100 safe characters is required');
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(submission)).digest('hex');
  await validateEcommerceMonitorTarget(submission.productUrl);
  const resolvedExec = await resolveExecutionRegionAndSource({
    targetRegion: submission.targetRegion,
    executionMode: submission.executionMode,
    serviceType: ECOMMERCE_MONITOR,
  });
  submission.targetRegion = resolvedExec.targetRegion;
  submission.executionMode = resolvedExec.executionMode;
  const pricing = await estimateTaskPrice({
    targetRegion: submission.targetRegion,
    executionLimit: 1,
    executionMode: resolvedExec.executionSource,
  });
  const perRunCredits = pricing.quote.totalCredits;
  if (submission.creditBudget < perRunCredits) throw failRun(`Credit budget must cover at least one run (${perRunCredits} credits)`);
  if (submission.creditBudget > perRunCredits * submission.maxRuns) throw failRun(`Credit budget cannot exceed the maximum run cost of ${perRunCredits * submission.maxRuns} credits`);
  if (submission.creditBudget > ECOMMERCE_MONITOR_LIMITS.maxBudgetCredits) throw failRun('Credit budget exceeds the service limit');

  const create = () => runTransaction(async session => {
    const prior = await EcommerceMonitor.findOne({ clientId, clientRequestKey: idempotencyKey }).session(session);
    if (prior) {
      if (prior.requestHash !== requestHash) throw failRun('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
      return prior;
    }
    const owner = await User.findOne({ _id: clientId, status: 'active', isVerified: true, role: { $in: ['platform_client', 'both'] } }).session(session);
    if (!owner) throw failRun('Account cannot create e-commerce monitors', 403, 'ACCOUNT_NOT_AUTHORIZED');
    if (submission.projectId) {
      const proj = await EcommerceProject.findOne({ _id: submission.projectId, clientId, deletedAt: null }).session(session);
      if (!proj) throw failRun('Referenced e-commerce monitoring project was not found', 404, 'PROJECT_NOT_FOUND');
    }
    const activeCount = await EcommerceMonitor.countDocuments({ clientId, deletedAt: null, status: { $in: ['active', 'paused'] } }).session(session);
    if (activeCount >= ECOMMERCE_MONITOR_LIMITS.maxActivePerClient) throw failRun('Active e-commerce monitor quota reached', 429, 'MONITOR_QUOTA_EXCEEDED');
    const wallet = await Wallet.findOne({ userId: clientId }).session(session);
    if (!canAfford(wallet, submission.creditBudget)) throw failRun('Insufficient credits for the approved monitor budget', 400, 'INSUFFICIENT_CREDITS');
    const [monitor] = await EcommerceMonitor.create([{
      clientId, clientRequestKey: idempotencyKey, requestHash, ...submission, listing,
      websiteDomain: safeDomain(submission.productUrl),
      perRunCredits, availableCredits: submission.creditBudget, inFlightCredits: 0,
      spentCredits: 0, refundedCredits: 0, pricingSnapshot: pricing.quote,
      scheduledRuns: 0, inFlightRuns: 0, completedRuns: 0, failedRuns: 0,
      status: 'active', nextRunAt: now,
    }], { session });
    await deductCredits({
      userId: clientId, taskId: monitor._id, amount: submission.creditBudget,
      description: `E-commerce monitor budget reserved (${submission.maxRuns} maximum checks)`,
      idempotencyKey: `ecommerce-reserve:${monitor._id}`, session
    });
    return monitor;
  });

  try {
    const monitor = await create();
    return { monitor: publicMonitor(monitor), pricePerRunCredits: perRunCredits };
  } catch (error) {
    if (error.code !== 11000 && error.status !== 409) throw error;
    const prior = await EcommerceMonitor.findOne({ clientId, clientRequestKey: idempotencyKey });
    if (prior?.requestHash === requestHash) return { monitor: publicMonitor(prior), pricePerRunCredits: prior.perRunCredits };
    if (prior) throw failRun('Idempotency-Key was already used for a different monitor request', 409, 'IDEMPOTENCY_CONFLICT');
    throw error;
  }
};

export const scheduleNextEcommerceObservation = async (monitorId, now = new Date()) => {
  if (!isEcommerceMonitorExecutable()) return null;
  const preCandidate = await EcommerceMonitor.findById(monitorId).select('targetRegion executionMode').lean();
  const resolvedExec = preCandidate
    ? await resolveScheduledTaskExecution({
        targetRegion: preCandidate.targetRegion,
        executionMode: preCandidate.executionMode || 'auto',
        serviceType: ECOMMERCE_MONITOR,
      })
    : { executionSource: 'node', targetRegion: 'Pakistan' };
  const taskId = new mongoose.Types.ObjectId();
  return runTransaction(async session => {
    const candidate = await EcommerceMonitor.findOne({
      _id: monitorId, status: 'active', nextRunAt: { $lte: now }, inFlightRuns: 0,
      $expr: { $and: [{ $lt: ['$scheduledRuns', '$maxRuns'] }, { $gte: ['$availableCredits', '$perRunCredits'] }] }
    }).session(session);
    if (!candidate) {
      const exhausted = await EcommerceMonitor.findOneAndUpdate({
        _id: monitorId, status: 'active', nextRunAt: { $lte: now }, inFlightRuns: 0,
        $expr: { $and: [{ $lt: ['$scheduledRuns', '$maxRuns'] }, { $lt: ['$availableCredits', '$perRunCredits'] }] }
      },
        { $set: { status: 'budget_exhausted', nextRunAt: null, terminalAt: now } }, { new: true, session });
      if (exhausted?.availableCredits > 0) await refundAvailableCredits(exhausted, session, { keySuffix: 'budget-exhausted' });
      return null;
    }
    const monitor = await EcommerceMonitor.findOneAndUpdate({
      _id: candidate._id, status: 'active', scheduledRuns: candidate.scheduledRuns,
      availableCredits: { $gte: candidate.perRunCredits }, inFlightRuns: 0, nextRunAt: { $lte: now }
    },
      {
        $inc: { scheduledRuns: 1, inFlightRuns: 1, inFlightCredits: candidate.perRunCredits, availableCredits: -candidate.perRunCredits },
        $set: { nextRunAt: new Date(+now + candidate.intervalMinutes * 60_000), lastRunAt: now }
      }, { new: true, session });
    if (!monitor) return null;
    const sequence = monitor.scheduledRuns;
    const costCredits = candidate.perRunCredits;
    const [task] = await TestingTask.create([{
      _id: taskId, clientId: monitor.clientId, targetUrl: monitor.productUrl, method: 'GET',
      serviceType: 'PUBLIC_DATA_FETCH',
      targetRegion: resolvedExec.targetRegion || monitor.targetRegion,
      executionSource: resolvedExec.executionSource,
      requestedExecutionMode: monitor.executionMode || 'auto',
      executionLimit: 1,
      estimatedCost: costCredits, pricingSnapshot: monitor.pricingSnapshot, status: 'pending',
      ecommerceMonitorId: monitor._id, ecommerceObservationCost: costCredits,
    }], { session });
    const [observation] = await EcommerceObservation.create([{
      monitorId: monitor._id, sequence, taskId: task._id, region: resolvedExec.targetRegion || monitor.targetRegion,
      costCredits, scheduledAt: now, currency: monitor.currency,
      currencyFractionDigits: monitor.currencyFractionDigits, status: 'queued',
      executionSource: resolvedExec.executionSource,
    }], { session });
    task.ecommerceObservationId = observation._id;
    await task.save({ session });
    return { task, observation };
  });
};

export const markEcommerceObservationStarted = async (task, now = new Date()) => {
  if (!task?.ecommerceObservationId) return false;
  const result = await EcommerceObservation.updateOne({ _id: task.ecommerceObservationId, taskId: task._id, status: 'queued' }, { $set: { status: 'running', startedAt: now } });
  return result.modifiedCount === 1;
};

const decodeBasicEntities = value => String(value || '')
  .replace(/&amp;/gi, '&')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&nbsp;/gi, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const normalizeHtmlPriceToken = raw => {
  if (raw && typeof raw === 'object' && typeof raw[jsonNumberText] === 'string') return raw;
  if (typeof raw === 'number') return raw;
  let cleaned = decodeBasicEntities(raw);
  // "Rs.12,500": the dot belongs to the currency, not to the number.
  cleaned = cleaned.replace(/\b(Rs|Dhs?)\.\s*(?=\d)/gi, '$1 ');
  // "1 299,99 €": spaces used as thousands separators.
  cleaned = cleaned.replace(/(\d) (?=\d{3}(?:\s?\d{3})*[,.]\d{1,2}(?!\d))/g, '$1');
  // Support European decimal comma (e.g., "19,99 €" or "1.299,99") before stripping thousands commas
  cleaned = cleaned.replace(/(\d)\.(\d{3})(?=[,\s]|$)/g, '$1$2');
  cleaned = cleaned.replace(/(\d),(\d{1,2})(?![\d,.])/g, '$1.$2');
  cleaned = cleaned.replace(/,/g, '');
  const match = /(?:^|[^\d.-])((?:0|[1-9]\d*)(?:\.\d+)?)(?:$|[^\d.])/.exec(cleaned);
  if (!match) throw fail('HTML price field does not contain a valid decimal price');
  return match[1];
};

const parseHtmlTagAttributes = tag => {
  const attrs = Object.create(null);
  const re = /([A-Za-z_:-][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1].toLowerCase()] = decodeBasicEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
};

const collectJsonLdProducts = html => {
  const docs = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = parseJsonExactNumbers(m[1].trim());
      docs.push(parsed);
    } catch {
      // Ignore invalid non-product JSON-LD blocks cleanly
    }
  }
  const products = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const typeVal = node['@type'];
    const isProduct = typeof typeVal === 'string'
      ? typeVal.toLowerCase() === 'product'
      : Array.isArray(typeVal) && typeVal.some(t => String(t).toLowerCase() === 'product');
    if (isProduct) products.push(node);
    if (Array.isArray(node['@graph'])) node['@graph'].forEach(visit);
  };
  docs.forEach(visit);
  return { docs, products };
};

const collectMetaTags = html => {
  const meta = Object.create(null);
  const re = /<meta\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = parseHtmlTagAttributes(m[0]);
    const content = attrs.content;
    if (!content) continue;
    for (const keyName of ['property', 'name', 'itemprop']) {
      if (attrs[keyName]) meta[attrs[keyName].toLowerCase()] = content;
    }
  }
  return meta;
};

export const querySimpleCssValue = (html, rawSelector) => {
  const selector = String(rawSelector || '').trim();
  if (!selector) return null;

  // Try full CSS selector matching via cheerio first (supports combinators, nested classes, :nth-child, etc.)
  try {
    const $ = cheerio.load(html);
    const el = $(selector).first();
    if (el && el.length > 0) {
      const contentAttr = el.attr('content');
      if (contentAttr != null && String(contentAttr).trim()) return decodeBasicEntities(String(contentAttr));
      const valAttr = el.attr('value');
      if (valAttr != null && String(valAttr).trim() && el.is('data,input,meta')) return decodeBasicEntities(String(valAttr));
      const text = decodeBasicEntities(el.text());
      if (text) return text;
    }
  } catch {
    // Fall back to lightweight pattern matching if selector uses syntax unsupported by css-select
  }

  const attrMatch = /^([a-z0-9*_-]*)\[([a-z0-9_:-]+)=["']?([^"'\]]+)["']?\]$/i.exec(selector);
  const classMatch = /^([a-z0-9_-]*)\.([A-Za-z0-9_-]+)$/i.exec(selector);
  const idMatch = /^([a-z0-9_-]*)#([A-Za-z0-9_-]+)$/i.exec(selector);
  const tagMatch = /^([a-z][a-z0-9]*)$/i.exec(selector);

  const openRe = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  let m;
  while ((m = openRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = parseHtmlTagAttributes(m[2] || '');
    let matched = false;
    if (idMatch && (!idMatch[1] || idMatch[1].toLowerCase() === tag) && attrs.id === idMatch[2]) matched = true;
    else if (classMatch && (!classMatch[1] || classMatch[1].toLowerCase() === tag)) {
      const classes = String(attrs.class || '').split(/\s+/);
      if (classes.includes(classMatch[2])) matched = true;
    } else if (attrMatch && (!attrMatch[1] || attrMatch[1] === '*' || attrMatch[1].toLowerCase() === tag)) {
      if (String(attrs[attrMatch[2].toLowerCase()] || '').toLowerCase() === attrMatch[3].toLowerCase()) matched = true;
    } else if (tagMatch && tagMatch[1].toLowerCase() === tag) {
      matched = true;
    }
    if (!matched) continue;
    if (attrs.content) return attrs.content;
    const afterStart = m.index + m[0].length;
    const closeIdx = html.indexOf(`</${m[1]}`, afterStart);
    const snippet = closeIdx >= 0 ? html.slice(afterStart, closeIdx) : html.slice(afterStart, afterStart + 512);
    const stripped = decodeBasicEntities(snippet.replace(/<[^>]+>/g, ' '));
    if (stripped) return stripped;
  }
  return null;
};

const extractHtmlValue = (html, { docs, products }, meta, fieldPath, isStock = false, currency = null, page = null) => {
  if (!fieldPath) return { found: false, value: undefined, source: null };
  if (fieldPath === 'auto') {
    if (!isStock && page?.shownVariant) return { found: true, value: page.shownVariant.price, source: 'shown_variant', currency: page.shownVariant.currency };
    for (const prod of products) {
      const offer = selectPrimaryOffer(prod.offers, { targetCurrency: currency });
      if (!isStock) {
        const candidate = offer?.priceSpecification?.price ?? offer?.price ?? offer?.lowPrice ?? prod.price;
        if (candidate !== undefined) {
          return {
            found: true, value: candidate, source: 'json_ld_product_offer',
            currency: offer?.priceCurrency ?? offer?.priceSpecification?.priceCurrency ?? null,
          };
        }
      } else if (offer?.availability !== undefined) {
        return { found: true, value: offer.availability, source: 'json_ld_product_offer', quantity: offer.inventoryLevel?.value ?? null };
      }
    }
    const metaKeys = isStock
      ? ['product:availability', 'og:availability', 'availability']
      : ['product:price:amount', 'og:price:amount', 'price:amount', 'price'];
    for (const key of metaKeys) {
      if (meta[key] !== undefined) return { found: true, value: meta[key], source: `meta:${key}` };
    }
    const microValue = isStock ? page?.microdata?.availability : page?.microdata?.price;
    if (microValue) return { found: true, value: microValue, source: isStock ? 'microdata:availability' : 'microdata:price' };
    const itempropVal = querySimpleCssValue(html, isStock ? '[itemprop=availability]' : '[itemprop=price]');
    if (itempropVal != null) return { found: true, value: itempropVal, source: isStock ? 'microdata:availability' : 'microdata:price' };
    const visible = page ? (isStock ? findVisibleStock(page.$) : findVisiblePrice(page.$)) : null;
    if (visible) return { found: true, value: visible.text, source: visible.source };
    return { found: false, value: undefined, source: null };
  }
  if (fieldPath.startsWith('meta:')) {
    const key = fieldPath.slice(5).toLowerCase();
    return Object.hasOwn(meta, key) ? { found: true, value: meta[key], source: fieldPath } : { found: false, value: undefined, source: null };
  }
  if (fieldPath.startsWith('css:')) {
    const val = querySimpleCssValue(html, fieldPath.slice(4));
    return val != null ? { found: true, value: val, source: fieldPath } : { found: false, value: undefined, source: null };
  }
  for (const container of [...products, ...docs]) {
    const res = readOwnPath(container, fieldPath);
    if (res.found) return { ...res, source: `jsonld_path:${fieldPath}` };
  }
  return { found: false, value: undefined, source: null };
};

const pickImageFromValue = (val, baseUrl) => {
  if (!val) return null;
  if (typeof val === 'string') return sanitizeHttpUrl(val, baseUrl);
  if (Array.isArray(val)) {
    for (const item of val) {
      const url = pickImageFromValue(item, baseUrl);
      if (url) return url;
    }
    return null;
  }
  if (typeof val === 'object') {
    return sanitizeHttpUrl(val.url || val.src || val.contentUrl || '', baseUrl);
  }
  return null;
};

const pickJsonMetadata = (document, baseUrl) => {
  const titleCandidates = ['title', 'name', 'productName', 'product.title', 'product.name', 'data.title', 'data.name'];
  const imageCandidates = ['image', 'imageUrl', 'image_url', 'thumbnail', 'thumbnailUrl', 'images', 'product.image', 'product.images', 'data.image', 'data.thumbnail'];
  const descCandidates = ['description', 'summary', 'product.description', 'data.description'];
  const origPriceCandidates = ['originalPrice', 'compareAtPrice', 'compare_at_price', 'listPrice', 'list_price', 'mrp', 'regularPrice', 'product.originalPrice', 'product.compareAtPrice'];
  const promoCandidates = ['promotion', 'promoLabel', 'promotionText', 'discountLabel', 'badge', 'product.promotion'];
  const brandCandidates = ['brand', 'brand.name', 'manufacturer', 'product.brand', 'product.brand.name', 'data.brand'];
  const modelCandidates = ['model', 'sku', 'mpn', 'product.model', 'product.sku', 'data.model'];
  const variantCandidates = ['variant', 'color', 'size', 'configuration', 'edition', 'product.variant', 'data.variant'];
  const sellerCandidates = ['seller', 'seller.name', 'merchant', 'vendor', 'offeredBy', 'product.seller'];
  const warrantyCandidates = ['warranty', 'warrantyInfo', 'warrantyText', 'product.warranty'];
  const deliveryCandidates = ['delivery', 'deliveryInfo', 'shipping', 'shippingText', 'product.delivery'];

  const firstStr = paths => {
    for (const p of paths) {
      const r = readOwnPath(document, p);
      if (r.found && typeof r.value === 'string' && r.value.trim()) return r.value;
    }
    return null;
  };
  let productImageUrl = null;
  for (const p of imageCandidates) {
    const r = readOwnPath(document, p);
    if (r.found) {
      productImageUrl = pickImageFromValue(r.value, baseUrl);
      if (productImageUrl) break;
    }
  }
  let originalPriceCandidate = null;
  for (const p of origPriceCandidates) {
    const r = readOwnPath(document, p);
    if (r.found && r.value != null) { originalPriceCandidate = r.value; break; }
  }
  let specifications = null;
  for (const specPath of ['specifications', 'specs', 'attributes', 'product.specifications', 'data.specifications']) {
    const r = readOwnPath(document, specPath);
    if (r.found && r.value && typeof r.value === 'object' && !Array.isArray(r.value)) {
      const cleanSpecs = {};
      for (const [k, v] of Object.entries(r.value).slice(0, 20)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          cleanSpecs[String(k).slice(0, 60)] = String(v).slice(0, 140);
        }
      }
      if (Object.keys(cleanSpecs).length > 0) {
        specifications = cleanSpecs;
        break;
      }
    }
  }
  const conditionCandidates = ['condition', 'itemCondition', 'product.condition', 'product.itemCondition', 'data.condition'];
  const rawCond = firstStr(conditionCandidates);
  const identifiers = normalizeIdentifiers({ jsonDocument: document, specifications });
  return {
    extractedTitle: shortOptionalText(firstStr(titleCandidates), 240),
    productImageUrl,
    productDescription: shortOptionalText(firstStr(descCandidates), 600),
    originalPriceCandidate,
    promotionText: shortOptionalText(firstStr(promoCandidates), 160),
    brand: shortOptionalText(firstStr(brandCandidates), 120),
    model: shortOptionalText(firstStr(modelCandidates), 120),
    variant: shortOptionalText(firstStr(variantCandidates), 160),
    seller: shortOptionalText(firstStr(sellerCandidates), 160),
    warrantyInfo: shortOptionalText(firstStr(warrantyCandidates), 240),
    deliveryInfo: shortOptionalText(firstStr(deliveryCandidates), 240),
    condition: normalizeCondition(rawCond),
    identifiers,
    shippingMinorUnits: null,
    deliveryPricingStatus: 'listed_only',
    shippingSource: null,
    specifications,
  };
};

const pickHtmlMetadata = (html, { products }, meta, baseUrl, currency, page) => {
  const { $, microdata } = page;
  const { title: extractedTitle } = resolveProductTitle({ $, products, microdata, meta });
  // Microdata describes the product itself; share images and texts may describe the whole site.
  let productImageUrl = sanitizeHttpUrl(microdata?.image || meta['og:image'] || meta['twitter:image'] || '', baseUrl);
  let productDescription = microdata?.description || meta['product:description'] || meta['og:description'] || meta.description || null;
  let originalPriceCandidate = meta['product:original_price:amount'] || meta['og:price:standard_amount'] || meta['price:original'] || null;
  let promotionText = meta['product:sale'] || meta.discount || null;
  let brand = meta['product:brand'] || meta['og:brand'] || meta.brand || null;
  let model = meta['product:retailer_item_id'] || meta.sku || meta.model || null;
  let variant = meta['product:color'] || meta['product:size'] || null;
  let seller = meta['og:site_name'] || null;
  let warrantyInfo = null;
  let deliveryInfo = null;
  let rawCondition = meta['product:condition'] || meta.condition || null;
  const specifications = {};

  for (const prod of products) {
    if (!productImageUrl) productImageUrl = pickImageFromValue(prod.image, baseUrl);
    if (!productDescription && typeof prod.description === 'string') productDescription = prod.description;
    if (!brand) brand = typeof prod.brand === 'string' ? prod.brand : prod.brand?.name || null;
    if (!model) model = prod.model || prod.sku || prod.mpn || null;
    if (!variant) variant = prod.color || prod.size || prod.pattern || null;
    if (!rawCondition && prod.itemCondition) rawCondition = prod.itemCondition;
    if (Array.isArray(prod.additionalProperty)) {
      for (const prop of prod.additionalProperty.slice(0, 20)) {
        if (prop?.name && prop?.value != null) {
          specifications[String(prop.name).slice(0, 60)] = String(prop.value).slice(0, 140);
        }
      }
    }
    const offer = selectPrimaryOffer(prod.offers, { targetCurrency: currency });
    if (!seller) seller = typeof offer?.seller === 'string' ? offer.seller : offer?.seller?.name || null;
    if (!rawCondition && offer?.itemCondition) rawCondition = offer.itemCondition;
    if (!warrantyInfo && offer?.warranty) warrantyInfo = typeof offer.warranty === 'string' ? offer.warranty : offer.warranty?.name || null;
    if (!deliveryInfo && offer?.shippingDetails) {
      const sd = Array.isArray(offer.shippingDetails) ? offer.shippingDetails[0] : offer.shippingDetails;
      deliveryInfo = sd?.deliveryTime?.businessDays ? `Delivery ${sd.deliveryTime.businessDays.minValue ?? ''}-${sd.deliveryTime.businessDays.maxValue ?? ''} business days` : (sd?.shippingRate?.value != null ? `Shipping ${sd.shippingRate.value} ${sd.shippingRate.currency || ''}` : null);
    }
    if (originalPriceCandidate == null && offer?.highPrice != null) originalPriceCandidate = offer.highPrice;
    const spec = Array.isArray(offer?.priceSpecification) ? offer.priceSpecification : offer?.priceSpecification ? [offer.priceSpecification] : [];
    for (const entry of spec) {
      if (/ListPrice|OriginalPrice/i.test(String(entry?.priceType || '')) && entry?.price != null) {
        originalPriceCandidate = entry.price;
      }
    }
  }
  if (!productImageUrl) {
    const itemImg = querySimpleCssValue(html, '[itemprop=image]');
    productImageUrl = sanitizeHttpUrl(itemImg || '', baseUrl);
  }
  if (!productImageUrl) productImageUrl = sanitizeHttpUrl(findProductImage($, extractedTitle) || '', baseUrl);
  if (!productDescription) productDescription = querySimpleCssValue(html, '[itemprop=description]');
  if (!promotionText) promotionText = querySimpleCssValue(html, '[itemprop=discount]');
  if (!promotionText) {
    const promo = $('main [class*="promo" i], [class*="product" i] [class*="promo" i]')
      .filter((_, el) => !$(el).closest('nav, header, footer, aside, form').length && $(el).text().trim().length > 2).first();
    if (promo.length && promo.text().trim().length <= 160) promotionText = promo.text();
  }
  if (!brand) brand = querySimpleCssValue(html, '[itemprop=brand]');
  if (!model) model = querySimpleCssValue(html, '[itemprop=sku]') || querySimpleCssValue(html, '[itemprop=model]');
  if (!rawCondition) rawCondition = querySimpleCssValue(html, '[itemprop=itemCondition]');

  // Extract visible specification table key-values and stated warranty/delivery lines if absent
  try {
    $('table tr').slice(0, 20).each((_, tr) => {
      if (Object.keys(specifications).length >= 20) return false;
      const cells = $(tr).children('th, td');
      if (cells.length >= 2) {
        const k = shortOptionalText(cells.eq(0).text(), 60);
        const v = shortOptionalText(cells.eq(1).text(), 140);
        if (k && v && k !== v) specifications[k] = v;
      }
    });
    const plainLines = shortOptionalText($('body').text(), 4000) || '';
    if (!warrantyInfo) {
      const wm = plainLines.match(/(?:warranty|guarantee)\s*[:\-]?\s*([^.;\n]{4,100})/i);
      if (wm?.[0]) warrantyInfo = shortOptionalText(wm[0], 200);
    }
    if (!deliveryInfo) {
      const dm = plainLines.match(/(?:free\s+shipping|free\s+delivery|estimated\s+delivery|ships\s+within|delivery\s+in)\s*[^.;\n]{0,100}/i);
      if (dm?.[0]) deliveryInfo = shortOptionalText(dm[0], 200);
    }
  } catch { /* ignore */ }

  const cleanSpecs = Object.keys(specifications).length > 0 ? specifications : null;
  const identifiers = normalizeIdentifiers({ products, meta, specifications: cleanSpecs });
  const shippingDetails = extractShippingDetails({
    products,
    deliveryInfo: shortOptionalText(deliveryInfo, 240),
    html,
    currency: currency || 'PKR',
    priceToMinorUnits,
    normalizeHtmlPriceToken,
  });

  return {
    extractedTitle: shortOptionalText(extractedTitle, 240),
    productImageUrl,
    productDescription: shortOptionalText(productDescription, 600),
    originalPriceCandidate,
    promotionText: shortOptionalText(promotionText, 160),
    brand: shortOptionalText(brand, 120),
    model: shortOptionalText(model, 120),
    variant: shortOptionalText(variant, 160),
    seller: shortOptionalText(seller, 160),
    warrantyInfo: shortOptionalText(warrantyInfo, 240),
    deliveryInfo: shortOptionalText(deliveryInfo, 240),
    condition: normalizeCondition(rawCondition),
    identifiers,
    shippingMinorUnits: shippingDetails.shippingMinorUnits,
    deliveryPricingStatus: shippingDetails.deliveryPricingStatus,
    shippingSource: shippingDetails.shippingSource,
    specifications: cleanSpecs,
  };
};

const detectHtmlChallengeOrJsShell = (html = '') => {
  const lower = String(html).toLowerCase();
  if (/(?:cf-browser-verification|checking your browser|just a moment|attention required!\s*\|\s*cloudflare|g-recaptcha|hcaptcha|verify you are human|are you a human|robot or human)/i.test(lower)) {
    return {
      category: 'captcha_blocked',
      reason: 'Target returned an anti-bot or CAPTCHA challenge page. NetShare cannot bypass security checks automatically.',
    };
  }
  if (/(?:sign in to continue|please log in to view|authentication required)/i.test(lower) && html.length < 25000) {
    return {
      category: 'login_required',
      reason: 'Target appears to require sign-in before displaying product details.',
    };
  }
  const hasSpaRoot = /<(?:div|main)\b[^>]*(?:id=["'](?:__next|root|app)["'])[^>]*>\s*<\/(?:div|main)>/i.test(html);
  const hasJsNotice = /enable javascript|requires javascript/i.test(lower);
  if (hasSpaRoot || hasJsNotice) {
    return {
      category: 'js_rendered',
      reason: 'Page loads pricing via client-side JavaScript rather than static HTML or JSON-LD. Use the store’s public JSON endpoint or Browser Page Inspection.',
    };
  }
  return null;
};

const classifyFailureCategory = ({ publicFetch, errorCategory, reason }) => {
  if (errorCategory) return errorCategory;
  const httpStatus = publicFetch?.httpStatus;
  const content = String(publicFetch?.content || '');
  const challenge = detectHtmlChallengeOrJsShell(content);
  if (challenge) return challenge.category;
  if (httpStatus === 401) return 'login_required';
  if (httpStatus === 403 || httpStatus === 429) return `http_${httpStatus}`;
  if (Number.isInteger(httpStatus) && (httpStatus < 200 || httpStatus >= 300)) return 'http_error';
  if (/currency/i.test(String(reason || ''))) return 'currency_mismatch';
  if (/missing|selector|stock field must be|price field|decimal price/i.test(String(reason || ''))) return 'selector_missing';
  if (/malformed|json or html/i.test(String(reason || ''))) return 'unsupported_content';
  return 'network_error';
};

const computeOriginalAndDiscount = ({ originalPriceCandidate, priceMinorUnits, currency }) => {
  if (originalPriceCandidate == null || originalPriceCandidate === '') {
    return { originalPriceMinorUnits: null, discountPercent: null };
  }
  try {
    const token = typeof originalPriceCandidate === 'string'
      ? normalizeHtmlPriceToken(originalPriceCandidate)
      : originalPriceCandidate;
    const origMinor = priceToMinorUnits(token, currency);
    if (!Number.isSafeInteger(origMinor) || origMinor <= priceMinorUnits || origMinor <= 0) {
      return { originalPriceMinorUnits: null, discountPercent: null };
    }
    const pct = Math.min(99, Math.max(1, Math.round(((origMinor - priceMinorUnits) * 100) / origMinor)));
    return { originalPriceMinorUnits: origMinor, discountPercent: pct };
  } catch {
    return { originalPriceMinorUnits: null, discountPercent: null };
  }
};

const JSON_CURRENCY_PATHS = [
  'currency', 'priceCurrency', 'currencyCode', 'price_currency', 'product.currency', 'product.priceCurrency',
  'data.currency', 'offers.priceCurrency', 'price.currency', 'price.currencyCode',
];

const plainPriceText = value => (value && typeof value === 'object' && typeof value[jsonNumberText] === 'string'
  ? value[jsonNumberText]
  : value == null ? null : String(value));

const supportedCurrencyOrNull = code => { try { fractionDigitsFor(code); return code; } catch { return null; } };

/**
 * Decides which currency a price is read in. A page in another currency than the monitor is never
 * converted or compared; a monitor without a chosen currency adopts the detected one.
 */
const resolveObservedCurrency = ({ monitor, detected, priceText }) => {
  if (monitor.currencySource === 'pending') {
    if (!detected) throw failRun('The page does not state the currency of its price', 400, 'INVALID_ECOMMERCE_MONITOR', 'currency_not_detected');
    return detected;
  }
  if (detected && detected !== monitor.currency) {
    throw Object.assign(
      failRun(`Page currency (${detected}) does not match monitor currency (${monitor.currency})`, 400, 'INVALID_ECOMMERCE_MONITOR', 'currency_mismatch'),
      { detectedCurrency: detected, detectedPriceText: shortOptionalText(priceText, 80) }
    );
  }
  return monitor.currency;
};

const parseObservation = ({ monitor, publicFetch }) => {
  if (!publicFetch || !Number.isInteger(publicFetch.httpStatus) || publicFetch.httpStatus < 200 || publicFetch.httpStatus >= 300 || typeof publicFetch.content !== 'string') {
    const challenge = detectHtmlChallengeOrJsShell(publicFetch?.content || '');
    if (challenge) throw failRun(challenge.reason, 400, 'INVALID_ECOMMERCE_MONITOR', challenge.category);
    const httpCat = Number.isInteger(publicFetch?.httpStatus)
      ? ([403, 429].includes(publicFetch.httpStatus) ? `http_${publicFetch.httpStatus}` : publicFetch.httpStatus === 401 ? 'login_required' : 'http_error')
      : 'network_error';
    throw failRun(publicFetch?.error || `Product endpoint returned HTTP ${publicFetch?.httpStatus || 'error'}`, 400, 'INVALID_ECOMMERCE_MONITOR', httpCat);
  }
  if (Buffer.byteLength(publicFetch.content, 'utf8') > ECOMMERCE_MONITOR_LIMITS.maxResponseBytes) throw failRun('Product response exceeds 1 MiB', 400, 'INVALID_ECOMMERCE_MONITOR', 'unsupported_content');
  const mediaType = String(publicFetch.contentType || '').split(';', 1)[0].trim().toLowerCase();
  const isJson = /^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(mediaType);
  const isHtml = mediaType === 'text/html';
  if (!isJson && !isHtml) throw failRun('Product endpoint did not return JSON or HTML', 400, 'INVALID_ECOMMERCE_MONITOR', 'unsupported_content');

  const baseUrl = sanitizeHttpUrl(publicFetch.finalUrl || monitor.productUrl) || monitor.productUrl;
  let priceMinorUnits;
  let stockAvailable = null;
  let stockQuantity = null;
  let stockWarning = null;
  let detectedCurrency = null;
  let currency = monitor.currency;
  let metaDetails;
  let priceSource = monitor.priceFieldPath;
  let stockSource = null;
  if (isJson) {
    let document;
    try { document = parseJsonExactNumbers(publicFetch.content); } catch { throw failRun('Product endpoint returned malformed JSON', 400, 'INVALID_ECOMMERCE_MONITOR', 'unsupported_content'); }
    const priceField = readOwnPath(document, monitor.priceFieldPath);
    if (!priceField.found) throw failRun('Configured price field was missing from the JSON response', 400, 'INVALID_ECOMMERCE_MONITOR', 'selector_missing');
    const priceText = plainPriceText(priceField.value);
    const stated = JSON_CURRENCY_PATHS.map(path => readOwnPath(document, path)).find(field => field.found && typeof field.value === 'string');
    detectedCurrency = supportedCurrencyOrNull(detectPageCurrency({ offerCurrency: stated?.value, priceText, url: baseUrl }).currency);
    currency = resolveObservedCurrency({ monitor, detected: detectedCurrency, priceText });
    priceMinorUnits = priceToMinorUnits(priceField.value, currency);
    priceSource = `json:${monitor.priceFieldPath}`;
    if (monitor.stockFieldPath) {
      const stockField = readOwnPath(document, monitor.stockFieldPath);
      if (!stockField.found) {
        // Optional stock extraction failed: preserve the valid price observation and mark availability Unverified.
        stockAvailable = null;
        stockSource = null;
        stockWarning = `Configured stock field (${monitor.stockFieldPath}) was missing from the JSON response; availability marked Unverified.`;
      } else {
        try {
          ({ available: stockAvailable, quantity: stockQuantity } = readStockValue(stockField.value));
          stockSource = `json:${monitor.stockFieldPath}`;
        } catch (stockErr) {
          stockAvailable = null;
          stockSource = null;
          stockWarning = `Stock field could not be verified (${stockErr.message}); availability marked Unverified.`;
        }
      }
    }
    metaDetails = pickJsonMetadata(document, baseUrl);
  } else {
    const jsonLd = collectJsonLdProducts(publicFetch.content);
    const meta = collectMetaTags(publicFetch.content);
    const $ = loadPage(publicFetch.content);
    const page = { $, microdata: extractMicrodataProduct($), shownVariant: readShownVariant(publicFetch.content, monitor.productUrl) };
    const priceField = extractHtmlValue(publicFetch.content, jsonLd, meta, monitor.priceFieldPath, false, monitor.currency, page);
    if (!priceField.found) {
      const challenge = detectHtmlChallengeOrJsShell(publicFetch.content);
      if (challenge) throw failRun(challenge.reason, 400, 'INVALID_ECOMMERCE_MONITOR', challenge.category);
      throw failRun('Configured price selector/metadata was missing from the HTML page', 400, 'INVALID_ECOMMERCE_MONITOR', 'selector_missing');
    }
    const priceText = plainPriceText(priceField.value);
    const offerCurrency = priceField.currency
      ?? jsonLd.products.map(product => selectPrimaryOffer(product.offers, { targetCurrency: monitor.currency })?.priceCurrency).find(Boolean);
    detectedCurrency = supportedCurrencyOrNull(detectPageCurrency({
      offerCurrency, meta, microdata: page.microdata, priceText, url: baseUrl, lang: $('html').attr('lang'),
    }).currency);
    currency = resolveObservedCurrency({ monitor, detected: detectedCurrency, priceText });
    metaDetails = pickHtmlMetadata(publicFetch.content, jsonLd, meta, baseUrl, currency, page);
    priceMinorUnits = priceToMinorUnits(normalizeHtmlPriceToken(priceField.value), currency);
    priceSource = priceField.source || monitor.priceFieldPath;
    if (monitor.stockFieldPath) {
      const stockField = extractHtmlValue(publicFetch.content, jsonLd, meta, monitor.stockFieldPath, true, currency, page);
      if (!stockField.found) {
        // Optional stock extraction failed: preserve the valid price observation and mark availability Unverified.
        stockAvailable = null;
        stockSource = null;
        stockWarning = `Configured stock selector/metadata (${monitor.stockFieldPath}) was missing from the HTML page; availability marked Unverified.`;
      } else {
        try {
          ({ available: stockAvailable, quantity: stockQuantity } = readStockValue(stockField.value));
          stockSource = stockField.source || monitor.stockFieldPath;
          if (stockAvailable && stockQuantity == null) {
            // Structured data rarely gives a number. Use the printed one only if both agree on availability.
            const listed = stockField.quantity == null ? NaN : Number(plainPriceText(stockField.quantity));
            const printed = parseStockText(findVisibleStock($)?.text);
            if (Number.isInteger(listed) && listed > 0) stockQuantity = listed;
            else if (printed.available === true) stockQuantity = printed.quantity;
          }
        } catch (stockErr) {
          stockAvailable = null;
          stockSource = null;
          stockWarning = `Stock selector value could not be verified (${stockErr.message}); availability marked Unverified.`;
        }
      }
    }
  }
  const { originalPriceMinorUnits, discountPercent } = computeOriginalAndDiscount({
    originalPriceCandidate: metaDetails.originalPriceCandidate,
    priceMinorUnits,
    currency,
  });
  const shippingMinorUnits = Number.isInteger(metaDetails.shippingMinorUnits) ? metaDetails.shippingMinorUnits : null;
  const totalDeliveredMinorUnits = shippingMinorUnits != null ? priceMinorUnits + shippingMinorUnits : null;
  return {
    priceMinorUnits, stockAvailable, stockQuantity, httpStatus: publicFetch.httpStatus,
    currency, currencyFractionDigits: fractionDigitsFor(currency), detectedCurrency,
    originalPriceMinorUnits, discountPercent,
    promotionText: metaDetails.promotionText || null,
    extractedTitle: metaDetails.extractedTitle || null,
    productImageUrl: metaDetails.productImageUrl || null,
    productDescription: metaDetails.productDescription || null,
    brand: metaDetails.brand || null,
    model: metaDetails.model || null,
    variant: metaDetails.variant || null,
    seller: metaDetails.seller || null,
    warrantyInfo: metaDetails.warrantyInfo || null,
    deliveryInfo: metaDetails.deliveryInfo || null,
    condition: metaDetails.condition || 'unknown',
    identifiers: metaDetails.identifiers || null,
    shippingMinorUnits,
    totalDeliveredMinorUnits,
    deliveryPricingStatus: metaDetails.deliveryPricingStatus || (shippingMinorUnits === 0 ? 'free' : shippingMinorUnits != null ? 'included' : 'listed_only'),
    sourceEvidence: {
      priceSource,
      stockSource,
      stockVerificationStatus: typeof stockAvailable === 'boolean' ? 'verified' : 'unverified',
      ...(stockWarning ? { stockWarning } : {}),
      shippingSource: metaDetails.shippingSource || null,
      finalUrl: baseUrl,
    },
    specifications: metaDetails.specifications || null,
    responseLatencyMs: Number.isFinite(publicFetch.totalTimeMs) ? publicFetch.totalTimeMs : null,
    responseSizeBytes: Buffer.byteLength(publicFetch.content, 'utf8')
  };
};

export const extractEcommerceProductFromResponse = ({
  publicFetch,
  targetUrl,
  currency = null,
  priceFieldPath = 'auto',
  stockFieldPath = 'auto',
} = {}) => {
  const html = typeof publicFetch?.content === 'string' ? publicFetch.content : '';
  const baseUrl = sanitizeHttpUrl(publicFetch?.finalUrl || targetUrl) || targetUrl;
  // Same rule as a monitor without a chosen currency: use what the page states, never assume one.
  const chosen = typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : null;
  const readIdentity = () => {
    if (!/html/i.test(String(publicFetch?.contentType || ''))) return null;
    const $ = loadPage(html);
    return pickHtmlMetadata(html, collectJsonLdProducts(html), collectMetaTags(html), baseUrl, chosen, { $, microdata: extractMicrodataProduct($) });
  };
  try {
    const parsed = parseObservation({
      monitor: {
        productUrl: baseUrl,
        currency: chosen || CURRENCY_PENDING,
        currencySource: chosen ? 'user' : 'pending',
        priceFieldPath,
        stockFieldPath,
      },
      publicFetch,
    });
    const digits = parsed.currencyFractionDigits;
    return {
      ok: true,
      ...parsed,
      listedPrice: parsed.priceMinorUnits != null ? Number(minorUnitsToDecimal(parsed.priceMinorUnits, digits)) : null,
      originalPrice: parsed.originalPriceMinorUnits != null ? Number(minorUnitsToDecimal(parsed.originalPriceMinorUnits, digits)) : null,
    };
  } catch (err) {
    const metaDetails = readIdentity();
    return {
      ok: false,
      currency: err.detectedCurrency || chosen,
      error: err.message,
      failureCategory: err.failureCategory || classifyFailureCategory({ publicFetch, reason: err.message }),
      extractedTitle: metaDetails?.extractedTitle || null,
      productImageUrl: metaDetails?.productImageUrl || null,
      brand: metaDetails?.brand || null,
      model: metaDetails?.model || null,
      seller: metaDetails?.seller || null,
      condition: metaDetails?.condition || 'unknown',
      identifiers: metaDetails?.identifiers || null,
    };
  }
};

const evaluateMonitorAlertRules = ({ monitor, observation, now }) => {
  const rules = monitor.alertRules || {};
  const cooldownMs = Math.max(0, Number(rules.cooldownMinutes ?? 60)) * 60_000;
  const lastMap = (monitor.lastAlertedAt && typeof monitor.lastAlertedAt === 'object') ? monitor.lastAlertedAt : {};
  const canFire = (key) => {
    const prev = lastMap[key] ? new Date(lastMap[key]).getTime() : 0;
    return !prev || (now.getTime() - prev) >= cooldownMs;
  };
  const fired = [];
  const nextAlertedAt = { ...lastMap };
  const absPct = observation.priceChangeBasisPoints != null
    ? Math.abs(observation.priceChangeBasisPoints) / 100
    : null;

  if (observation.priceDirection === 'decrease') {
    const thresholdPct = Number(rules.priceDropPercent);
    const passesPct = !Number.isFinite(thresholdPct) || thresholdPct <= 0 || (absPct != null && absPct >= thresholdPct);
    if (passesPct && canFire('priceDrop')) {
      fired.push('price_drop');
      nextAlertedAt.priceDrop = now;
    }
  }
  if (
    rules.priceBelowMinorUnits != null &&
    Number.isSafeInteger(observation.priceMinorUnits) &&
    observation.priceMinorUnits <= rules.priceBelowMinorUnits &&
    (observation.previousPriceMinorUnits == null || observation.previousPriceMinorUnits > rules.priceBelowMinorUnits) &&
    canFire('priceBelow')
  ) {
    fired.push('price_below');
    nextAlertedAt.priceBelow = now;
  }
  if (observation.priceDirection === 'increase' && rules.priceIncreaseEnabled === true && canFire('priceIncrease')) {
    fired.push('price_increase');
    nextAlertedAt.priceIncrease = now;
  }
  if (observation.stockChanged) {
    if (observation.stockAvailable === true && rules.restockAlert !== false && canFire('restock')) {
      fired.push('restock');
      nextAlertedAt.restock = now;
    }
    if (observation.stockAvailable === false && rules.outOfStockAlert !== false && canFire('outOfStock')) {
      fired.push('out_of_stock');
      nextAlertedAt.outOfStock = now;
    }
  }
  return { fired, nextAlertedAt };
};

const buildEcommerceAlertEvents = ({ monitor, observation }) => {
  const triggered = new Set(observation.triggeredAlerts || []);
  const money = minor => `${observation.currency} ${minorUnitsToDecimal(minor, observation.currencyFractionDigits)}`;
  // Several sellers of one product share a title, so the alert names the seller too.
  const seller = observation.seller || monitor.seller || monitor.websiteDomain;
  const name = `${observation.extractedTitle || monitor.extractedTitle || monitor.productName}${seller ? ` at ${seller}` : ''}`;
  const event = (key, title, message) => ({
    userId: monitor.clientId,
    eventKey: `ecommerce_monitor:${monitor._id}:${key}:${observation._id}`,
    type: 'monitor_change',
    title,
    message,
    relatedType: 'ecommerce_monitor',
    relatedId: monitor._id,
    link: `/client/ecommerce-monitors/${monitor._id}/decision`,
    ...(monitor.alertPreferences?.emailEnabled === false ? { skipEmail: true } : {}),
  });
  const events = [];
  if (triggered.has('price_drop')) {
    events.push(event('price', 'Price Drop Detected', `${name} dropped from ${money(observation.previousPriceMinorUnits)} to ${money(observation.priceMinorUnits)}.`));
  }
  if (triggered.has('price_below')) {
    events.push(event('price_below', 'Target Price Threshold Reached', `${name} hit ${money(observation.priceMinorUnits)} (target ${money(monitor.alertRules?.priceBelowMinorUnits)}).`));
  }
  if (triggered.has('price_increase')) {
    events.push(event('price', 'Price Increase Detected', `${name} increased from ${money(observation.previousPriceMinorUnits)} to ${money(observation.priceMinorUnits)}.`));
  }
  if (triggered.has('restock') || triggered.has('out_of_stock')) {
    events.push(event('stock', observation.stockAvailable ? 'Product Back In Stock' : 'Product Out Of Stock', `${name} is now ${observation.stockAvailable ? 'in stock' : 'out of stock'}.`));
  }
  return events;
};

/**
 * Delivers alerts of cloud results. Cloud settlement runs inside a transaction without sending
 * anything, so the scheduler sends them after commit. The unique event key makes a retry harmless.
 */
export const dispatchPendingEcommerceAlerts = async ({ limit = 100 } = {}) => {
  const pending = await EcommerceObservation.find({ alertsPending: true }).sort({ completedAt: 1 }).limit(limit).lean();
  let sent = 0;
  for (const observation of pending) {
    try {
      const monitor = await EcommerceMonitor.findById(observation.monitorId).lean();
      if (monitor && !monitor.deletedAt) {
        for (const event of buildEcommerceAlertEvents({ monitor, observation })) {
          await notifyAndPush(event);
          sent += 1;
        }
        emitUserEvent(monitor.clientId, 'monitor:updated', { kind: 'ecommerce', monitorId: String(monitor._id) });
      }
      await EcommerceObservation.updateOne({ _id: observation._id }, { $set: { alertsPending: false } });
    } catch (error) {
      logger.warn({ err: error, observationId: String(observation._id) }, 'E-commerce alert delivery will be retried');
    }
  }
  return sent;
};

const setFailedObservation = async ({ observation, monitor, reason, failureCategory = null, httpStatus = null, latency = null, responseSizeBytes = null, node, publicFetch = null, detectedCurrency = null, detectedPriceText = null, session }) => {
  const safeMsg = safeError(reason);
  observation.status = 'failed';
  observation.failureCategory = failureCategory || null;
  observation.errorReason = safeMsg;
  observation.detectedCurrency = detectedCurrency;
  observation.detectedPriceText = detectedPriceText;
  observation.httpStatus = Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : null;
  observation.responseLatencyMs = Number.isFinite(latency) ? latency : null;
  observation.responseSizeBytes = Number.isInteger(responseSizeBytes) ? responseSizeBytes : null;
  observation.nodeRegion = (node?.egressVerified && node?.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node?.region || publicFetch?.observedExitCountry || 'Cloud');
  observation.observedExitCountryCode = (node?.egressVerified && node?.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : (publicFetch?.observedExitCountryCode || 'UNKNOWN');
  observation.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (publicFetch?.observedConnectionClass || 'unknown')));
  observation.observedExternalVpn = Boolean(node?.externalVpnDetected);
  observation.completedAt = new Date();
  await observation.save({ session });
  monitor.inFlightRuns = Math.max(0, monitor.inFlightRuns - 1);
  monitor.inFlightCredits = Math.max(0, monitor.inFlightCredits - observation.costCredits);
  monitor.failedRuns += 1;
  monitor.lastFailureCategory = failureCategory || null;
  monitor.lastErrorReason = safeMsg;
  if (detectedCurrency) monitor.lastDetectedCurrency = detectedCurrency;
  // Preserve lastObservedAt and last valid currentPriceMinorUnits / stockAvailable cleanly (isStale marks them stale on reads).
  if (monitor.status === 'active') monitor.availableCredits += observation.costCredits;
  else {
    monitor.refundedCredits += observation.costCredits;
    await refundCredits({
      userId: monitor.clientId, taskId: monitor._id, amount: observation.costCredits,
      description: 'Failed e-commerce observation credits returned',
      idempotencyKey: `ecommerce-observation-refund:${observation._id}`, session
    });
  }
  monitor.lastRunAt = observation.completedAt;
  await maybeFinishMonitor(monitor, session);
  return observation;
};

export const settleEcommerceObservation = async ({ task, node, publicFetch, session, emitNotifications = true }) => {
  if (!task?.ecommerceObservationId) return null;
  const observation = await EcommerceObservation.findOne({
    _id: task.ecommerceObservationId, taskId: task._id,
    monitorId: task.ecommerceMonitorId, status: { $in: ['queued', 'running'] }
  }).session(session);
  const monitor = await EcommerceMonitor.findOne({ _id: task.ecommerceMonitorId, clientId: task.clientId }).session(session);
  if (!observation || !monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < observation.costCredits ||
    observation.costCredits !== task.ecommerceObservationCost || observation.currency !== monitor.currency ||
    task.targetUrl !== monitor.productUrl || task.targetRegion !== observation.region || task.serviceType !== 'PUBLIC_DATA_FETCH') {
    throw failRun('E-commerce observation binding or reserved budget is invalid', 409, 'ECOMMERCE_OBSERVATION_BINDING');
  }
  let parsed;
  try { parsed = parseObservation({ monitor, publicFetch }); }
  catch (error) {
    const category = classifyFailureCategory({ publicFetch, errorCategory: error.failureCategory, reason: error.message });
    return setFailedObservation({
      observation, monitor, reason: error.message, failureCategory: category, httpStatus: publicFetch?.httpStatus,
      latency: publicFetch?.totalTimeMs, responseSizeBytes: publicFetch?.responseSizeBytes, node, publicFetch,
      detectedCurrency: error.detectedCurrency || null, detectedPriceText: error.detectedPriceText || null, session
    });
  }

  const now = new Date();
  if (monitor.currencySource === 'pending') {
    const target = monitor.alertRules?.priceBelowMinorUnits;
    if (target != null) {
      monitor.alertRules.priceBelowMinorUnits = Math.round(target * 10 ** (parsed.currencyFractionDigits - monitor.currencyFractionDigits));
    }
    monitor.currency = parsed.currency;
    monitor.currencyFractionDigits = parsed.currencyFractionDigits;
    monitor.currencySource = 'detected';
    observation.currency = parsed.currency;
    observation.currencyFractionDigits = parsed.currencyFractionDigits;
  }
  if (parsed.detectedCurrency) monitor.lastDetectedCurrency = parsed.detectedCurrency;
  const previousPriceMinorUnits = monitor.currentPriceMinorUnits;
  const priceDirection = previousPriceMinorUnits == null ? 'initial'
    : parsed.priceMinorUnits > previousPriceMinorUnits ? 'increase'
      : parsed.priceMinorUnits < previousPriceMinorUnits ? 'decrease' : 'unchanged';
  const priceChangeBasisPoints = previousPriceMinorUnits == null ? null : percentageBasisPoints(previousPriceMinorUnits, parsed.priceMinorUnits);
  const prevStock = typeof monitor.stockAvailable === 'boolean'
    ? monitor.stockAvailable
    : (typeof monitor.previousStockAvailable === 'boolean' ? monitor.previousStockAvailable : null);
  const stockChanged = typeof prevStock === 'boolean' && typeof parsed.stockAvailable === 'boolean' && prevStock !== parsed.stockAvailable;
  const newDescHash = hashText(parsed.productDescription);
  const descriptionChanged = Boolean(
    (monitor.lastDescriptionHash && newDescHash && monitor.lastDescriptionHash !== newDescHash) ||
    (monitor.lastDescriptionHash && !newDescHash)
  );
  const promotionChanged = Boolean(
    monitor.completedRuns > 0 &&
    ((monitor.promotionText || null) !== (parsed.promotionText || null) ||
      (monitor.discountPercent ?? null) !== (parsed.discountPercent ?? null))
  );

  observation.status = 'observed';
  observation.priceMinorUnits = parsed.priceMinorUnits;
  observation.previousPriceMinorUnits = previousPriceMinorUnits;
  observation.originalPriceMinorUnits = parsed.originalPriceMinorUnits;
  observation.discountPercent = parsed.discountPercent;
  observation.promotionText = parsed.promotionText;
  observation.promotionChanged = promotionChanged;
  observation.priceDirection = priceDirection;
  observation.priceChangeBasisPoints = priceChangeBasisPoints;
  observation.stockAvailable = parsed.stockAvailable;
  observation.stockQuantity = parsed.stockQuantity;
  observation.detectedCurrency = parsed.detectedCurrency;
  observation.stockChanged = stockChanged;
  observation.extractedTitle = parsed.extractedTitle;
  observation.productImageUrl = parsed.productImageUrl;
  observation.productDescription = parsed.productDescription;
  observation.brand = parsed.brand;
  observation.model = parsed.model;
  observation.variant = parsed.variant;
  observation.seller = parsed.seller;
  observation.condition = parsed.condition || 'unknown';
  observation.identifiers = parsed.identifiers || null;
  observation.shippingMinorUnits = parsed.shippingMinorUnits;
  observation.totalDeliveredMinorUnits = parsed.totalDeliveredMinorUnits;
  observation.deliveryPricingStatus = parsed.deliveryPricingStatus || 'unknown';
  observation.sourceEvidence = parsed.sourceEvidence || null;
  observation.warrantyInfo = parsed.warrantyInfo;
  observation.deliveryInfo = parsed.deliveryInfo;
  observation.specifications = parsed.specifications;
  observation.descriptionChanged = descriptionChanged;
  observation.failureCategory = null;
  observation.httpStatus = parsed.httpStatus;
  observation.responseLatencyMs = parsed.responseLatencyMs;
  observation.responseSizeBytes = parsed.responseSizeBytes;
  observation.nodeRegion = (node?.egressVerified && node?.egressCountryName && node.egressCountryName !== 'Unknown')
    ? node.egressCountryName
    : (node?.region || publicFetch?.observedExitCountry || 'Cloud');
  observation.observedExitCountryCode = (node?.egressVerified && node?.egressCountryCode && node.egressCountryCode !== 'UNKNOWN')
    ? node.egressCountryCode
    : (publicFetch?.observedExitCountryCode || 'UNKNOWN');
  observation.observedConnectionClass = node?.egressConnectionClass && node.egressConnectionClass !== 'unknown'
    ? node.egressConnectionClass
    : (node?.externalVpnDetected ? 'vpn' : (node?.egressVerified ? 'direct' : (publicFetch?.observedConnectionClass || 'unknown')));
  observation.observedExternalVpn = Boolean(node?.externalVpnDetected);
  observation.completedAt = now;

  const { fired: triggeredAlerts, nextAlertedAt } = evaluateMonitorAlertRules({ monitor, observation, now });
  observation.triggeredAlerts = triggeredAlerts;
  // Device results are announced by the settlement service. Cloud results have no such step.
  observation.alertsPending = triggeredAlerts.length > 0 && !emitNotifications && !node;
  await observation.save({ session });

  monitor.previousPriceMinorUnits = previousPriceMinorUnits;
  monitor.currentPriceMinorUnits = parsed.priceMinorUnits;
  monitor.originalPriceMinorUnits = parsed.originalPriceMinorUnits;
  monitor.discountPercent = parsed.discountPercent;
  monitor.promotionText = parsed.promotionText;
  monitor.priceDirection = priceDirection;
  monitor.priceChangeBasisPoints = priceChangeBasisPoints;
  if (monitor.lowestObservedPriceMinorUnits == null || parsed.priceMinorUnits < monitor.lowestObservedPriceMinorUnits) {
    monitor.lowestObservedPriceMinorUnits = parsed.priceMinorUnits;
    monitor.lowestObservedAt = now;
  }
  if (monitor.highestObservedPriceMinorUnits == null || parsed.priceMinorUnits > monitor.highestObservedPriceMinorUnits) {
    monitor.highestObservedPriceMinorUnits = parsed.priceMinorUnits;
  }
  if (typeof monitor.stockAvailable === 'boolean') monitor.previousStockAvailable = monitor.stockAvailable;
  monitor.stockAvailable = parsed.stockAvailable;
  monitor.stockQuantity = parsed.stockQuantity;
  if (parsed.extractedTitle) monitor.extractedTitle = parsed.extractedTitle;
  if (parsed.productImageUrl) monitor.productImageUrl = parsed.productImageUrl;
  if (parsed.brand) monitor.brand = parsed.brand;
  if (parsed.model) monitor.model = parsed.model;
  if (parsed.variant) monitor.variant = parsed.variant;
  if (parsed.seller) monitor.seller = parsed.seller;
  if (parsed.condition && parsed.condition !== 'unknown') monitor.condition = parsed.condition;
  if (parsed.identifiers) {
    monitor.identifiers = {
      ...(monitor.identifiers?.toObject ? monitor.identifiers.toObject() : (monitor.identifiers || {})),
      ...Object.fromEntries(Object.entries(parsed.identifiers).filter(([, v]) => Boolean(v))),
    };
  }
  if (parsed.shippingMinorUnits != null) {
    monitor.shippingMinorUnits = parsed.shippingMinorUnits;
    monitor.totalDeliveredMinorUnits = parsed.totalDeliveredMinorUnits;
    monitor.deliveryPricingStatus = parsed.deliveryPricingStatus;
  } else {
    monitor.shippingMinorUnits = null;
    monitor.totalDeliveredMinorUnits = null;
    monitor.deliveryPricingStatus = parsed.deliveryPricingStatus || 'listed_only';
  }
  monitor.productKey = buildCanonicalProductKey({
    productGroupName: monitor.productGroupName,
    productName: monitor.extractedTitle || monitor.productName,
    brand: monitor.brand,
    model: monitor.model,
    variant: monitor.variant,
    condition: monitor.condition,
    identifiers: monitor.identifiers,
  });
  if (parsed.warrantyInfo) monitor.warrantyInfo = parsed.warrantyInfo;
  if (parsed.deliveryInfo) monitor.deliveryInfo = parsed.deliveryInfo;
  if (parsed.specifications) monitor.specifications = parsed.specifications;
  if (parsed.productDescription) {
    monitor.productDescription = parsed.productDescription;
    monitor.lastDescriptionHash = newDescHash;
  } else if (descriptionChanged) {
    monitor.productDescription = null;
    monitor.lastDescriptionHash = null;
  }
  monitor.descriptionChanged = descriptionChanged;
  monitor.lastFailureCategory = null;
  monitor.lastErrorReason = null;
  monitor.lastObservedAt = observation.completedAt;
  monitor.lastAlertedAt = nextAlertedAt;
  monitor.inFlightRuns -= 1;
  monitor.inFlightCredits -= observation.costCredits;
  monitor.completedRuns += 1;
  monitor.spentCredits += observation.costCredits;
  monitor.lastRunAt = observation.completedAt;

  // Evaluate canonical match state against earliest reference monitor in same project + group
  if (monitor.projectId && !monitor.matchReviewedByClient) {
    const refMonitor = await EcommerceMonitor.findOne({
      projectId: monitor.projectId,
      clientId: monitor.clientId,
      deletedAt: null,
      productGroupName: monitor.productGroupName || monitor.productName,
    }).sort({ createdAt: 1 }).session(session);
    if (refMonitor && String(refMonitor._id) !== String(monitor._id)) {
      const m = evaluateListingMatch(refMonitor, monitor);
      monitor.matchStatus = m.matchStatus;
      monitor.matchConfidence = m.confidence;
      monitor.matchReason = m.reason;
      monitor.matchEvidence = m.evidence;
    } else if (refMonitor) {
      monitor.matchStatus = 'verified';
      monitor.matchConfidence = null;
      monitor.matchReason = REFERENCE_LISTING_REASON;
    }
  }

  await maybeFinishMonitor(monitor, session);

  if (emitNotifications) {
    for (const event of buildEcommerceAlertEvents({ monitor, observation })) {
      await notifyOnce(event, session).catch(() => { });
    }
  }
  return observation;
};

/**
 * "auto" monitors prefer a device in the chosen country. When none takes the check in time, the same
 * observation moves to a new cloud task instead of failing: its reserved credits stay reserved, and
 * the result is labelled "Cloud". Monitors set to "node" never move.
 */
const moveObservationToCloud = async ({ task, observation, monitor, reason, session }) => {
  if (!/^pending_allocation_timeout\b/.test(String(reason || ''))) return false;
  if ((monitor.executionMode || 'auto') !== 'auto' || monitor.status !== 'active') return false;
  if (observation.cloudFallbackAt || task.executionSource === 'cloud') return false;
  if (!getServiceCapabilityRegistry()[ECOMMERCE_MONITOR]?.supportedModes?.includes('cloud')) return false;
  const [replacement] = await TestingTask.create([{
    clientId: monitor.clientId, targetUrl: monitor.productUrl, method: 'GET', serviceType: 'PUBLIC_DATA_FETCH',
    targetRegion: 'Cloud', executionSource: 'cloud', requestedExecutionMode: 'auto', executionLimit: 1,
    estimatedCost: observation.costCredits, pricingSnapshot: monitor.pricingSnapshot, status: 'pending',
    ecommerceMonitorId: monitor._id, ecommerceObservationId: observation._id, ecommerceObservationCost: observation.costCredits,
  }], { session });
  observation.taskId = replacement._id;
  observation.region = 'Cloud';
  observation.executionSource = 'cloud';
  observation.cloudFallbackAt = new Date();
  observation.status = 'queued';
  observation.startedAt = null;
  await observation.save({ session });
  // The scheduler enqueues every queued observation whose task is still pending.
  return true;
};

export const failEcommerceObservation = async ({ task, reason, session, emitNotifications = true }) => {
  if (!task?.ecommerceObservationId) return false;
  const observation = await EcommerceObservation.findOne({
    _id: task.ecommerceObservationId, taskId: task._id,
    monitorId: task.ecommerceMonitorId, status: { $in: ['queued', 'running'] }
  }).session(session);
  if (!observation) return false;
  const monitor = await EcommerceMonitor.findById(observation.monitorId).session(session);
  if (!monitor || monitor.inFlightRuns < 1 || monitor.inFlightCredits < observation.costCredits) return false;
  if (await moveObservationToCloud({ task, observation, monitor, reason, session })) return true;
  const failure = describeMonitorFailure({ failureCategory: 'network_error', errorReason: reason });
  const httpStatus = Number(/\bHTTP (\d{3})\b/.exec(String(reason || ''))?.[1]) || null;
  await setFailedObservation({ observation, monitor, reason, failureCategory: failure.code, httpStatus, session });
  if (emitNotifications) {
    const emailPrefDisabled = monitor?.alertPreferences?.emailEnabled === false;
    await notifyOnce({
      userId: monitor.clientId,
      eventKey: `ecommerce_monitor:${monitor._id}:failed:${observation._id}`,
      type: 'monitor_error',
      title: 'E-Commerce Check Failed',
      relatedType: 'ecommerce_monitor',
      relatedId: monitor._id,
      message: `${monitor.extractedTitle || monitor.productName}: ${failure.message} ${failure.suggestedAction}`,
      ...(emailPrefDisabled ? { skipEmail: true } : {}),
    }, session).catch(() => { });
  }
  return true;
};

/**
 * Safely fails orphaned queued/running e-commerce observations stalled past staleMinutes
 * so inFlightRuns and reserved inFlightCredits release cleanly after backend restarts.
 */
export const recoverStaleEcommerceObservations = async (now = new Date(), staleMinutes = 10) => {
  const cutoff = new Date(new Date(now).getTime() - Math.max(2, staleMinutes) * 60_000);
  const staleObs = await EcommerceObservation.find({
    status: { $in: ['queued', 'running'] },
    scheduledAt: { $lte: cutoff },
  }).sort({ scheduledAt: 1 }).limit(50);
  let recovered = 0;
  for (const obs of staleObs) {
    try {
      const task = await TestingTask.findById(obs.taskId);
      if (!task || ['settled', 'completed'].includes(task.status)) continue;
      if (obs.cloudFallbackAt && new Date(obs.cloudFallbackAt) > cutoff) continue;
      const reason = 'Scheduled observation timed out or stalled during node allocation / backend restart recovery';
      await runTransaction(async (session) => {
        const done = await failEcommerceObservation({ task, reason, session, emitNotifications: false });
        if (done && ['pending', 'assigned', 'running'].includes(task.status)) {
          task.status = 'failed';
          await task.save({ session });
        }
      });
      recovered += 1;
    } catch {
      // Ignore concurrent resolution race
    }
  }
  return recovered;
};

export const pauseEcommerceMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureEcommerceMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await EcommerceMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'active') return { monitor: publicMonitor(monitor), paused: false };
  monitor.status = 'paused';
  monitor.pausedAt = now;
  monitor.nextRunAt = null;
  await monitor.save();
  return { monitor: publicMonitor(monitor), paused: true };
};

export const resumeEcommerceMonitor = async ({ monitorId, clientId, adminOverride = false, now = new Date() }) => {
  if (!adminOverride) ensureEcommerceMonitorEnabled();
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await EcommerceMonitor.findOne(filter);
  if (!monitor) return null;
  if (monitor.status !== 'paused') return { monitor: publicMonitor(monitor), resumed: false };
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw failRun('Monitor has no remaining runs or budget to resume', 409, 'MONITOR_EXHAUSTED');
  }
  monitor.status = 'active';
  monitor.pausedAt = null;
  monitor.nextRunAt = now;
  await monitor.save();
  return { monitor: publicMonitor(monitor), resumed: true };
};

export const cancelEcommerceMonitor = async ({ monitorId, clientId, adminOverride = false }) => runTransaction(async session => {
  const filter = adminOverride ? { _id: monitorId } : { _id: monitorId, clientId };
  const monitor = await EcommerceMonitor.findOne(filter).session(session);
  if (!monitor) return null;
  if (!['active', 'paused'].includes(monitor.status)) return { monitor: publicMonitor(monitor), cancelled: false };
  monitor.status = 'cancelled'; monitor.nextRunAt = null; monitor.terminalAt = new Date();
  const queued = await EcommerceObservation.find({ monitorId, status: 'queued' }).session(session);
  for (const observation of queued) {
    const task = await TestingTask.findOne({ _id: observation.taskId, status: 'pending' }).session(session);
    if (!task) continue;
    task.status = 'cancelled'; await task.save({ session });
    observation.status = 'cancelled'; observation.errorReason = 'Monitor cancelled before dispatch'; observation.completedAt = new Date();
    await observation.save({ session });
    monitor.inFlightRuns = Math.max(0, monitor.inFlightRuns - 1);
    monitor.inFlightCredits = Math.max(0, monitor.inFlightCredits - observation.costCredits);
    monitor.availableCredits += observation.costCredits;
  }
  if (monitor.inFlightRuns === 0 && monitor.availableCredits > 0) await refundAvailableCredits(monitor, session, { keySuffix: 'cancel' });
  else await monitor.save({ session });
  return { monitor: publicMonitor(monitor), cancelled: true };
});

const observationSummary = observations => {
  const valid = observations.filter(item => item.status === 'observed');
  const failures = observations.filter(item => item.status === 'failed');
  const stockKnown = valid.filter(item => typeof item.stockAvailable === 'boolean');
  const trends = new Map();
  for (const observation of [...valid].sort((a, b) => new Date(a.completedAt || a.scheduledAt) - new Date(b.completedAt || b.scheduledAt))) {
    const date = new Date(observation.completedAt || observation.scheduledAt).toISOString().slice(0, 10);
    const item = trends.get(date) || { date, observations: 0, priceMinorUnits: null, stockAvailable: null };
    item.observations += 1;
    item.priceMinorUnits = observation.priceMinorUnits;
    item.stockAvailable = observation.stockAvailable;
    trends.set(date, item);
  }
  return {
    totalObservations: observations.length,
    completedObservations: valid.length,
    failedObservations: failures.length,
    priceIncreases: valid.filter(item => item.priceDirection === 'increase').length,
    priceDecreases: valid.filter(item => item.priceDirection === 'decrease').length,
    unchangedPrices: valid.filter(item => item.priceDirection === 'unchanged').length,
    availabilitySamples: stockKnown.length,
    inStockObservations: stockKnown.filter(item => item.stockAvailable).length,
    outOfStockObservations: stockKnown.filter(item => !item.stockAvailable).length,
    priceHistory: valid.slice().sort((a, b) => a.sequence - b.sequence).map(item => ({
      sequence: item.sequence, at: item.completedAt, region: item.region,
      priceMinorUnits: item.priceMinorUnits, price: minorUnitsToDecimal(item.priceMinorUnits, item.currencyFractionDigits),
      currency: item.currency, direction: item.priceDirection, priceChangePercent: percentFromBasisPoints(item.priceChangeBasisPoints),
      stockAvailable: item.stockAvailable
    })),
    availabilityHistory: valid.filter(item => typeof item.stockAvailable === 'boolean').sort((a, b) => a.sequence - b.sequence).map(item => ({
      sequence: item.sequence,
      at: item.completedAt, region: item.region, stockAvailable: item.stockAvailable
    })),
    daily: [...trends.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
};

const SELLER_HISTORY_LIMIT = 200;

/** Stored checks of every comparable seller of one product, oldest first. */
const pageOf = monitor => String(monitor.productUrl).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '').toLowerCase();

/** A page can be watched twice, for example after a monitor has ended. The one with the newest price speaks for it. */
const newestPerPage = (monitors, keepId = null) => {
  const age = item => (String(item._id) === String(keepId) ? Infinity : new Date(item.lastObservedAt || 0).getTime());
  const chosen = new Map();
  for (const item of monitors) if (!chosen.has(pageOf(item)) || age(item) > age(chosen.get(pageOf(item)))) chosen.set(pageOf(item), item);
  return monitors.filter(item => chosen.get(pageOf(item)) === item);
};

const sellerPriceHistory = async group => {
  const listings = (group?.listings || []).filter(listing => listing.match.status !== 'different').slice(0, 8);
  return Promise.all(listings.map(async listing => {
    const rows = await EcommerceObservation.find({ monitorId: listing.monitorId, status: { $in: ['observed', 'failed'] } })
      .select('sequence status completedAt currency currencyFractionDigits priceMinorUnits previousPriceMinorUnits priceDirection priceChangeBasisPoints stockAvailable stockChanged promotionChanged promotionText descriptionChanged triggeredAlerts')
      .sort({ sequence: -1 }).limit(SELLER_HISTORY_LIMIT).lean();
    return {
      monitorId: listing.monitorId,
      seller: listing.seller,
      observations: rows.reverse().map(({ _id, priceChangeBasisPoints, ...row }) => ({ ...row, priceChangePercent: percentFromBasisPoints(priceChangeBasisPoints) })),
    };
  }));
};

export const getEcommerceMonitor = async ({ monitorId, clientId, historyLimit = 25 }) => {
  const monitor = await EcommerceMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  const all = await EcommerceObservation.find({ monitorId }).sort({ sequence: -1 }).limit(ECOMMERCE_MONITOR_LIMITS.maxHistory).lean();
  const limit = Math.min(ECOMMERCE_MONITOR_LIMITS.maxHistory, Math.max(1, Number(historyLimit) || 25));
  const chronological = all.slice(0, limit).reverse().map(item => safeHistoryObservation(item, monitor.currencyFractionDigits));
  let siblingComparisons = [];
  // The same product at another shop counts, in whichever project the client saved it.
  const monitors = await EcommerceMonitor.find({ clientId, deletedAt: null }).sort({ createdAt: 1 }).lean();
  const named = withSharedProductNames(monitors);
  const product = named.find(item => String(item._id) === String(monitor._id))?.productGroupName;
  const siblings = newestPerPage(named.filter(item => item.productGroupName === product), monitor._id);
  if (siblings.length > 0) {
    siblingComparisons = buildPriceComparisonGroups(siblings, { excludeStale: true });
  }
  // The group with this listing first, so the page never compares it with another variant's sellers.
  const ownGroup = siblingComparisons.find(group => group.listings.some(listing => listing.monitorId === String(monitor._id)));
  if (ownGroup) siblingComparisons = [ownGroup, ...siblingComparisons.filter(group => group !== ownGroup)];
  const sellerHistory = await sellerPriceHistory(ownGroup);
  const latestObserved = all.find(item => item.status === 'observed');
  const monPayload = publicMonitor(monitor);
  monPayload.stockWarning = latestObserved?.sourceEvidence?.stockWarning || null;
  monPayload.latestPriceSource = latestObserved?.sourceEvidence?.priceSource || null;
  monPayload.latestStockSource = latestObserved?.sourceEvidence?.stockSource || null;
  return {
    monitor: monPayload,
    summary: observationSummary(all),
    observations: chronological,
    comparisons: siblingComparisons,
    sellerHistory,
  };
};

const SPARKLINE_DAYS = 14;
const SPARKLINE_POINTS = 60;

/** Real observations of the last 14 days. A failed or sold-out check is a gap (null), never a price. */
const ecommerceActivity = async (monitorIds, now = new Date()) => {
  const since = new Date(now.getTime() - SPARKLINE_DAYS * 24 * 60 * 60_000);
  const dayAgo = now.getTime() - 24 * 60 * 60_000;
  const result = new Map(monitorIds.map(id => [String(id), { priceTrend: [], priceChanges24h: 0, lastChange: null }]));
  const observations = await EcommerceObservation.find({ monitorId: { $in: monitorIds }, completedAt: { $gte: since }, status: { $in: ['observed', 'failed'] } })
    .select('monitorId sequence status completedAt priceMinorUnits previousPriceMinorUnits priceDirection priceChangeBasisPoints stockAvailable stockChanged promotionChanged promotionText')
    .sort({ sequence: 1 }).lean();
  for (const item of observations) {
    const entry = result.get(String(item.monitorId));
    const observed = item.status === 'observed';
    entry.priceTrend.push({ at: item.completedAt, priceMinorUnits: observed && item.stockAvailable !== false ? item.priceMinorUnits : null });
    if (!observed) continue;
    const priceMoved = ['increase', 'decrease'].includes(item.priceDirection);
    if (priceMoved && new Date(item.completedAt).getTime() >= dayAgo) entry.priceChanges24h += 1;
    if (priceMoved) {
      entry.lastChange = {
        kind: item.priceDirection === 'decrease' ? 'price_down' : 'price_up', at: item.completedAt,
        percent: percentFromBasisPoints(item.priceChangeBasisPoints), previousPriceMinorUnits: item.previousPriceMinorUnits,
      };
    } else if (item.stockChanged) entry.lastChange = { kind: item.stockAvailable ? 'restocked' : 'out_of_stock', at: item.completedAt };
    else if (item.promotionChanged) entry.lastChange = { kind: item.promotionText ? 'promotion_started' : 'promotion_ended', at: item.completedAt };
  }
  for (const entry of result.values()) entry.priceTrend = entry.priceTrend.slice(-SPARKLINE_POINTS);
  return result;
};

/** Place of each listing among comparable sellers of the same product. */
const ecommercePositions = monitors => {
  const positions = new Map();
  // Oldest first: the first listing of a product is its reference, as on the detail page.
  for (const group of buildPriceComparisonGroups(newestPerPage([...monitors].reverse()), { excludeStale: true })) {
    const priceOf = listing => (group.comparisonBasis === 'delivered_total' ? listing.deliveredPriceMinorUnits : listing.listedPriceMinorUnits);
    const comparable = group.listings.filter(listing => listing.match.status !== 'different' && !listing.isStale && listing.stockAvailable !== false && priceOf(listing) != null);
    if (comparable.length < 2) continue;
    const prices = comparable.map(priceOf);
    const [low, high] = [Math.min(...prices), Math.max(...prices)];
    const cheapest = comparable.find(listing => priceOf(listing) === low);
    for (const listing of comparable) {
      const price = priceOf(listing);
      positions.set(listing.monitorId, {
        rank: prices.filter(value => value < price).length + 1,
        total: comparable.length,
        place: price === low ? 'cheapest' : price === high ? 'most_expensive' : 'mid',
        cheapestSeller: cheapest.seller,
        cheapestPriceMinorUnits: low,
        gapMinorUnits: price - low,
        gapPercent: low > 0 ? Number((((price - low) / low) * 100).toFixed(1)) : null,
        basis: group.comparisonBasis,
      });
    }
  }
  return positions;
};

export const listEcommerceMonitors = async ({ clientId, projectId = null, limit = 100 }) => {
  const query = { clientId, deletedAt: null };
  if (projectId) query.projectId = projectId;
  const monitors = await EcommerceMonitor.find(query).sort({ createdAt: -1 }).limit(Math.min(500, Math.max(1, Number(limit) || 100))).lean();
  const named = withSharedProductNames(monitors);
  const [activity, positions] = [await ecommerceActivity(monitors.map(monitor => monitor._id)), ecommercePositions(named)];
  return monitors.map((monitor, index) => ({
    ...publicMonitor(monitor),
    // Monitors with the same product name show the same product, whatever project they are in.
    sharedProductName: named[index].productGroupName,
    page: pageOf(monitor),
    activity: activity.get(String(monitor._id)),
    position: positions.get(String(monitor._id)) || null,
  }));
};

export const getEcommerceHistory = async ({ monitorId, clientId, limit = 100, beforeSequence }) => {
  const monitor = await EcommerceMonitor.findOne({ _id: monitorId, clientId, deletedAt: null }).select('_id currencyFractionDigits').lean();
  if (!monitor) return null;
  const count = Math.min(ECOMMERCE_MONITOR_LIMITS.maxHistory, Math.max(1, Number(limit) || 100));
  const query = { monitorId };
  if (beforeSequence != null) {
    if (!/^\d+$/.test(String(beforeSequence)) || Number(beforeSequence) < 1) throw failRun('beforeSequence must be a positive sequence number');
    query.sequence = { $lt: Number(beforeSequence) };
  }
  const rows = await EcommerceObservation.find(query).sort({ sequence: -1 }).limit(count).lean();
  const observations = rows.reverse().map(item => safeHistoryObservation(item, monitor.currencyFractionDigits));
  return {
    monitorId: String(monitor._id), observations,
    nextBeforeSequence: rows.length === count ? rows[0]?.sequence ?? null : null
  };
};

export const createEcommerceProject = async ({ clientId, input }) => {
  ensureEcommerceMonitorEnabled();
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 120) throw failRun('Project name must contain 1 to 120 characters');
  const description = typeof input?.description === 'string' && input.description.trim()
    ? input.description.trim().slice(0, 1000)
    : null;
  const targetRegion = input?.targetRegion ? resolveTargetRegion(input.targetRegion) : 'Pakistan';
  // null means "same as the page": each monitor in the project adopts the currency its page shows.
  const currency = resolveChosenCurrency(input?.currency);
  const intervalMinutes = input?.intervalMinutes != null ? Number(input.intervalMinutes) : 60;
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < ECOMMERCE_MONITOR_LIMITS.minIntervalMinutes || intervalMinutes > ECOMMERCE_MONITOR_LIMITS.maxIntervalMinutes) {
    throw failRun(`Default interval must be between ${ECOMMERCE_MONITOR_LIMITS.minIntervalMinutes} and ${ECOMMERCE_MONITOR_LIMITS.maxIntervalMinutes} minutes`);
  }
  const maxRunsPerMonitor = input?.maxRunsPerMonitor != null ? Number(input.maxRunsPerMonitor) : 24;
  if (!Number.isInteger(maxRunsPerMonitor) || maxRunsPerMonitor < 1 || maxRunsPerMonitor > ECOMMERCE_MONITOR_LIMITS.maxRuns) {
    throw failRun(`Default max runs must be between 1 and ${ECOMMERCE_MONITOR_LIMITS.maxRuns}`);
  }
  const maxCreditBudget = input?.maxCreditBudget != null ? Number(input.maxCreditBudget) : 0;
  if (!Number.isInteger(maxCreditBudget) || maxCreditBudget < 0 || maxCreditBudget > 500000) {
    throw failRun('Project credit limit must be between 0 and 500000');
  }
  const defaultAlertRules = normalizeAlertRules(input?.defaultAlertRules, currency || 'USD');
  const [project] = await EcommerceProject.create([{
    clientId,
    name,
    description,
    targetRegion,
    currency,
    intervalMinutes,
    maxRunsPerMonitor,
    maxCreditBudget,
    defaultAlertRules,
  }]);
  return project.toObject();
};

export const listEcommerceProjects = async ({ clientId, includeArchived = false, limit = 50 }) => {
  const filter = { clientId };
  if (!includeArchived) filter.deletedAt = null;
  const projects = await EcommerceProject.find(filter)
    .sort({ updatedAt: -1 })
    .limit(Math.min(100, Math.max(1, Number(limit) || 50)))
    .lean();
  if (projects.length === 0) return [];
  const projectIds = projects.map(p => p._id);
  const monitors = await EcommerceMonitor.find({ clientId, projectId: { $in: projectIds }, deletedAt: null })
    .select('projectId productGroupName productName status priceDirection currentPriceMinorUnits lastObservedAt updatedAt')
    .lean();

  const grouped = new Map();
  for (const m of monitors) {
    const k = String(m.projectId);
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k).push(m);
  }
  return projects.map(p => {
    const list = grouped.get(String(p._id)) || [];
    const distinctProducts = new Set(list.map(item => String(item.productGroupName || item.productName || '').toLowerCase())).size;
    const recentChanges = list.filter(item => ['increase', 'decrease'].includes(item.priceDirection)).length;
    const observedDates = list.map(item => item.lastObservedAt ? new Date(item.lastObservedAt).getTime() : 0).filter(Boolean);
    return {
      ...p,
      summary: {
        trackedProducts: distinctProducts,
        monitoredListings: list.length,
        activeListings: list.filter(item => item.status === 'active').length,
        recentPriceChanges: recentChanges,
        lastSuccessfulCheck: observedDates.length > 0 ? new Date(Math.max(...observedDates)) : null,
      },
    };
  });
};

export const getEcommerceProjectDetails = async ({ projectId, clientId, excludeStale = true }) => {
  const project = await EcommerceProject.findOne({ _id: projectId, clientId, deletedAt: null }).lean();
  if (!project) return null;
  const rawMonitors = await EcommerceMonitor.find({ projectId: project._id, clientId, deletedAt: null })
    .sort({ productGroupName: 1, createdAt: 1 })
    .lean();
  const monitors = rawMonitors.map(publicMonitor);
  const comparisons = buildPriceComparisonGroups(rawMonitors, { excludeStale });
  const observedDates = rawMonitors.map(m => m.lastObservedAt ? new Date(m.lastObservedAt).getTime() : 0).filter(Boolean);
  return {
    project,
    monitors,
    comparisons,
    summary: {
      trackedProducts: comparisons.length,
      monitoredListings: monitors.length,
      activeListings: monitors.filter(m => m.status === 'active').length,
      pausedListings: monitors.filter(m => m.status === 'paused').length,
      recentPriceChanges: monitors.filter(m => ['increase', 'decrease'].includes(m.priceDirection)).length,
      lastSuccessfulCheck: observedDates.length > 0 ? new Date(Math.max(...observedDates)) : null,
    },
  };
};

export const updateEcommerceProject = async ({ projectId, clientId, patch }) => {
  ensureEcommerceMonitorEnabled();
  const project = await EcommerceProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) return null;
  if (typeof patch?.name === 'string' && patch.name.trim()) project.name = patch.name.trim().slice(0, 120);
  if (patch?.description !== undefined) project.description = patch.description ? String(patch.description).trim().slice(0, 1000) : null;
  if (patch?.status && ['active', 'paused'].includes(patch.status)) project.status = patch.status;
  if (patch?.intervalMinutes != null) {
    const iv = Number(patch.intervalMinutes);
    if (!Number.isInteger(iv) || iv < ECOMMERCE_MONITOR_LIMITS.minIntervalMinutes || iv > ECOMMERCE_MONITOR_LIMITS.maxIntervalMinutes) {
      throw failRun('Invalid monitoring interval');
    }
    project.intervalMinutes = iv;
  }
  await project.save();
  return project.toObject();
};

export const archiveEcommerceProject = async ({ projectId, clientId }) => {
  const project = await EcommerceProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) return null;
  const now = new Date();
  project.status = 'archived';
  project.deletedAt = now;
  await project.save();
  // Pause any still-active monitors without erasing historical observations.
  await EcommerceMonitor.updateMany(
    { projectId: project._id, clientId, status: 'active' },
    { $set: { status: 'paused', pausedAt: now, nextRunAt: null } }
  );
  return { projectId: String(project._id), archived: true };
};

export const softDeleteEcommerceMonitor = async ({ monitorId, clientId }) => {
  const cancelRes = await cancelEcommerceMonitor({ monitorId, clientId });
  if (!cancelRes) return null;
  await EcommerceMonitor.updateOne({ _id: monitorId, clientId }, { $set: { deletedAt: new Date() } });
  return { monitorId: String(monitorId), removed: true, historyPreserved: true };
};

export const updateMonitorAlertRules = async ({ monitorId, clientId, alertRules }) => {
  ensureEcommerceMonitorEnabled();
  const monitor = await EcommerceMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  monitor.alertRules = normalizeAlertRules(alertRules, monitor.currency);
  await monitor.save();
  return publicMonitor(monitor);
};

export const updateMonitorMatchReview = async ({ monitorId, clientId, matchStatus, productGroupName = null, condition = null, variant = null }) => {
  ensureEcommerceMonitorEnabled();
  if (!MATCH_STATUS_VALUES.includes(matchStatus)) {
    throw failRun(`matchStatus must be one of: ${MATCH_STATUS_VALUES.join(', ')}`);
  }
  const monitor = await EcommerceMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  monitor.matchStatus = matchStatus;
  monitor.matchReviewedByClient = true;
  monitor.matchReason = `Reviewed by client (${matchStatus})`;
  if (typeof productGroupName === 'string' && productGroupName.trim()) {
    monitor.productGroupName = productGroupName.trim().slice(0, 120);
  }
  if (condition) {
    monitor.condition = normalizeCondition(condition);
  }
  if (typeof variant === 'string') {
    monitor.variant = variant.trim().slice(0, 160) || null;
  }
  monitor.productKey = buildCanonicalProductKey({
    productGroupName: monitor.productGroupName,
    productName: monitor.extractedTitle || monitor.productName,
    brand: monitor.brand,
    model: monitor.model,
    variant: monitor.variant,
    condition: monitor.condition,
    identifiers: monitor.identifiers,
  });
  await monitor.save();
  return publicMonitor(monitor);
};

export const triggerEcommerceMonitorCheckNow = async ({ monitorId, clientId }) => {
  ensureEcommerceMonitorEnabled();
  if (!isEcommerceMonitorExecutable()) throw failRun('Distributed e-commerce execution is currently disabled', 503, 'EXECUTION_UNAVAILABLE');
  const now = new Date();
  const monitor = await EcommerceMonitor.findOne({ _id: monitorId, clientId, deletedAt: null });
  if (!monitor) return null;
  if (monitor.status !== 'active') throw failRun('Only active monitors can execute checks. Resume monitor first.', 409, 'MONITOR_NOT_ACTIVE');
  if (monitor.inFlightRuns > 0) return { queued: false, alreadyRunning: true, monitor: publicMonitor(monitor) };
  if (monitor.scheduledRuns >= monitor.maxRuns || monitor.availableCredits < monitor.perRunCredits) {
    throw failRun('Monitor has insufficient remaining budget or runs', 409, 'MONITOR_EXHAUSTED');
  }
  await resolveExecutionRegionAndSource({
    targetRegion: monitor.targetRegion,
    executionMode: monitor.executionMode || 'auto',
    serviceType: ECOMMERCE_MONITOR,
  });
  await EcommerceMonitor.updateOne({ _id: monitor._id, inFlightRuns: 0 }, { $set: { nextRunAt: now } });
  const scheduled = await scheduleNextEcommerceObservation(monitor._id, now);
  if (!scheduled?.task) return { queued: false, alreadyRunning: true, monitor: publicMonitor(monitor) };
  await enqueueTask(scheduled.task).catch(() => { });
  const updated = await EcommerceMonitor.findById(monitor._id);
  return { queued: true, taskId: String(scheduled.task._id), observationId: String(scheduled.observation._id), monitor: publicMonitor(updated) };
};

export const triggerProjectCheckNow = async ({ projectId, clientId }) => {
  ensureEcommerceMonitorEnabled();
  const project = await EcommerceProject.findOne({ _id: projectId, clientId, deletedAt: null }).lean();
  if (!project) return null;
  const monitors = await EcommerceMonitor.find({ projectId: project._id, clientId, deletedAt: null, status: 'active' })
    .sort({ websiteDomain: 1, nextRunAt: 1 })
    .limit(25)
    .lean();
  const triggered = [];
  const skipped = [];
  for (const m of monitors) {
    try {
      const res = await triggerEcommerceMonitorCheckNow({ monitorId: m._id, clientId });
      if (res?.queued) triggered.push({ monitorId: String(m._id), taskId: res.taskId });
      else skipped.push({ monitorId: String(m._id), reason: res?.alreadyRunning ? 'in_flight' : 'not_due' });
    } catch (err) {
      skipped.push({ monitorId: String(m._id), reason: err.message });
    }
  }
  return { projectId: String(project._id), triggeredCount: triggered.length, triggered, skipped };
};

export const discoverProductListings = discoverCandidateListingsForClient;

const csvSafe = (value) => {
  const raw = value == null ? '' : String(value).replace(/\r?\n/g, ' ');
  const protectedVal = /^[\s\u0000-\u001F]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${protectedVal.replace(/"/g, '""')}"`;
};

const escHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export const buildEcommerceExport = async ({ clientId, projectId = null, monitorId = null, format = 'json' }) => {
  const fmt = String(format || 'json').toLowerCase();
  if (!['json', 'csv', 'html', 'pdf'].includes(fmt)) {
    throw failRun('Export format must be json, csv, html, or pdf');
  }

  let title = 'NetShare E-Commerce Intelligence Report';
  let monitors = [];
  let comparisons = [];
  let observations = [];
  let project = null;

  if (projectId) {
    const details = await getEcommerceProjectDetails({ projectId, clientId, excludeStale: true });
    if (!details) return null;
    project = details.project;
    title = `${details.project.name} — E-Commerce Comparison Report`;
    monitors = details.monitors;
    comparisons = details.comparisons;
    const monitorIds = monitors.map(m => m._id);
    if (monitorIds.length > 0) {
      observations = await EcommerceObservation.find({ monitorId: { $in: monitorIds } })
        .sort({ completedAt: -1, scheduledAt: -1 })
        .limit(200)
        .lean();
    }
  } else if (monitorId) {
    const detail = await getEcommerceMonitor({ monitorId, clientId, historyLimit: 100 });
    if (!detail) return null;
    title = `${detail.monitor.extractedTitle || detail.monitor.productName} — Price History Report`;
    monitors = [detail.monitor];
    comparisons = detail.comparisons?.length ? detail.comparisons : buildPriceComparisonGroups([detail.monitor], { excludeStale: true });
    observations = detail.observations;
  } else {
    monitors = await listEcommerceMonitors({ clientId, limit: 100 });
    comparisons = buildPriceComparisonGroups(monitors, { excludeStale: true });
  }

  const generatedAt = new Date().toISOString();
  const payload = {
    schemaVersion: 'netshare.ecommerce.export.v1',
    generatedAt,
    title,
    project,
    comparisons,
    monitors,
    recentObservations: observations.slice(0, 100),
    scopeDisclaimer: 'Comparisons cover only successfully monitored seller listings on matching currency, variant, and condition.',
  };

  if (fmt === 'json') {
    const buf = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    return { buffer: buf, contentType: 'application/json; charset=utf-8', filename: 'netshare-ecommerce-report.json' };
  }

  if (fmt === 'csv') {
    const headers = [
      'Product Group', 'Monitor Name', 'Seller', 'Domain', 'URL', 'Match Status', 'Condition', 'Variant',
      'Currency', 'Listed Price', 'Shipping Price', 'Total Delivered Price', 'Delivery Status',
      'Stock Available', 'Lowest Historical', 'Stale', 'Last Observed At',
    ];
    const lines = [headers.map(csvSafe).join(',')];
    for (const grp of comparisons) {
      for (const l of grp.listings) {
        lines.push([
          grp.productGroupName,
          l.productName,
          l.seller,
          l.websiteDomain,
          l.productUrl,
          l.matchStatus,
          l.condition,
          l.variant || '',
          l.currency,
          minorUnitsToDecimal(l.listedPriceMinorUnits, l.currencyFractionDigits) ?? '',
          minorUnitsToDecimal(l.shippingMinorUnits, l.currencyFractionDigits) ?? '',
          minorUnitsToDecimal(l.deliveredPriceMinorUnits, l.currencyFractionDigits) ?? '',
          l.deliveryPricingStatus,
          typeof l.stockAvailable === 'boolean' ? (l.stockAvailable ? 'In Stock' : 'Out of Stock') : 'Unverified',
          minorUnitsToDecimal(l.lowestHistoricalPriceMinorUnits, l.currencyFractionDigits) ?? '',
          l.isStale ? 'Yes' : 'No',
          l.lastObservedAt ? new Date(l.lastObservedAt).toISOString() : '',
        ].map(csvSafe).join(','));
      }
    }
    return { buffer: Buffer.from(lines.join('\n'), 'utf8'), contentType: 'text/csv; charset=utf-8', filename: 'netshare-ecommerce-report.csv' };
  }

  if (fmt === 'html') {
    const groupsHtml = comparisons.map(grp => {
      const rows = grp.listings.map(l => {
        const listed = minorUnitsToDecimal(l.listedPriceMinorUnits, l.currencyFractionDigits);
        const delivered = minorUnitsToDecimal(l.deliveredPriceMinorUnits, l.currencyFractionDigits);
        return `<tr>
          <td>${escHtml(l.seller)}<br/><small>${escHtml(l.websiteDomain || '')}</small></td>
          <td>${escHtml(l.match.label)}</td>
          <td>${escHtml(l.condition)} / ${escHtml(l.variant || 'default')}</td>
          <td>${listed != null ? `${escHtml(l.currency)} ${escHtml(listed)}` : 'Not observed'}</td>
          <td>${delivered != null ? `${escHtml(l.currency)} ${escHtml(delivered)}` : escHtml(l.deliveryInfo || 'Not disclosed')}</td>
          <td>${typeof l.stockAvailable === 'boolean' ? (l.stockAvailable ? 'In Stock' : 'Out of Stock') : 'Unverified'}</td>
          <td>${l.isStale ? 'Stale' : 'Fresh'} (${l.lastObservedAt ? new Date(l.lastObservedAt).toISOString().slice(0, 16) : 'Pending'})</td>
        </tr>`;
      }).join('');
      const best = grp.bestAvailableOffer
        ? `Lowest comparable: ${grp.bestAvailableOffer.seller} at ${grp.currency} ${minorUnitsToDecimal(grp.bestAvailableOffer.priceMinorUnits, grp.currencyFractionDigits)}`
        : 'Awaiting verified comparable observations';
      return `<section style="margin-bottom:24px;">
        <h2>${escHtml(grp.productGroupName)} (${escHtml(grp.currency)} · ${escHtml(grp.condition)} · ${escHtml(grp.variant)})</h2>
        <p>${escHtml(grp.comparisonBasisLabel)} — <strong>${escHtml(best)}</strong></p>
        <table><thead><tr><th>Seller</th><th>Match</th><th>Condition / Variant</th><th>Listed Price</th><th>Delivered / Shipping</th><th>Stock</th><th>Freshness</th></tr></thead><tbody>${rows}</tbody></table>
      </section>`;
    }).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(title)}</title>
      <style>body{font-family:system-ui,-apple-system,sans-serif;background:#0a0a0c;color:#e4e4e7;margin:32px;line-height:1.5}
      table{width:100%;border-collapse:collapse;margin-top:10px}th,td{border:1px solid #27272a;padding:8px 10px;text-align:left;font-size:13px}
      th{background:#18181b;color:#fafafa}small{color:#a1a1aa}</style></head>
      <body><h1>${escHtml(title)}</h1><p>Generated: ${escHtml(generatedAt)}</p>
      <p><small>${escHtml(payload.scopeDisclaimer)}</small></p>${groupsHtml || '<p>No monitors found.</p>'}</body></html>`;
    return { buffer: Buffer.from(html, 'utf8'), contentType: 'text/html; charset=utf-8', filename: 'netshare-ecommerce-report.html' };
  }

  // PDF generation via pdfkit
  const pdfBuffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 44, size: 'A4' });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text(title);
    doc.moveDown(0.3).fontSize(9).fillColor('#52525b').text(`Generated ${generatedAt}`);
    doc.fontSize(9).text(payload.scopeDisclaimer);
    doc.moveDown(1);

    for (const grp of comparisons) {
      doc.fillColor('#09090b').fontSize(13).text(`${grp.productGroupName} (${grp.currency} · ${grp.condition})`);
      doc.fontSize(9).fillColor('#52525b').text(grp.comparisonBasisLabel);
      if (grp.bestAvailableOffer) {
        const bestStr = `${grp.currency} ${minorUnitsToDecimal(grp.bestAvailableOffer.priceMinorUnits, grp.currencyFractionDigits)}`;
        doc.fontSize(10).fillColor('#047857').text(`Lowest observed comparable offer: ${grp.bestAvailableOffer.seller} — ${bestStr}`);
      }
      doc.moveDown(0.4);
      for (const l of grp.listings) {
        const p = minorUnitsToDecimal(l.listedPriceMinorUnits, l.currencyFractionDigits);
        const priceLabel = p != null ? `${l.currency} ${p}` : 'Pending';
        const stockLabel = typeof l.stockAvailable === 'boolean' ? (l.stockAvailable ? 'In Stock' : 'Out of Stock') : 'Unverified';
        doc.fontSize(9).fillColor('#18181b').text(
          `• ${l.seller} | ${priceLabel} | ${stockLabel} | Match: ${l.match.label} | ${l.isStale ? 'Stale' : 'Fresh'}`
        );
      }
      doc.moveDown(0.8);
    }
    doc.end();
  });
  return { buffer: pdfBuffer, contentType: 'application/pdf', filename: 'netshare-ecommerce-report.pdf' };
};

export default {
  ECOMMERCE_MONITOR, ECOMMERCE_MONITOR_LIMITS, validateEcommerceFieldPath, priceToMinorUnits,
  minorUnitsToDecimal, validateEcommerceMonitorSubmission, validateEcommerceMonitorTarget,
  ensureEcommerceMonitorEnabled, isEcommerceMonitorExecutable, createEcommerceMonitor,
  scheduleNextEcommerceObservation, markEcommerceObservationStarted, settleEcommerceObservation,
  failEcommerceObservation, dispatchPendingEcommerceAlerts, pauseEcommerceMonitor, resumeEcommerceMonitor, cancelEcommerceMonitor,
  getEcommerceMonitor, listEcommerceMonitors, getEcommerceHistory,
  createEcommerceProject, listEcommerceProjects, getEcommerceProjectDetails, updateEcommerceProject,
  archiveEcommerceProject, softDeleteEcommerceMonitor, updateMonitorAlertRules,
  updateMonitorMatchReview, triggerEcommerceMonitorCheckNow, triggerProjectCheckNow,
  discoverProductListings, buildEcommerceExport,
};
