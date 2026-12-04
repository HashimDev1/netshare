import { describe, it, expect, afterEach } from 'vitest';
import {
  resolveIpLocation,
  isPrivateOrLocalIp,
  anonymizeIp,
  normalizeCountry,
  resolveSupportedCountry,
  extractClientIp,
  isCountryVerificationFresh,
  resolveEgressFromRequest,
  getGeoIpMetadata,
  setGeoIpLookupForTesting,
} from '../services/geoIpService.js';
import { matchesCountry, isAllocationEligible } from '../services/taskAllocationService.js';

describe('GeoIP & Network Exit Country Detection', () => {
  it('resolves Pakistan public IP accurately to PK and Pakistan', () => {
    const geo = resolveIpLocation('111.119.187.1');
    expect(geo.countryCode).toBe('PK');
    expect(geo.countryName).toBe('Pakistan');
    expect(geo.confidence).toBe('high');
    expect(geo.isPrivate).toBe(false);
  });

  it('resolves United States public IP accurately to US and United States', () => {
    const geo = resolveIpLocation('8.8.8.8');
    expect(geo.countryCode).toBe('US');
    expect(geo.countryName).toBe('United States');
    expect(geo.confidence).toBe('high');
    expect(geo.isPrivate).toBe(false);
  });

  it('resolves Germany public IP accurately to DE and Germany', () => {
    const geo = resolveIpLocation('141.1.1.1');
    expect(geo.countryCode).toBe('DE');
    expect(geo.countryName).toBe('Germany');
    expect(geo.confidence).toBe('high');
    expect(geo.isPrivate).toBe(false);
  });

  it('correctly classifies private, loopback, and local IPs as UNKNOWN', () => {
    expect(isPrivateOrLocalIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrLocalIp('10.254.1.2')).toBe(true);
    expect(isPrivateOrLocalIp('192.168.1.50')).toBe(true);
    expect(isPrivateOrLocalIp('172.20.0.1')).toBe(true);
    expect(isPrivateOrLocalIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrLocalIp('::1')).toBe(true);

    const localGeo = resolveIpLocation('127.0.0.1');
    expect(localGeo.countryCode).toBe('UNKNOWN');
    expect(localGeo.countryName).toBe('Unknown');
    expect(localGeo.confidence).toBe('none');
    expect(localGeo.isPrivate).toBe(true);
  });

  it('masks public IPs safely without exposing full addresses', () => {
    expect(anonymizeIp('111.119.187.1')).toBe('111.119.***.***');
    expect(anonymizeIp('8.8.8.8')).toBe('8.8.***.***');
  });

  it('normalizes country names, ISO codes, and common aliases', () => {
    expect(normalizeCountry('PK')).toEqual({ countryCode: 'PK', countryName: 'Pakistan' });
    expect(normalizeCountry('pakistan')).toEqual({ countryCode: 'PK', countryName: 'Pakistan' });
    expect(normalizeCountry('US')).toEqual({ countryCode: 'US', countryName: 'United States' });
    expect(normalizeCountry('USA')).toEqual({ countryCode: 'US', countryName: 'United States' });
    expect(normalizeCountry('united states')).toEqual({ countryCode: 'US', countryName: 'United States' });
    expect(normalizeCountry('UAE')).toEqual({ countryCode: 'AE', countryName: 'United Arab Emirates' });
    expect(normalizeCountry('UK')).toEqual({ countryCode: 'GB', countryName: 'United Kingdom' });
    expect(normalizeCountry('invalid_place')).toEqual({ countryCode: 'UNKNOWN', countryName: 'invalid_place' });
  });

  it('safely extracts client IP from requests and sockets, rejecting untrusted proxies and spoofed headers', () => {
    const reqWithHeader = {
      headers: { 'x-forwarded-for': '203.0.113.195' },
      socket: { remoteAddress: '198.51.100.22' },
    };
    // Untrusted proxy flag false -> ignores x-forwarded-for
    expect(extractClientIp(reqWithHeader, false)).toBe('198.51.100.22');
    // Proxy trust enabled WITHOUT explicit trustedProxyIps allowlist -> fails closed (ignores x-forwarded-for)
    expect(extractClientIp(reqWithHeader, true)).toBe('198.51.100.22');
    // Explicitly allowlisted proxy -> honors rightmost untrusted forwarded IP
    expect(extractClientIp(reqWithHeader, true, ['198.51.100.22'])).toBe('203.0.113.195');

    // Prevents leftmost X-Forwarded-For spoofing when multiple proxies appear
    const multiHopReq = {
      headers: { 'x-forwarded-for': '8.8.8.8, 111.119.187.1' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    expect(extractClientIp(multiHopReq, true, ['127.0.0.1'])).toBe('111.119.187.1');

    // Rejects X-Forwarded-For if direct socket is an untrusted proxy sending a forged header
    const untrustedProxyReq = {
      headers: { 'x-forwarded-for': '8.8.8.8' },
      socket: { remoteAddress: '198.51.100.22' },
    };
    expect(extractClientIp(untrustedProxyReq, true, ['10.0.0.10'])).toBe('198.51.100.22');
  });

  it('never marks local loopback (ADB reverse) or private peers as verified even if fake IPs are submitted', () => {
    const loopbackWithFakePublicIp = resolveEgressFromRequest({
      directIp: '127.0.0.1',
      reportedProbeIp: '8.8.8.8',
    });
    expect(loopbackWithFakePublicIp.verified).toBe(false);
    expect(loopbackWithFakePublicIp.countryCode).toBe('UNKNOWN');
    expect(loopbackWithFakePublicIp.countryName).toBe('Unknown');
    expect(loopbackWithFakePublicIp.method).toBe('local_loopback');

    const privatePeer = resolveEgressFromRequest({
      directIp: '192.168.1.50',
      reportedProbeIp: '111.119.187.1',
    });
    expect(privatePeer.verified).toBe(false);
    expect(privatePeer.countryCode).toBe('UNKNOWN');

    // Public direct server-observed peer verifies strictly via GeoIP
    const publicDirect = resolveEgressFromRequest({
      directIp: '111.119.187.1',
      reportedProbeIp: '8.8.8.8',
    });
    expect(publicDirect.verified).toBe(true);
    expect(publicDirect.countryCode).toBe('PK');
    expect(publicDirect.countryName).toBe('Pakistan');
    expect(publicDirect.method).toBe('backend_http_egress');
  });

  it('expires stale verification cleanly and refuses signaling-only IP or unverified UNKNOWN nodes', () => {
    const now = new Date();
    const freshNode = {
      egressVerified: true,
      egressDetectionMethod: 'backend_http_egress',
      egressCountryCode: 'PK',
      egressDetectedAt: new Date(now.getTime() - 10_000),
      egressExpiresAt: new Date(now.getTime() + 60_000),
    };
    expect(isCountryVerificationFresh(freshNode, now)).toBe(true);

    const expiredNode = {
      ...freshNode,
      egressExpiresAt: new Date(now.getTime() - 1000),
    };
    expect(isCountryVerificationFresh(expiredNode, now)).toBe(false);

    // Socket.IO high-confidence signaling IP alone must NEVER pass as verified egress
    const signalingOnlyNode = {
      _id: '507f1f77bcf86cd799439012',
      status: 'active',
      healthScore: 1,
      bandwidthLimitMB: 100,
      usedBandwidthMB: 0,
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
      lastSeenAt: now,
      connectionIp: '111.119.***.***',
      connectionCountryCode: 'PK',
      connectionDetectedAt: now,
      countryCode: 'PK',
      countryName: 'Pakistan',
      region: 'Pakistan',
      geoConfidence: 'high',
      geoDetectedAt: now,
      egressVerified: false,
    };
    expect(isCountryVerificationFresh(signalingOnlyNode, now)).toBe(false);
    expect(isAllocationEligible(signalingOnlyNode, 'PK', now.getTime())).toBe(false);

    const unknownNode = {
      _id: '507f1f77bcf86cd799439011',
      status: 'active',
      healthScore: 1,
      bandwidthLimitMB: 100,
      usedBandwidthMB: 0,
      maxConcurrentTasks: 2,
      currentActiveTasks: 0,
      lastSeenAt: now,
      countryCode: 'UNKNOWN',
      countryName: 'Unknown',
      region: 'UNKNOWN',
      egressVerified: false,
    };
    expect(matchesCountry(unknownNode, 'PK')).toBe(false);
    expect(isAllocationEligible(unknownNode, 'PK', now.getTime())).toBe(false);
  });

  it('matchesCountry matches node by countryCode, countryName, or legacy region seamlessly', () => {
    const nodePK = { countryCode: 'PK', countryName: 'Pakistan', region: 'Pakistan' };
    expect(matchesCountry(nodePK, 'Pakistan')).toBe(true);
    expect(matchesCountry(nodePK, 'PK')).toBe(true);
    expect(matchesCountry(nodePK, 'pakistan')).toBe(true);
    expect(matchesCountry(nodePK, 'USA')).toBe(false);

    const nodeUS = { countryCode: 'US', countryName: 'United States', region: 'USA' };
    expect(matchesCountry(nodeUS, 'USA')).toBe(true);
    expect(matchesCountry(nodeUS, 'US')).toBe(true);
    expect(matchesCountry(nodeUS, 'United States')).toBe(true);
    expect(matchesCountry(nodeUS, 'Pakistan')).toBe(false);
  });

  it('validates recognized ISO target countries dynamically without static fallback lists', () => {
    expect(resolveSupportedCountry('Pakistan')).toEqual({ countryCode: 'PK', countryName: 'Pakistan' });
    expect(resolveSupportedCountry('DE')).toEqual({ countryCode: 'DE', countryName: 'Germany' });
    expect(resolveSupportedCountry('UAE')).toEqual({ countryCode: 'AE', countryName: 'United Arab Emirates' });
    expect(resolveSupportedCountry('Mars')).toBeNull();
    expect(resolveSupportedCountry('ZZ')).toBeNull();
    expect(resolveSupportedCountry('')).toBeNull();
  });

  describe('Offline MMDB accuracy, IPv4/IPv6 support, separation of IP vs country confidence, and stale DB invalidation', () => {
    afterEach(() => {
      setGeoIpLookupForTesting(null);
    });

    it('maps Nayatel Pakistan range 154.192.0.0/16 accurately to PK instead of historical ZA false positive', () => {
      const meta = getGeoIpMetadata();
      expect(meta.available).toBe(true);
      expect(meta.databaseType).toBeTruthy();
      expect(meta.versionId).toBeTruthy();

      for (const ip of ['154.192.0.1', '154.192.128.1', '111.119.187.1']) {
        const geo = resolveIpLocation(ip);
        expect(geo.countryCode).toBe('PK');
        expect(geo.countryName).toBe('Pakistan');
        expect(geo.countryCode).not.toBe('ZA');
        expect(geo.confidence).toBe('high');
        expect(geo.detectionMethod).toBe('geoip_mmdb');
        expect(geo.databaseVersion).toBe(meta.versionId);
      }
    });

    it('supports IPv4-mapped IPv6 (::ffff:) and native IPv6 public lookups cleanly', () => {
      const mappedPk = resolveIpLocation('::ffff:154.192.0.1');
      expect(mappedPk.isPrivate).toBe(false);
      expect(mappedPk.countryCode).toBe('PK');

      const mappedUs = resolveIpLocation('::ffff:8.8.8.8');
      expect(mappedUs.isPrivate).toBe(false);
      expect(mappedUs.countryCode).toBe('US');

      const ipv6Public = resolveIpLocation('2606:4700:4700::1111');
      expect(ipv6Public.isPrivate).toBe(false);
      expect(ipv6Public.countryCode).toMatch(/^[A-Z]{2}$/);
      expect(ipv6Public.confidence).toBe('high');

      const ipv6Loopback = resolveIpLocation('::ffff:127.0.0.1');
      expect(ipv6Loopback.isPrivate).toBe(true);
      expect(ipv6Loopback.countryCode).toBe('UNKNOWN');
    });

    it('strictly prefers active country.iso_code and never falls back to registered_country custodian RIR', () => {
      setGeoIpLookupForTesting(() => ({
        country: { iso_code: 'PK' },
        registered_country: { iso_code: 'ZA' },
      }));
      const activePreferred = resolveIpLocation('154.192.0.1');
      expect(activePreferred.countryCode).toBe('PK');
      expect(activePreferred.confidence).toBe('high');

      // If only registered_country exists (no active country localization), fail closed to UNKNOWN
      setGeoIpLookupForTesting(() => ({
        registered_country: { iso_code: 'ZA' },
      }));
      const custodianOnly = resolveIpLocation('154.192.0.1');
      expect(custodianOnly.isPrivate).toBe(false);
      expect(custodianOnly.countryCode).toBe('UNKNOWN');
      expect(custodianOnly.countryName).toBe('Unknown');
      expect(custodianOnly.confidence).toBe('none');
      expect(custodianOnly.detectionMethod).toBe('geoip_unmapped');
    });

    it('separates verified public IP observation from GeoIP country unavailability/unmapped states and blocks UNKNOWN eligibility', () => {
      setGeoIpLookupForTesting(() => ({ unavailable: true }));
      const unavailableEgress = resolveEgressFromRequest({ directIp: '154.192.0.1' });
      expect(unavailableEgress.verified).toBe(true);
      expect(unavailableEgress.ipVerified).toBe(true);
      expect(unavailableEgress.countryResolved).toBe(false);
      expect(unavailableEgress.method).toBe('backend_http_egress');
      expect(unavailableEgress.countryCode).toBe('UNKNOWN');
      expect(unavailableEgress.countryName).toBe('Unknown');
      expect(unavailableEgress.confidence).toBe('none');
      expect(unavailableEgress.geoDetectionMethod).toBe('geoip_unavailable');

      setGeoIpLookupForTesting(() => null);
      const unmappedEgress = resolveEgressFromRequest({ directIp: '198.51.100.10' });
      expect(unmappedEgress.verified).toBe(true);
      expect(unmappedEgress.countryResolved).toBe(false);
      expect(unmappedEgress.countryCode).toBe('UNKNOWN');
      expect(unmappedEgress.confidence).toBe('none');
      expect(unmappedEgress.geoDetectionMethod).toBe('geoip_unmapped');

      const nodeWithUnknownGeo = {
        _id: '507f1f77bcf86cd799439099',
        status: 'active',
        egressVerified: true,
        egressIp: unavailableEgress.maskedIp,
        egressCountryCode: 'UNKNOWN',
        egressCountryName: 'Unknown',
        egressDetectionMethod: 'backend_http_egress',
        egressDetectedAt: new Date(),
        egressExpiresAt: null,
        countryCode: 'UNKNOWN',
        countryName: 'Unknown',
        region: 'UNKNOWN',
        geoConfidence: 'none',
        bandwidthLimitMB: 2048,
        usedBandwidthMB: 0,
        maxConcurrentTasks: 2,
        currentActiveTasks: 0,
        healthScore: 1,
        lastSeenAt: new Date(),
      };
      expect(isCountryVerificationFresh(nodeWithUnknownGeo, new Date())).toBe(false);
      expect(isAllocationEligible(nodeWithUnknownGeo, 'UNKNOWN', Date.now())).toBe(false);
      expect(isAllocationEligible(nodeWithUnknownGeo, 'Pakistan', Date.now())).toBe(false);
    });

    it('invalidates legacy geoip-lite records and superseded MMDB database versions', () => {
      const now = new Date();
      const baseValid = {
        egressVerified: true,
        egressDetectionMethod: 'backend_http_egress',
        egressCountryCode: 'ZA',
        egressDetectedAt: new Date(now.getTime() - 10_000),
        egressExpiresAt: new Date(now.getTime() + 600_000),
      };

      expect(isCountryVerificationFresh({
        ...baseValid,
        geoDetectionMethod: 'geoip_database',
        geoConfidence: 'high',
      }, now)).toBe(false);

      expect(isCountryVerificationFresh({
        ...baseValid,
        geoProvider: 'geoip-lite',
        geoConfidence: 'high',
      }, now)).toBe(false);

      expect(isCountryVerificationFresh({
        ...baseValid,
        geoDetectionMethod: 'geoip_mmdb',
        geoDatabaseVersion: 'DBIP-Country-Lite:1999-01-01T00:00:00.000Z',
        geoConfidence: 'high',
      }, now)).toBe(false);

      expect(isCountryVerificationFresh({
        ...baseValid,
        geoDetectionMethod: 'geoip_mmdb',
        geoDatabaseVersion: getGeoIpMetadata().versionId,
        geoConfidence: 'none',
      }, now)).toBe(false);
    });

    it('rejects forged X-Forwarded-For headers with invalid syntax or untrusted proxy peers', () => {
      const invalidHeader = {
        headers: { 'x-forwarded-for': 'not-an-ip, <script>, 999.999.999.999' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      expect(extractClientIp(invalidHeader, true, ['127.0.0.1'])).toBe('127.0.0.1');
    });
  });
});
