import { describe, expect, it } from 'vitest';
import { inspectCloudTlsCertificate } from '../services/cloudExecutionService.js';

describe('inspectCloudTlsCertificate two-stage verification', () => {
  it('verifies github.com as trusted with readable subject/issuer/SANs', async () => {
    const res = await inspectCloudTlsCertificate('https://github.com/', { timeoutMs: 10000 });
    expect(res.success).toBe(true);
    expect(res.trusted).toBe(true);
    expect(res.chainTrusted).toBe(true);
    expect(res.hostnameMatch).toBe(true);
    expect(res.isSelfSigned).toBe(false);
    expect(res.failureCategory).toBe(null);
    expect(res.subject).toBeTruthy();
    expect(res.issuer).toBeTruthy();
    expect(res.validFrom).toBeTruthy();
    expect(res.validTo).toBeTruthy();
    expect(typeof res.daysRemaining).toBe('number');
    expect(res.subjectAltNames.length).toBeGreaterThan(0);
  }, 20000);

  it('inspects self-signed.badssl.com without marking it trusted', { timeout: 30000, retry: 2 }, async () => {
    const res = await inspectCloudTlsCertificate('https://self-signed.badssl.com/', { timeoutMs: 10000 });
    expect(res.success).toBe(true);
    expect(res.trusted).toBe(false);
    expect(res.chainTrusted).toBe(false);
    expect(res.isSelfSigned).toBe(true);
    expect(res.failureCategory).toBe('self_signed');
    expect(res.subject).toBeTruthy();
    expect(res.issuer).toBeTruthy();
    expect(res.validFrom).toBeTruthy();
    expect(res.validTo).toBeTruthy();
    expect(typeof res.daysRemaining).toBe('number');
  });

  it('inspects expired.badssl.com and marks failureCategory=expired', { timeout: 30000, retry: 2 }, async () => {
    const res = await inspectCloudTlsCertificate('https://expired.badssl.com/', { timeoutMs: 10000 });
    expect(res.success).toBe(true);
    expect(res.trusted).toBe(false);
    expect(res.chainTrusted).toBe(false);
    expect(res.failureCategory).toBe('expired');
    expect(res.daysRemaining).toBeLessThan(0);
  });

  it('inspects wrong.host.badssl.com and detects hostnameMatch=false', { timeout: 30000, retry: 2 }, async () => {
    const res = await inspectCloudTlsCertificate('https://wrong.host.badssl.com/', { timeoutMs: 10000 });
    expect(res.success).toBe(true);
    expect(res.trusted).toBe(false);
    expect(res.chainTrusted).toBe(false);
    expect(res.hostnameMatch).toBe(false);
    expect(res.failureCategory).toBe('hostname_mismatch');
  });

  it('inspects untrusted-root.badssl.com and detects untrusted_root', { timeout: 30000, retry: 2 }, async () => {
    const res = await inspectCloudTlsCertificate('https://untrusted-root.badssl.com/', { timeoutMs: 10000 });
    expect(res.success).toBe(true);
    expect(res.trusted).toBe(false);
    expect(res.chainTrusted).toBe(false);
    expect(res.failureCategory).toBe('untrusted_root');
  });

  it('blocks non-443 ports by default via SSRF guard', async () => {
    await expect(
      inspectCloudTlsCertificate('https://tls-v1-2.badssl.com:1012/', { timeoutMs: 5000 })
    ).rejects.toThrow(/port|443|SSRF/i);
  }, 10000);
});
