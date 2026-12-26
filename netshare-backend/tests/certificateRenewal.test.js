import { describe, expect, it } from 'vitest';
import { renewalRhythm } from '../services/certificateRenewalService.js';

const DAY = 86_400_000;
const start = Date.parse('2026-01-01T00:00:00Z');
const cert = (name, from, days = 90) => ({ fingerprint: name, validFrom: new Date(start + from * DAY), validTo: new Date(start + (from + days) * DAY) });
const at = (day) => start + day * DAY;

describe('when a certificate usually renews', () => {
  it('says nothing before it has seen a renewal', () => {
    expect(renewalRhythm([], at(1))).toBeNull();
    expect(renewalRhythm([cert('a', 0)], at(85))).toBeNull();
    // Two servers of one site, made on the same day.
    expect(renewalRhythm([cert('a', 0), cert('b', 1)], at(85))).toBeNull();
  });

  it('is on time until the usual day has passed by three days', () => {
    const seen = [cert('a', 0), cert('b', 60), cert('c', 120)];
    expect(renewalRhythm(seen, at(150))).toMatchObject({ state: 'on_time', usualDaysBefore: 30, expectedAt: new Date(at(180)), daysLate: 0, fingerprint: 'c' });
    expect(renewalRhythm(seen, at(182)).state).toBe('on_time');
    expect(renewalRhythm(seen, at(186))).toMatchObject({ state: 'late', daysLate: 6 });
  });

  it('is not late any more once it has run out', () => {
    expect(renewalRhythm([cert('a', 0), cert('b', 60)], at(151)).state).toBe('on_time');
  });

  it('scales with a shorter certificate', () => {
    expect(renewalRhythm([cert('a', 0), cert('b', 60, 45)], at(61))).toMatchObject({ usualDaysBefore: 15, expectedAt: new Date(at(90)) });
  });

  it('does not learn from a certificate that was replaced after it ran out', () => {
    expect(renewalRhythm([cert('a', 0), cert('b', 95)], at(100))).toBeNull();
  });
});
