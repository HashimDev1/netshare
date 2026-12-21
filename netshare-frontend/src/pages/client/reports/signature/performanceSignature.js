/**
 * First screen of the performance report. Pure: no React, no I/O.
 *
 * mode is the first entry of availablePerformanceModes(): 'both' | 'dev' | 'lab' | 'net'.
 * With 'both' every number comes from the real device; the lab only appears in the comparison sentence.
 */
import {
  GOOGLE_THRESHOLDS,
  buildBrowserVerdict,
  buildPerformanceIssues,
  buildVerdict,
  formatVital,
  gradePerformance,
  resolveTtfb,
  withMedianTtfb,
} from '../../performanceReport.js';
import { isMeasured } from '../../resultScoring.js';
import { resolvePlurals, secondsText } from './text.js';

const measured = (value) => (isMeasured(value) && value >= 0 ? value : null);
const usesDevice = (mode) => mode === 'dev' || mode === 'both';

const GAUGES = [
  { id: 'lcp', key: 'lcpMs', label: 'until the main content appears', technical: 'LCP', max: 8000 },
  { id: 'tbt', key: 'tbtMs', deviceKey: 'tbtApproxMs', label: 'too busy to react to a tap', technical: 'TBT', max: 1200, estimatedOnDevice: true },
  { id: 'cls', key: 'cls', label: 'how much the page jumps', technical: 'CLS', max: 0.5 },
];

/** Gauges for the metrics this run measured. A missing metric has no gauge. */
export const buildPerformanceGauges = ({ mode, pageLoad = null, cloudPerformance = null } = {}) => {
  if (mode === 'net') return [];
  const device = usesDevice(mode);
  const metrics = (device ? pageLoad : cloudPerformance)?.metrics || {};
  return GAUGES.map((gauge) => {
    const value = measured(metrics[device && gauge.deviceKey ? gauge.deviceKey : gauge.key]);
    if (value === null) return null;
    const limits = GOOGLE_THRESHOLDS[gauge.key];
    return {
      id: gauge.id,
      value,
      display: formatVital(gauge.key, value, { approx: device && gauge.estimatedOnDevice === true }),
      max: gauge.max,
      thresholds: { good: limits.good, warn: limits.warn },
      label: gauge.label,
      caption: `Good under ${limits.goodText}`,
      technical: gauge.technical,
    };
  }).filter(Boolean);
};

const limitsInSeconds = (key) => ({ good: GOOGLE_THRESHOLDS[key].good / 1000, warn: GOOGLE_THRESHOLDS[key].warn / 1000 });
const marker = (id, label, technical, ms, thresholds = null) => {
  const value = measured(ms);
  return { id, label, technical, seconds: value === null ? null : value / 1000, ...(thresholds ? { thresholds } : {}) };
};

/** Timeline of the page load. Network-only runs say that the paint times were not measured. */
export const buildPerformanceRibbon = ({ mode, pageLoad = null, cloudPerformance = null, metrics = {}, executions = [] } = {}) => {
  if (mode === 'net') {
    const ttfb = resolveTtfb(metrics, executions).value;
    const samples = Number.isInteger(metrics?.latencySamples) ? metrics.latencySamples : 0;
    const total = measured(samples >= 2 ? metrics.medianLatencyMs : metrics?.averageLatencyMs);
    // The ribbon rounds to 0.1 s, which hides the difference between two fast answers.
    const exact = (name, ms) => (measured(ms) === null ? name : `${name}, ${Math.round(ms)} ms`);
    return {
      title: 'How the server answered',
      // At least one second wide: on a shorter scale a fast answer would sit at the far end, as if it were slow.
      max: 1,
      markers: [
        marker('ttfb', 'Server starts to answer', exact('TTFB', ttfb), ttfb, limitsInSeconds('ttfbMs')),
        marker('fcp', 'first text on screen', 'FCP', null),
        marker('lcp', 'main content on screen', 'LCP', null),
        marker('done', 'Whole answer received', exact('Total', total), total),
      ],
    };
  }
  const device = usesDevice(mode);
  const m = (device ? pageLoad : cloudPerformance)?.metrics || {};
  return {
    title: device ? 'How the page loaded on a real phone' : 'How the page loaded in the lab',
    max: null,
    markers: [
      marker('ttfb', 'Server starts to answer', 'TTFB', m.ttfbMs, limitsInSeconds('ttfbMs')),
      marker('fcp', 'First text appears', 'FCP', m.fcpMs, limitsInSeconds('fcpMs')),
      marker('lcp', 'Main content appears', 'LCP', m.lcpMs, limitsInSeconds('lcpMs')),
      device
        ? marker('loaded', 'Fully loaded', 'Load event', m.loadMs)
        // The lab reports no load event. Time to Interactive is another moment, so it keeps its own name.
        : marker('tti', 'Ready to use', 'Time to Interactive', m.ttiMs),
    ],
  };
};

/** Sentence that compares the device with the lab; null unless both measured the main content. */
export const compareWithLab = ({ pageLoad = null, cloudPerformance = null } = {}) => {
  const device = measured(pageLoad?.metrics?.lcpMs);
  const lab = measured(cloudPerformance?.metrics?.lcpMs);
  if (device === null || lab === null) return null;
  const difference = device - lab;
  if (Math.abs(difference) < 100) return `About the same as in the cloud lab (${secondsText(lab)}).`;
  return `${secondsText(Math.abs(difference))} ${difference > 0 ? 'slower' : 'faster'} than in the cloud lab (${secondsText(lab)}).`;
};

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const SEVERITY_TONE = { high: 'bad', medium: 'warn', low: 'neutral' };

/** Findings with the largest saving first, then by severity. */
export const rankOpportunities = (issues = [], cloudPerformance = null) => {
  const audits = [...(cloudPerformance?.opportunities || []), ...(cloudPerformance?.diagnostics || [])];
  const savings = new Map(audits.map((audit) => [`lab:${audit?.id}`, measured(audit?.savingsMs) || 0]));
  return issues
    .map((issue, index) => ({ issue, index, savingsMs: savings.get(issue.id) || 0 }))
    .sort((a, b) => b.savingsMs - a.savingsMs
      || (SEVERITY_RANK[a.issue.severity] ?? 3) - (SEVERITY_RANK[b.issue.severity] ?? 3)
      || a.index - b.index)
    .map(({ issue, savingsMs }) => ({ ...issue, savingsMs }));
};

/** The three most useful findings and "N more". `finished` is false when nothing was measured. */
export const buildPerformancePills = (issues = [], cloudPerformance = null, { max = 3, finished = true } = {}) => {
  const ranked = rankOpportunities(issues, cloudPerformance);
  if (!ranked.length) return finished ? [{ id: 'none', tone: 'good', label: 'No problems found', drawerSection: 'opportunities' }] : [];
  const pills = ranked.slice(0, max).map((issue) => {
    // Device checks are named after the passing state ("Images are under 200 KB"), so show what was observed.
    const text = String(issue.id).startsWith('dev:') && issue.observed ? resolvePlurals(issue.observed) : issue.title;
    return {
      id: issue.id,
      tone: SEVERITY_TONE[issue.severity] || 'neutral',
      label: issue.savingsMs >= 50 ? `${text}, saves about ${secondsText(issue.savingsMs)}` : text,
      drawerSection: 'opportunities',
    };
  });
  if (ranked.length > max) pills.push({ id: 'more', tone: 'neutral', label: `${ranked.length - max} more`, drawerSection: 'opportunities' });
  return pills;
};

/** The real screenshot of this run: the device picture first, else the lab picture, else null. */
export const pickPerformanceScreenshot = ({ mode, pageLoad = null, cloudPerformance = null } = {}) => {
  if (mode === 'net') return null;
  if (usesDevice(mode) && pageLoad?.finalScreenshotArtifact?.artifactId) {
    return { source: 'device', artifact: pageLoad.finalScreenshotArtifact, dataUri: null, caption: 'The page on the real phone at the end of the test' };
  }
  const data = cloudPerformance?.finalScreenshot;
  if (typeof data === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(data)) {
    return { source: 'lab', artifact: null, dataUri: data, caption: 'The page in the cloud lab at the end of the test' };
  }
  return null;
};

/** Seal, lead sentence and explanation. `ctx` is derivePerformanceContext(data). */
export const buildPerformanceVerdict = ({ mode, ctx, conclusion = null } = {}) => {
  const { pageLoad, cloudPerformance, pageLoadAnalysis, metrics, executions, httpStatus, task } = ctx;
  const place = ctx.exitCountry || ctx.requestedRegion;
  if (mode === 'net') {
    const { grade } = gradePerformance(withMedianTtfb(metrics, executions), httpStatus);
    const verdict = buildVerdict({ metrics, httpStatus, grade, conclusion, region: ctx.locationLabel, taskStatus: task?.status });
    return {
      seal: { value: grade, caption: 'Server grade' },
      lead: verdict.headline,
      // The shared text still points to the old Evidence tab.
      sub: verdict.explanation.replace('See the Evidence tab', 'See "Execution details"'),
    };
  }
  const verdict = buildBrowserVerdict({ mode, pageLoad, cloudPerformance, pageLoadAnalysis, locationLabel: place });
  const device = usesDevice(mode);
  const estimated = device && isMeasured(pageLoadAnalysis?.estimatedScore?.score);
  const lcp = secondsText(device ? pageLoad?.metrics?.lcpMs : cloudPerformance?.metrics?.lcpMs);
  let lead = verdict.headline;
  if (lcp) {
    lead = device
      ? `Visitors${place ? ` in ${place}` : ''} wait ${lcp} for the main content`
      : `The lab measured ${lcp} to the main content`;
  }
  const labSub = cloudPerformance?.strategy
    ? `Google's test computer loaded the ${cloudPerformance.strategy} page. Real visitors may see different times.`
    : "Measured on Google's test computer. Real visitors may see different times.";
  return {
    seal: { value: verdict.grade, caption: verdict.score === null ? 'Speed grade' : `${estimated ? '~' : ''}${Math.round(verdict.score)} of 100` },
    lead,
    sub: device ? (compareWithLab({ pageLoad, cloudPerformance }) || verdict.explanation) : labSub,
  };
};

/** Everything the first screen needs, from the GET /tasks/:id response. */
export const buildPerformanceSignature = ({ data, ctx, mode, finished = true }) => {
  const { pageLoad, cloudPerformance, pageLoadAnalysis, metrics, executions, httpStatus } = ctx;
  const issues = buildPerformanceIssues({ mode, cloudPerformance, pageLoadAnalysis, metrics, httpStatus, executions, performanceAnalysis: data?.performanceAnalysis });
  const recorded = Number.isInteger(metrics?.recordedExecutions) ? metrics.recordedExecutions : 0;
  return {
    verdict: buildPerformanceVerdict({ mode, ctx, conclusion: data?.performanceAnalysis?.conclusion }),
    gauges: buildPerformanceGauges({ mode, pageLoad, cloudPerformance }),
    ribbon: buildPerformanceRibbon({ mode, pageLoad, cloudPerformance, metrics, executions }),
    // "No problems found" needs at least one finished measurement.
    pills: buildPerformancePills(issues, cloudPerformance, { finished: finished && (mode !== 'net' || recorded > 0) }),
    screenshot: pickPerformanceScreenshot({ mode, pageLoad, cloudPerformance }),
  };
};

/**
 * A hybrid run stores the phone result and the lab result in two tasks of one group. Returns the phone's
 * response with the lab result added, or the same object when there is nothing to add.
 */
export const mergeHybridPerformance = (data, siblings = []) => {
  const own = data?.result;
  if (!own?.pageLoad || own.cloudPerformance) return data;
  const cloud = siblings.find((item) => item?.task?.targetUrl === data.task?.targetUrl && item?.result?.cloudPerformance?.metrics);
  return cloud ? { ...data, result: { ...own, cloudPerformance: cloud.result.cloudPerformance } } : data;
};
