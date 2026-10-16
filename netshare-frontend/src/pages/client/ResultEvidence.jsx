import './ResultEvidence.css';

import { displayMetric, displayDate } from './resultFormatting';

export function Metric({ label, value, note }) {
  return <div className="ev-metric"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}

export function EvidenceChart({ rows = [], valueKey = 'latencyMs', label = 'Response latency', unit = 'ms', demo = false }) {
  const valid = rows.filter(row => typeof row[valueKey] === 'number' && Number.isFinite(row[valueKey]) && row[valueKey] >= 0);
  if (!valid.length) return <div className="ev-chart-empty">No recorded {label.toLowerCase()} samples. A chart will appear after measurements are stored.</div>;
  const max = Math.max(...valid.map(row => row[valueKey]), 1);
  const points = rows.map((row, index) => typeof row[valueKey] === 'number' && Number.isFinite(row[valueKey]) && row[valueKey] >= 0
    ? { x: 48 + index * 710 / Math.max(rows.length - 1, 1), y: 145 - row[valueKey] / max * 115, row } : null);
  const segments = []; let segment = [];
  for (const point of points) { if (point) segment.push(point); else if (segment.length) { segments.push(segment); segment = []; } }
  if (segment.length) segments.push(segment);
  return <figure className="ev-chart"><figcaption><strong>{label}</strong><span>{valid.length} {demo ? 'sample' : 'recorded'} {valid.length === 1 ? 'observation' : 'observations'} / {unit}</span></figcaption>
    <svg viewBox="0 0 800 180" role="img" aria-label={`${label}, ${valid.length} stored samples, maximum ${max} ${unit}`}>
      {[0, 0.5, 1].map(ratio => <g key={ratio}><line x1="48" x2="770" y1={145 - ratio * 115} y2={145 - ratio * 115} className="ev-gridline" /><text x="37" y={149 - ratio * 115} textAnchor="end">{Math.round(ratio * max)}</text></g>)}
      {segments.map((group, index) => <polyline key={index} points={group.map(point => `${point.x},${point.y}`).join(' ')} className="ev-chart-line" />)}
      {points.filter(Boolean).map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="4" className="ev-chart-point"><title>{`Run ${point.row.execution ?? point.row.sequence ?? index + 1}: ${point.row[valueKey]} ${unit} · ${displayDate(point.row.completedAt)}`}</title></circle>)}
      <text x="48" y="172">First recorded run</text><text x="770" y="172" textAnchor="end">Latest recorded run</text>
    </svg><p>Missing samples are left as gaps. The line follows recorded run order.</p>
  </figure>;
}

export function ResultEvidence({ task, evidence }) {
  if (!evidence) return <section className="ev-panel">No normalized result evidence was returned by the API. Refresh after updating the backend.</section>;
  const isDemo = evidence.origin?.kind === 'demo';
  const metrics = evidence.metrics || {};
  const rows = evidence.executions || [];
  const tun = evidence.tun || {};
  const code = evidence.httpStatus;
  return <div className="ev-stack">
    <div className="ev-source"><span className="ev-source-dot" />{evidence.origin?.label || 'Persisted execution record'}<span>{evidence.recordedAt ? `${isDemo ? 'Sample timestamp' : 'Recorded'} ${displayDate(evidence.recordedAt)}` : 'No result recorded'}</span></div>
    {!evidence.hasResult ? <section className="ev-panel" role="status"><h2>{['failed', 'cancelled'].includes(task.status) ? 'Task ended without execution evidence' : 'Waiting for recorded results'}</h2><p>{evidence.error || (['failed', 'cancelled'].includes(task.status) ? 'No result payload was stored. No measurements are available.' : 'Results will appear after the assigned node returns its execution evidence.')}</p></section> : <>
      {evidence.quality === 'legacy_limited' && <div className="ev-notice">Legacy result: detailed execution evidence was not stored. Default summary values are not treated as measurements.</div>}
      <section className="ev-metrics" aria-label="Stored execution metrics">
        <Metric label="HTTP response" value={code == null ? 'Not recorded' : code === 0 ? 'No response' : `HTTP ${code}`} note={code > 0 ? 'Target returned an HTTP response' : 'Reachability not established'} />
        <Metric label="Average latency" value={displayMetric(metrics.averageLatencyMs, 'ms')} note={`${metrics.latencySamples || 0} ${isDemo ? 'sample' : 'recorded'} ${metrics.latencySamples === 1 ? 'measurement' : 'measurements'}`} />
        <Metric label="Latency range" value={metrics.minLatencyMs == null ? 'Not recorded' : `${displayMetric(metrics.minLatencyMs)} – ${displayMetric(metrics.maxLatencyMs, 'ms')}`} />
        <Metric label="Transferred content" value={displayMetric(metrics.transferredBytes, 'bytes')} note="Response body bytes, not TUN traffic" />
      </section>
      {evidence.error && <div className="ev-notice" role="status">{evidence.error}</div>}
      {task.serviceType === 'performance_testing' && <section className="ev-panel"><div className="ev-panel-heading"><h2>Execution performance</h2><span>Average TTFB: {displayMetric(metrics.averageTtfbMs, 'ms')}</span></div><EvidenceChart rows={rows} demo={isDemo} /></section>}
      {task.serviceType === 'accessibility_testing' && <section className="ev-panel"><h2>Accessibility observation</h2><p>{code > 0 ? `The target was reachable and returned HTTP ${code}.` : code === 0 ? 'The request did not receive an HTTP response.' : 'No HTTP reachability evidence was recorded.'} A reachable response can still be an HTTP error.</p><p>Requested region: {task.targetRegion || 'Not recorded'} · Outcome: {evidence.success == null ? 'Not recorded' : evidence.success ? 'Succeeded' : 'Failed'}</p></section>}
      {task.serviceType === 'localization_testing' && <section className="ev-panel"><h2>Localization observations</h2><p>Observed language: {evidence.languages?.length ? evidence.languages.join(', ') : 'Not recorded'}</p><p>These are HTTP Content-Language and HTML lang observations. No location or translation accuracy is inferred.</p><details><summary>Recorded response headers and language metadata</summary><pre>{JSON.stringify(rows.map(row => ({ execution: row.execution, contentType: row.contentType, contentLanguage: row.serviceEvidence?.contentLanguage ?? null, htmlLanguage: row.serviceEvidence?.htmlLanguage ?? null, headers: row.serviceEvidence?.responseHeaders ?? null })), null, 2)}</pre></details></section>}
      <section className="ev-panel"><div className="ev-panel-heading"><h2>Execution history</h2><span>{rows.length} {isDemo ? 'sample' : 'recorded'} {rows.length === 1 ? 'run' : 'runs'}</span></div>{!rows.length ? <p>No individual execution records were stored for this result. Response metadata is shown separately where available.</p> : <div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Run</th><th>Outcome</th><th>HTTP</th><th>Latency</th><th>Bytes</th><th>Recorded time</th><th>Details</th></tr></thead><tbody>{rows.map((row, index) => <tr key={index}><td>#{row.execution}</td><td><span className={`ps-badge ${row.success === true ? 'completed' : row.success === false ? 'failed' : ''}`}>{row.success === true ? 'Succeeded' : row.success === false ? 'Failed' : 'Unknown'}</span></td><td>{row.statusCode === 0 ? 'No response' : row.statusCode ?? 'Not recorded'}</td><td>{displayMetric(row.latencyMs, 'ms')}</td><td>{displayMetric(row.responseSizeBytes)}</td><td>{displayDate(row.completedAt || row.startedAt)}</td><td><details><summary>Technical details</summary><pre>{JSON.stringify(row, null, 2)}</pre></details></td></tr>)}</tbody></table></div>}</section>
      <section className="ev-panel"><h2>Recorded TUN evidence</h2>{tun.samples ? <><div className="ev-metrics"><Metric label="Bytes in" value={displayMetric(tun.bytesInDelta)} /><Metric label="Bytes out" value={displayMetric(tun.bytesOutDelta)} /><Metric label="Packets in" value={displayMetric(tun.packetsInDelta)} /><Metric label="Packets out" value={displayMetric(tun.packetsOutDelta)} /></div><p>{tun.samples} runs contain node-reported TUN deltas. These counters do not independently verify the source IP.</p></> : <p>TUN counters were not persisted in this record. Historical device logs are separate evidence; no byte or packet counts are reconstructed.</p>}</section>
    </>}
  </div>;
}

export function MonitorEvidence({ kind, data, demo = false }) {
  const runs = [...(data?.runs || [])].sort((a, b) => a.sequence - b.sequence);
  const summary = data?.summary || {};
  const uptime = kind === 'uptime';
  const recorded = runs.filter(row => ['completed', 'failed', 'first_observation', 'no_change', 'changed'].includes(row.status));
  return <section className="ev-panel ev-monitor-evidence"><div className="ev-panel-heading"><h2>{uptime ? 'Availability and latency history' : 'Content observation timeline'}</h2><span>{demo ? 'DEMO DATA / sample monitor history' : 'Persisted monitor records'}</span></div>
    {uptime && <p>{summary.successfulChecks ?? 'Not recorded'} successful checks · {summary.unavailableChecks ?? 'Not recorded'} unavailable checks. HTTP mismatches count as downtime.</p>}
    {uptime && <EvidenceChart rows={runs.map(row => ({ ...row, latencyMs: row.responseLatencyMs }))} label="Probe latency" demo={demo} />}
    {!uptime && <p>Changes compare SHA-256 hashes of recorded responses. Textual diffs are not available.</p>}
    {recorded.length ? <ol className="ev-timeline">{[...recorded].reverse().map(row => <li key={row._id || row.sequence}><span className={`ev-timeline-dot ${row.status === 'failed' || uptime && row.availabilitySuccess === false ? 'is-failed' : ''}`} /><div><strong>Check #{row.sequence} · {uptime ? row.status === 'failed' ? 'Failed' : row.availabilitySuccess ? 'Available' : 'Unavailable' : row.status.replaceAll('_', ' ')}</strong><span>{displayDate(row.completedAt)} · {row.nodeRegion || row.region || 'Region not recorded'}</span>{row.contentHash && <code title={row.contentHash}>{row.contentHash}</code>}{row.errorReason && <p>{row.errorReason}</p>}</div></li>)}</ol> : <p>No completed or failed checks have been recorded.</p>}
  </section>;
}
