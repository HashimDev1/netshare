/**
 * Pure presentation helpers for Round 3 Track B signature views:
 *   Uptime, Content Change, E-commerce, and SSL.
 * Real data only — never invents metrics, prices, dates, or images.
 */
import { buildSideBySideDiff } from './monitorExport.js';
import { formatMinorUnits } from './ecommerceMonitorView.js';
import { gradeCertificate, formatShortDate } from './sslMonitorView.js';
import { RUN_STATE_META, checkErrorReason, getRunState, isCheckError } from './regionalUptimeView.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const shortMonthDay = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const shortTime = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const ordinal = (n) => {
  const num = Number(n);
  if (!Number.isInteger(num) || num <= 0) return String(n);
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  switch (num % 10) {
    case 1: return `${num}st`;
    case 2: return `${num}nd`;
    case 3: return `${num}rd`;
    default: return `${num}th`;
  }
};

/** The API sends resolvedAt (null while the outage lasts) and ongoing. */
const isOngoing = (incident) => Boolean(incident?.startedAt) && !incident.resolvedAt && incident.ongoing !== false;

const plural = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

const dayBucketKey = (ts) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// ── 1. UPTIME ────────────────────────────────────────────────────────────────

/**
 * Builds the 90-day StatusStrip array strictly from real runs. The worst measured result of a day wins:
 * down, then slow, then up. A day without a measurement is grey: 'check_error' when NetShare could not run
 * the checks, 'unknown' when there were none.
 */
export function buildUptime90DayStrip(runs = [], now = Date.now()) {
  const nowMs = typeof now === 'number' ? now : new Date(now).getTime();
  const todayUtc = new Date(nowMs);
  todayUtc.setUTCHours(0, 0, 0, 0);

  const buckets = new Map();
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!['completed', 'failed'].includes(run?.status)) continue;
    const key = dayBucketKey(run.completedAt || run.scheduledAt);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(run);
  }

  const items = [];
  for (let i = 89; i >= 0; i -= 1) {
    const dayDate = new Date(todayUtc.getTime() - i * DAY_MS);
    const key = dayBucketKey(dayDate);
    const dayLabel = dayDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const dayRuns = buckets.get(key) || [];
    if (dayRuns.length === 0) {
      items.push({ id: key, status: 'unknown', label: `${dayLabel}: No data` });
      continue;
    }
    const targetRuns = dayRuns.filter((r) => !isCheckError(r));
    if (targetRuns.length === 0) {
      items.push({ id: key, status: 'check_error', label: `${dayLabel}: ${plural(dayRuns.length, 'check')} could not run (not downtime)` });
      continue;
    }
    const failedCount = targetRuns.filter((r) => getRunState(r) === 'down').length;
    const slowCount = targetRuns.filter((r) => getRunState(r) === 'slow').length;
    if (failedCount > 0) {
      items.push({
        id: key,
        status: 'fail',
        label: `${dayLabel}: ${failedCount} failed of ${targetRuns.length} checks`,
      });
    } else if (slowCount > 0) {
      items.push({
        id: key,
        status: 'warn',
        label: `${dayLabel}: ${slowCount} slow of ${targetRuns.length} checks`,
      });
    } else {
      items.push({
        id: key,
        status: 'pass',
        label: `${dayLabel}: All ${targetRuns.length} check${targetRuns.length === 1 ? '' : 's'} passed`,
      });
    }
  }
  return items;
}

export function buildUptimeStatusHeadline({ monitor = null, runs = [], incidents = [] } = {}) {
  if (!monitor) return { label: 'Loading', tone: 'neutral', sub: '' };
  if (monitor.status === 'paused') {
    return { label: 'Paused', tone: 'warn', sub: 'Scheduled checks are paused.' };
  }
  const ordered = [...(Array.isArray(runs) ? runs : [])]
    .filter((r) => ['completed', 'failed'].includes(r?.status))
    .sort((a, b) => (b.sequence || 0) - (a.sequence || 0));
  const latest = ordered[0] || null;
  if (!latest) {
    return { label: 'Waiting for first check', tone: 'neutral', sub: 'No probe has completed yet.' };
  }
  const lastAt = latest.completedAt || latest.scheduledAt;
  const latPart = Number.isFinite(latest.responseLatencyMs) ? ` · ${Math.round(latest.responseLatencyMs)} ms` : '';
  const timePart = lastAt ? ` · last check ${shortMonthDay(lastAt)} ${shortTime(lastAt)}` : '';

  const state = getRunState(latest);
  if (state === 'check_error') {
    const reason = checkErrorReason(latest).replace(/^NetShare couldn't run this check: /, '').replace(/\.$/, '');
    const lastReal = ordered.find((r) => !isCheckError(r));
    const lastRealAt = lastReal?.completedAt || lastReal?.scheduledAt;
    const lastRealPart = lastReal ? ` The last completed check, ${shortMonthDay(lastRealAt)} ${shortTime(lastRealAt)}, was ${RUN_STATE_META[getRunState(lastReal)].label.toLowerCase()}.` : '';
    return {
      label: `Checks failing: ${reason}`,
      tone: 'neutral',
      sub: `NetShare could not run the latest check. This does not count as downtime.${lastRealPart}`,
    };
  }
  if (state === 'down') {
    const ongoing = (Array.isArray(incidents) ? incidents : []).find(isOngoing);
    const since = ongoing?.startedAt || lastAt;
    // An outage that began on an earlier day needs its date, or the time alone would mislead.
    const sinceDay = dayBucketKey(since) !== dayBucketKey(lastAt) ? `${shortMonthDay(since)}, ` : '';
    const reason = latest.errorReason || (latest.httpStatus ? `HTTP ${latest.httpStatus}` : 'Probe failed');
    return {
      label: since ? `Down since ${sinceDay}${shortTime(since)}` : 'Down',
      tone: 'bad',
      sub: `${reason}${timePart}`,
    };
  }
  if (state === 'slow') {
    const limit = Number.isFinite(monitor.latencyThresholdMs) ? ` · slower than your limit of ${monitor.latencyThresholdMs} ms` : '';
    return { label: 'Slow', tone: 'warn', sub: `${latest.httpStatus ? `HTTP ${latest.httpStatus}` : 'Reachable'}${latPart}${limit}${timePart}` };
  }
  return {
    label: 'Operational',
    tone: 'good',
    sub: `${latest.httpStatus ? `HTTP ${latest.httpStatus}` : 'Reachable'}${latPart}${timePart}`,
  };
}

export function computeUptime30dStats(runs = [], now = Date.now()) {
  const nowMs = typeof now === 'number' ? now : new Date(now).getTime();
  const cutoff = nowMs - 30 * DAY_MS;
  const recent = (Array.isArray(runs) ? runs : []).filter((r) => {
    if (!['completed', 'failed'].includes(r?.status)) return false;
    const t = new Date(r.completedAt || r.scheduledAt).getTime();
    return Number.isFinite(t) && t >= cutoff && t <= nowMs + 60_000;
  });
  const checkErrors = recent.filter(isCheckError).length;
  const measured = recent.filter((r) => !isCheckError(r));
  const passed = measured.filter((r) => r.availabilitySuccess === true).length;
  const pct = measured.length > 0 ? Number(((passed / measured.length) * 100).toFixed(2)) : null;
  const latencies = measured
    .map((r) => r.responseLatencyMs)
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const avgMs = latencies.length > 0
    ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
    : null;
  return {
    percent: pct,
    display: pct != null ? `${pct}%` : '—',
    measuredCount: measured.length,
    checkErrors,
    avgMs,
    note: [
      measured.length > 0 ? 'Uptime, 30 days' : 'No completed checks in 30 days',
      checkErrors > 0 ? `${plural(checkErrors, 'check error')} left out` : null,
    ].filter(Boolean).join(' · '),
  };
}

export function buildUptimeIncidentPills(incidents = [], runs = []) {
  const list = Array.isArray(incidents) ? incidents : [];
  const pills = list.slice(0, 4).map((inc, idx) => {
    const datePart = shortMonthDay(inc.startedAt || inc.detectedAt);
    const durMin = Number.isFinite(inc.durationMs)
      ? Math.max(1, Math.round(inc.durationMs / 60000))
      : null;
    const durPart = durMin != null ? `down ${durMin} min` : (isOngoing(inc) ? 'ongoing' : 'resolved');
    const reason = inc.lastErrorReason || (inc.lastHttpStatus ? `HTTP ${inc.lastHttpStatus}` : 'no answer');
    const tone = inc.severity === 'warning' || String(inc.outcomeCategory || '').includes('degraded') ? 'warn' : 'bad';
    return {
      id: inc.id || inc._id || `inc-${idx}`,
      tone,
      label: [datePart, durPart, String(reason).slice(0, 42)].filter(Boolean).join(' · '),
      drawerSection: 'incidents',
    };
  });
  if (pills.length === 0) {
    const errCount = (Array.isArray(runs) ? runs : []).filter((r) => isCheckError(r)).length;
    if (errCount > 0) {
      pills.push({
        id: 'check-errors',
        tone: 'neutral',
        label: `${plural(errCount, 'check')} could not run, not counted as downtime`,
        drawerSection: 'checks',
      });
    } else if (!(Array.isArray(runs) ? runs : []).some((r) => getRunState(r) !== 'pending')) {
      // Nothing was measured yet, so "no incidents" would be praise without evidence.
      pills.push({ id: 'no-checks', tone: 'neutral', label: 'No completed checks yet', drawerSection: 'checks' });
    } else {
      pills.push({
        id: 'no-incidents',
        tone: 'good',
        label: 'No incidents recorded',
        drawerSection: 'incidents',
      });
    }
  }
  return pills;
}

// ── 2. CONTENT CHANGE ────────────────────────────────────────────────────────

const readableSnapshot = (text) => String(text || '').replace(/^# /gm, '').trim();

export function buildContentBeforeAfter(runs = []) {
  const withText = [...(Array.isArray(runs) ? runs : [])]
    .filter((r) => Boolean(String(r?.normalizedPreview || r?.contentPreview || '').trim()))
    .sort((a, b) => (b.sequence || 0) - (a.sequence || 0));

  if (withText.length === 0) {
    return { mode: 'empty', beforeLines: [], afterLines: [], beforeLabel: 'Before', afterLabel: 'After' };
  }
  if (withText.length === 1) {
    const only = withText[0];
    const dateStr = shortMonthDay(only.completedAt || only.scheduledAt) || 'today';
    return {
      mode: 'single',
      singleDate: dateStr,
      message: `First snapshot saved ${dateStr}. Changes will show here.`,
      snapshotLines: readableSnapshot(only.normalizedPreview || only.contentPreview).split(/\r?\n/).filter(Boolean).slice(0, 12),
    };
  }
  const latest = withText[0];
  const prev = withText.find((r) => r.sequence < latest.sequence && r.contentHash && r.contentHash !== latest.contentHash) || withText[1];
  const diff = buildSideBySideDiff(
    readableSnapshot(prev.normalizedPreview || prev.contentPreview),
    readableSnapshot(latest.normalizedPreview || latest.contentPreview)
  );
  return {
    mode: 'compare',
    beforeLabel: `${shortMonthDay(prev.completedAt || prev.scheduledAt) || `#${prev.sequence}`} · Before`,
    afterLabel: `${shortMonthDay(latest.completedAt || latest.scheduledAt) || `#${latest.sequence}`} · After`,
    beforeLines: (diff.left || []).slice(0, 14),
    afterLines: (diff.right || []).slice(0, 14),
  };
}

export function countChangesThisMonth(runs = [], now = Date.now()) {
  const cutoff = (typeof now === 'number' ? now : new Date(now).getTime()) - 30 * DAY_MS;
  return (Array.isArray(runs) ? runs : []).filter((r) => {
    if (r?.status !== 'changed') return false;
    const t = new Date(r.completedAt || r.scheduledAt).getTime();
    return Number.isFinite(t) && t >= cutoff;
  }).length;
}

// ── 3. E-COMMERCE ────────────────────────────────────────────────────────────

export function safeImageUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function extractRealProductImage(monitor, observations = []) {
  const direct = safeImageUrl(monitor?.imageUrl) || safeImageUrl(monitor?.productImageUrl) || safeImageUrl(monitor?.thumbnailUrl);
  if (direct) return direct;
  for (const obs of Array.isArray(observations) ? observations : []) {
    const fromObs = safeImageUrl(obs?.imageUrl) || safeImageUrl(obs?.productImageUrl);
    if (fromObs) return fromObs;
  }
  return null;
}

export function computeUnchangedDays(observations = [], now = Date.now()) {
  const valid = [...(Array.isArray(observations) ? observations : [])]
    .filter((o) => o?.status === 'observed')
    .sort((a, b) => new Date(b.completedAt || b.scheduledAt || 0) - new Date(a.completedAt || a.scheduledAt || 0));
  if (valid.length === 0) return null;
  const lastChange = valid.find((o) => o.direction === 'increase' || o.direction === 'decrease' || o.direction === 'initial') || valid[valid.length - 1];
  const changeMs = new Date(lastChange.completedAt || lastChange.scheduledAt).getTime();
  if (!Number.isFinite(changeMs)) return null;
  return Math.max(0, Math.floor(((typeof now === 'number' ? now : new Date(now).getTime()) - changeMs) / DAY_MS));
}

export function buildEcommerceLadderData({ group, currentMonitorId }) {
  const listings = Array.isArray(group?.listings) ? group.listings : [];
  const currency = group?.currency || 'USD';
  const digits = group?.currencyFractionDigits ?? 2;

  const comparable = listings
    .filter((l) => l.matchStatus !== 'different' && l.currency === currency)
    .map((l) => {
      const val = typeof l.deliveredPriceMinorUnits === 'number'
        ? l.deliveredPriceMinorUnits
        : (typeof l.listedPriceMinorUnits === 'number' ? l.listedPriceMinorUnits : null);
      const outOfStock = l.stockAvailable === false;
      return {
        id: String(l.monitorId),
        label: l.seller || l.websiteDomain || 'Seller',
        value: val,
        isYou: String(l.monitorId) === String(currentMonitorId),
        outOfStock,
        note: outOfStock ? 'Out of stock' : (l.stockAvailable === true ? 'In stock' : null),
      };
    });

  const inStockPriced = comparable.filter((i) => i.value != null && !i.outOfStock);
  const pool = inStockPriced.length > 0 ? inStockPriced : comparable.filter((i) => i.value != null);
  const cheapestVal = pool.length > 0 ? Math.min(...pool.map((i) => i.value)) : null;

  const items = comparable.map((i) => ({
    ...i,
    isCheapest: cheapestVal != null && i.value === cheapestVal && (!i.outOfStock || inStockPriced.length === 0),
  }));

  const sortedPriced = [...pool].sort((a, b) => a.value - b.value);
  const youItem = comparable.find((i) => i.isYou);
  let verdictLead = 'Waiting for comparable prices';
  let verdictSub = `All prices shown in ${currency}.`;

  if (youItem && youItem.value != null && sortedPriced.length === 1) {
    verdictLead = `Tracking ${formatMinorUnits(youItem.value, currency, digits)} at ${youItem.label}`;
    verdictSub = `Add competitor URLs to compare delivered prices in ${currency}.`;
  } else if (youItem && youItem.value != null && cheapestVal != null && sortedPriced.length >= 2) {
    const rank = sortedPriced.findIndex((i) => i.isYou) + 1;
    const diff = youItem.value - cheapestVal;
    const diffText = formatMinorUnits(Math.abs(diff), currency, digits);
    if (diff === 0) {
      verdictLead = `You're ${ordinal(rank > 0 ? rank : 1)} of ${sortedPriced.length}, matching the cheapest price`;
    } else if (diff > 0) {
      verdictLead = `You're ${ordinal(rank > 0 ? rank : sortedPriced.length)} of ${sortedPriced.length}, ${diffText} above the cheapest`;
    } else {
      verdictLead = `You're ${ordinal(1)} of ${sortedPriced.length}, ${diffText} below the next seller`;
    }
    verdictSub = `Delivered prices compared in ${currency}. Out-of-stock sellers are excluded from cheapest.`;
  }

  return { items, currency, digits, verdictLead, verdictSub };
}

export function buildEcommerceTodayMovePill(sellerHistory = [], currency = 'USD', digits = 2, now = Date.now()) {
  const cutoff = (typeof now === 'number' ? now : new Date(now).getTime()) - DAY_MS;
  let best = null;
  for (const seller of Array.isArray(sellerHistory) ? sellerHistory : []) {
    for (const obs of Array.isArray(seller?.observations) ? seller.observations : []) {
      if (obs?.status !== 'observed') continue;
      if (obs.direction !== 'increase' && obs.direction !== 'decrease') continue;
      const t = new Date(obs.completedAt || obs.scheduledAt).getTime();
      if (!Number.isFinite(t) || t < cutoff) continue;
      const pct = Math.abs(Number(obs.priceChangePercent || 0));
      if (!best || pct > best.absPct) {
        best = {
          absPct: pct,
          direction: obs.direction,
          seller: seller.seller || 'Seller',
          pctText: obs.priceChangePercent != null ? `${Math.abs(Number(obs.priceChangePercent))}%` : null,
          priceText: typeof obs.observedPriceMinorUnits === 'number'
            ? formatMinorUnits(obs.observedPriceMinorUnits, currency, digits)
            : null,
        };
      }
    }
  }
  if (!best) return null;
  const arrow = best.direction === 'decrease' ? '−' : '+';
  return {
    id: 'today-move',
    tone: best.direction === 'decrease' ? 'good' : 'warn',
    label: `${best.seller} ${arrow}${best.pctText || 'price change'} today${best.priceText ? ` (${best.priceText})` : ''}`,
    drawerSection: 'history',
  };
}

// ── 4. SSL ───────────────────────────────────────────────────────────────────

export function buildSslSignatureStamps(cert) {
  if (!cert) return [];
  const stamps = [];
  if (cert.trusted === true) stamps.push({ label: 'TRUSTED', tone: 'good' });
  else if (cert.trusted === false) stamps.push({ label: 'UNTRUSTED', tone: 'bad' });

  if (cert.hostnameMatch === true) stamps.push({ label: 'HOSTNAME OK', tone: 'good' });
  else if (cert.hostnameMatch === false) stamps.push({ label: 'HOSTNAME MISMATCH', tone: 'bad' });

  if (cert.tlsProtocol) {
    const legacy = /^TLSv?1(\.0|\.1)?$/i.test(String(cert.tlsProtocol).trim());
    stamps.push({
      label: String(cert.tlsProtocol).replace('TLSv', 'TLS '),
      tone: legacy ? 'warn' : 'good',
    });
  }

  if (cert.isSelfSigned === false) stamps.push({ label: 'NOT SELF-SIGNED', tone: 'good' });
  else if (cert.isSelfSigned === true) stamps.push({ label: 'SELF-SIGNED', tone: 'bad' });

  if (typeof cert.daysRemaining === 'number') {
    if (cert.daysRemaining < 0) stamps.push({ label: 'EXPIRED', tone: 'bad' });
    else if (cert.daysRemaining < 30) stamps.push({ label: 'EXPIRES SOON', tone: 'warn' });
  }
  return stamps;
}

export function buildSslRenewSentence(cert) {
  if (!cert) return 'Waiting for certificate inspection.';
  if (cert.isSelfSigned) return 'Replace this self-signed certificate with a CA-issued certificate.';
  if (cert.hostnameMatch === false) return `Install a certificate that covers ${cert.hostname || 'this domain'}.`;
  if (typeof cert.daysRemaining === 'number' && cert.daysRemaining < 0) {
    return cert.validTo ? `Expired on ${formatShortDate(cert.validTo)} — renew immediately.` : 'Certificate has expired — renew immediately.';
  }
  if (cert.trusted === false) return 'Fix the certificate trust chain so browsers do not show warnings.';
  if (cert.validTo) return `Renew before ${formatShortDate(cert.validTo)} to avoid browser warnings.`;
  return 'Certificate expiry date was not recorded.';
}

export function computeSslSealGrade(cert) {
  if (!cert) return null;
  const graded = gradeCertificate({
    trusted: cert.trusted,
    chainTrusted: cert.chainTrusted,
    hostnameMatch: cert.hostnameMatch,
    isSelfSigned: cert.isSelfSigned,
    daysRemaining: cert.daysRemaining,
    tlsProtocol: cert.tlsProtocol,
    validTo: cert.validTo,
  });
  return graded && graded.isLetterGrade ? { value: graded.value, tone: graded.tone, reason: graded.reason } : null;
}
