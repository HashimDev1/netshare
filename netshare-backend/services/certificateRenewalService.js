/**
 * When does this certificate usually renew itself, and is it late this time?
 *
 * Learned only from renewals NetShare has seen on the same address. Without one, nothing is claimed: issuers and
 * hosting companies renew at different moments. The gap is kept as a share of the lifetime, so it stays right
 * when an issuer moves to shorter certificates.
 */
import SslCertificateMonitor from '../models/SslCertificateMonitor.js';
import SslCertificateRun from '../models/SslCertificateRun.js';

const DAY_MS = 24 * 60 * 60_000;
export const RENEWAL_RULES = Object.freeze({ graceDays: 3, minGapDays: 5, shown: 6 });

const timeOf = (value) => new Date(value ?? NaN).getTime();
const median = (values) => { const sorted = [...values].sort((a, b) => a - b); const half = sorted.length >> 1; return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2; };

/**
 * @param certificates  [{ fingerprint, validFrom, validTo }] of one address, in any order
 * @returns null without a renewal to learn from, else { state: on_time | late, renewals, usualDaysBefore, expectedAt, daysLate, validTo }
 */
export const renewalRhythm = (certificates, now = Date.now()) => {
  const known = [...new Map((certificates || []).filter((entry) => timeOf(entry.validTo) > timeOf(entry.validFrom)).map((entry) => [entry.fingerprint, entry])).values()]
    .sort((a, b) => timeOf(a.validFrom) - timeOf(b.validFrom));
  // Two servers can show two certificates of the same day. Only a later one is a renewal.
  const line = known.filter((entry, index) => !index || timeOf(entry.validFrom) - timeOf(known[index - 1].validFrom) >= RENEWAL_RULES.minGapDays * DAY_MS);
  const renewals = line.slice(1).map((entry, index) => {
    const before = line[index];
    return { at: entry.validFrom, share: (timeOf(before.validTo) - timeOf(entry.validFrom)) / (timeOf(before.validTo) - timeOf(before.validFrom)) };
  });
  // A certificate that was replaced after it ran out, or right after it was made, says nothing about the usual moment.
  const usual = renewals.filter((entry) => entry.share > 0 && entry.share < 0.9);
  const current = line[line.length - 1];
  if (!usual.length) return null;
  const before = median(usual.map((entry) => entry.share)) * (timeOf(current.validTo) - timeOf(current.validFrom));
  const expectedAt = timeOf(current.validTo) - before;
  const daysLate = Math.floor((now - expectedAt) / DAY_MS);
  return {
    state: daysLate >= RENEWAL_RULES.graceDays && now < timeOf(current.validTo) ? 'late' : 'on_time',
    renewals: renewals.slice(-RENEWAL_RULES.shown).map((entry) => new Date(entry.at)), usualDaysBefore: Math.round(before / DAY_MS),
    expectedAt: new Date(expectedAt), daysLate: Math.max(0, daysLate), validTo: new Date(current.validTo), fingerprint: current.fingerprint,
  };
};

/** The rhythm of one monitor, learned from every check the client has of that address. */
export const readRenewalRhythm = async (monitor, { session = null, now = Date.now() } = {}) => {
  const monitorIds = await SslCertificateMonitor.find({ clientId: monitor.clientId, hostname: monitor.hostname }).session(session).distinct('_id');
  const certificates = await SslCertificateRun.aggregate([
    { $match: { monitorId: { $in: monitorIds }, fingerprintSha256: { $ne: null }, validFrom: { $ne: null }, validTo: { $ne: null } } },
    { $group: { _id: '$fingerprintSha256', validFrom: { $first: '$validFrom' }, validTo: { $first: '$validTo' } } },
  ]).session(session);
  const rhythm = renewalRhythm(certificates.map(({ _id, ...entry }) => ({ ...entry, fingerprint: _id })), now);
  // Another server may show a newer certificate than the one this check got.
  return rhythm && rhythm.fingerprint === monitor.lastFingerprintSha256 ? rhythm : null;
};
