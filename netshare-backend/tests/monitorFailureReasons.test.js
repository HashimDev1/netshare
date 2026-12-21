import { describe, expect, it } from 'vitest';
import { describeMonitorFailure, MONITOR_FAILURE_CODES, resolveMonitorFailureCode } from '../services/monitorFailureReasons.js';

describe('monitor failure reasons', () => {
  it.each([
    [{ errorReason: 'pending_allocation_timeout. No eligible active node became available before allocation deadline' }, 'pending_allocation_timeout'],
    [{ failureCategory: 'network_error', errorReason: 'pending_allocation_timeout. Task expired before node allocation' }, 'pending_allocation_timeout'],
    [{ errorReason: 'cloud_execution_timeout. Cloud or external execution exceeded its processing deadline' }, 'cloud_execution_timeout'],
    [{ errorReason: 'node_disconnected.' }, 'node_connection_lost'],
    [{ errorReason: 'Scheduled observation timed out or stalled across restart' }, 'check_interrupted'],
    [{ failureCategory: 'captcha_blocked' }, 'captcha_detected'],
    [{ failureCategory: 'captcha_blocked', errorReason: 'Product endpoint returned HTTP 403', httpStatus: 403 }, 'http_403'],
    [{ errorReason: 'captcha_detected: HTTP 403' }, 'captcha_detected'],
    [{ failureCategory: 'selector_missing', errorReason: 'Configured price selector/metadata was missing' }, 'price_not_found'],
    [{ failureCategory: 'http_error', errorReason: 'HTTP 404' }, 'http_404'],
    [{ failureCategory: 'http_error', httpStatus: 503 }, 'http_5xx'],
    [{ errorReason: 'HTTP 429' }, 'http_429'],
    [{ errorReason: 'Cloud request timed out after 15000ms' }, 'timeout'],
    [{ errorReason: 'DNS resolution failed: ENOTFOUND' }, 'dns_failure'],
    [{ failureCategory: 'dns_error' }, 'dns_failure'],
    [{ errorReason: 'Private/reserved IPv4 address. RFC1918 and loopback ranges are blocked.' }, 'security_rejected'],
    [{ errorReason: 'Unsupported Content-Type for Cloud Public Data Fetch: image/png' }, 'unsupported_content'],
    [{ errorReason: 'Non-2xx or empty response (HTTP 200)' }, 'empty_response'],
    [{ errorReason: 'something nobody expected' }, 'unknown'],
    [{}, 'unknown'],
  ])('%j -> %s', (input, code) => { expect(resolveMonitorFailureCode(input)).toBe(code); });

  it('gives every code a sentence and an action, and never shows the code', () => {
    for (const code of MONITOR_FAILURE_CODES) {
      const reason = describeMonitorFailure({ failureCategory: code });
      expect(reason.message).toMatch(/^[A-Z].*\.$/);
      expect(reason.suggestedAction).toMatch(/\.$/);
      expect(`${reason.message} ${reason.suggestedAction}`).not.toMatch(/[a-z]_[a-z]/);
    }
  });

  it('names both currencies of a mismatch', () => {
    const reason = describeMonitorFailure({ failureCategory: 'currency_mismatch', detectedCurrency: 'GBP', monitorCurrency: 'USD' });
    expect(reason.message).toBe('The page shows prices in GBP, but this monitor tracks USD, so the price was not compared.');
  });
});
