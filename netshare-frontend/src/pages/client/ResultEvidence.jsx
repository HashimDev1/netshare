import './ResultEvidence.css';

import { displayMetric, displayDate } from './resultFormatting';
import JsonStructuredViewer from '../../components/client/JsonStructuredViewer';
import EvidenceChart from './EvidenceChart';
import PerformanceEvidence from './reports/evidence/PerformanceEvidence';
import AccessibilityEvidence from './reports/evidence/AccessibilityEvidence';
import LocalizationEvidence from './reports/evidence/LocalizationEvidence';
import SslEvidence from './reports/evidence/SslEvidence';

export function Metric({ label, value, note }) {
  return <div className="ev-metric"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}

// Moved to its own module so PerformanceReport can use it without a circular import;
// re-exported here so existing imports keep working.
export { EvidenceChart };

export function ResultEvidence({ task, evidence, hideSummaryStrip = false }) {
  if (!evidence) return <section className="ev-panel">No normalized result evidence was returned by the API. Refresh after updating the backend.</section>;
  const isDemo = evidence.origin?.kind === 'demo';
  const metrics = evidence.metrics || {};
  const rows = evidence.executions || [];
  const tun = evidence.tun || {};
  const code = evidence.httpStatus;
  // Performance renders its own per-run table and technical evidence (PerformanceDetails).
  const isPerformance = task.serviceType === 'performance_testing';
  return <div className="ev-stack">
    {!hideSummaryStrip && (
      <div className="ev-source"><span className="ev-source-dot" />{evidence.origin?.label || 'Persisted execution record'}<span>{evidence.recordedAt ? `${isDemo ? 'Sample timestamp' : 'Recorded'} ${displayDate(evidence.recordedAt)}` : 'No result recorded'}</span></div>
    )}
    {!evidence.hasResult ? <section className="ev-panel" role="status"><h2>{['failed', 'cancelled'].includes(task.status) ? 'Task ended without execution evidence' : 'Waiting for recorded results'}</h2><p>{evidence.error || (['failed', 'cancelled'].includes(task.status) ? 'No result payload was stored. No measurements are available.' : 'Results will appear after the assigned node returns its execution evidence.')}</p></section> : <>
      {!hideSummaryStrip && evidence.quality === 'legacy_limited' && <div className="ev-notice">Legacy result: detailed execution evidence was not stored. Default summary values are not treated as measurements.</div>}
      {!hideSummaryStrip && (
        <section className="ev-metrics" aria-label="Stored execution metrics">
          <Metric label="HTTP response" value={code == null ? 'Not recorded' : code === 0 ? 'No response' : `HTTP ${code}`} note={code > 0 ? 'Target returned an HTTP response' : 'Reachability not established'} />
          <Metric label="Average latency" value={displayMetric(metrics.averageLatencyMs, 'ms')} note={`${metrics.latencySamples || 0} ${isDemo ? 'sample' : 'recorded'} ${metrics.latencySamples === 1 ? 'measurement' : 'measurements'}`} />
          <Metric label="Latency range" value={metrics.minLatencyMs == null ? 'Not recorded' : `${displayMetric(metrics.minLatencyMs)} – ${displayMetric(metrics.maxLatencyMs, 'ms')}`} />
          <Metric label="Transferred content" value={displayMetric(metrics.transferredBytes, 'bytes')} note="Response body bytes" />
          <Metric label="Exit country" value={evidence.observedExitCountry || 'Not recorded'} note={evidence.observedExitCountryCode ? `ISO code: ${evidence.observedExitCountryCode}` : 'Country not detected'} />
        </section>
      )}
      {evidence.error && <div className="ev-notice" role="status">{evidence.error}</div>}
      {task.serviceType === 'performance_testing' && <PerformanceEvidence task={task} evidence={evidence} demo={isDemo} />}
      {task.serviceType === 'accessibility_testing' && <AccessibilityEvidence task={task} evidence={evidence} />}
      {task.serviceType === 'localization_testing' && <LocalizationEvidence evidence={evidence} hideSummaryStrip={hideSummaryStrip} />}
      {task.serviceType === 'SSL_CERTIFICATE_CHECK' && <SslEvidence evidence={evidence} hideSummaryStrip={hideSummaryStrip} />}
      {!isPerformance && <section className="ev-panel"><div className="ev-panel-heading"><h2>Execution history</h2><span>{rows.length} {isDemo ? 'sample' : 'recorded'} {rows.length === 1 ? 'run' : 'runs'}</span></div>{!rows.length ? <p>No individual execution records were stored for this result.</p> : <div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Run</th><th>Outcome</th><th>HTTP</th><th>Latency</th><th>TTFB</th><th>Bytes</th><th>Recorded time</th></tr></thead><tbody>{rows.map((row, index) => <tr key={index}><td>#{row.execution}</td><td><span className={`ps-badge ${row.success === true ? 'completed' : row.success === false ? 'failed' : ''}`}>{row.success === true ? 'Succeeded' : row.success === false ? 'Failed' : 'Unknown'}</span></td><td>{row.statusCode === 0 ? 'No response' : row.statusCode ?? 'Not recorded'}</td><td>{displayMetric(row.latencyMs, 'ms')}</td><td>{displayMetric(row.ttfbMs, 'ms')}</td><td>{displayMetric(row.responseSizeBytes)}</td><td>{displayDate(row.completedAt || row.startedAt)}</td></tr>)}</tbody></table></div>}</section>}
      {!isPerformance && (Boolean(tun.samples) || rows.length > 0) && (
        <details className="ev-panel">
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5, color: 'var(--ps-text-secondary)' }}>Advanced network &amp; raw execution diagnostics</summary>
          <div style={{ marginTop: 12, display: 'grid', gap: 14 }}>
            {tun.samples ? (
              <div>
                <div className="ev-metrics">
                  <Metric label="Bytes in" value={displayMetric(tun.bytesInDelta)} />
                  <Metric label="Bytes out" value={displayMetric(tun.bytesOutDelta)} />
                  <Metric label="Packets in" value={displayMetric(tun.packetsInDelta)} />
                  <Metric label="Packets out" value={displayMetric(tun.packetsOutDelta)} />
                </div>
                <p className="ev-note">{tun.samples} runs contain node-reported traffic deltas.</p>
              </div>
            ) : null}
            {rows.length > 0 && (
              <JsonStructuredViewer title="Raw Execution Records" data={rows} advancedLabel="Raw JSON" />
            )}
          </div>
        </details>
      )}
    </>}
  </div>;
}

// Monitor history evidence moved to monitors/MonitorEvidence.jsx; re-exported so existing imports keep working.
export { default as MonitorEvidence } from './monitors/MonitorEvidence';
