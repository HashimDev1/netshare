/** Monitor history evidence (Track B). Moved unchanged from ResultEvidence.jsx, which re-exports it. */
import '../ResultEvidence.css';
import { displayDate } from '../resultFormatting';
import EvidenceChart from '../EvidenceChart';

export default function MonitorEvidence({ kind, data, demo = false }) {
  const runs = [...(data?.runs || [])].sort((a, b) => a.sequence - b.sequence);
  const summary = data?.summary || {};
  const uptime = kind === 'uptime';
  const recorded = runs.filter(row => ['completed', 'failed', 'first_observation', 'no_change', 'changed'].includes(row.status));
  return <section className="ev-panel ev-monitor-evidence"><div className="ev-panel-heading"><h2>{uptime ? 'Availability and latency history' : 'Content observation timeline'}</h2><span>{demo ? 'DEMO DATA / sample monitor history' : 'Persisted monitor records'}</span></div>
    {uptime && <p>{summary.successfulChecks ?? 'Not recorded'} successful checks · {summary.unavailableChecks ?? 'Not recorded'} unavailable checks · Coverage: {summary.monitoringCoveragePercent != null ? `${summary.monitoringCoveragePercent}%` : 'N/A'}.</p>}
    {uptime && (recorded.length >= 2 ? <EvidenceChart rows={runs.map(row => ({ ...row, latencyMs: row.responseLatencyMs }))} label="Probe latency" demo={demo} /> : <p className="ev-note">At least 2 checks are required before plotting a latency trend chart.</p>)}
    {!uptime && <p>Changes compare SHA-256 hashes of recorded responses; bounded 2 KiB baseline vs latest response snippets are shown when recorded.</p>}
    {!uptime && (recorded.length >= 2 ? <EvidenceChart rows={runs.map(row => ({ ...row, latencyMs: row.responseLatencyMs }))} label="Content probe latency" demo={demo} /> : <p className="ev-note">At least 2 checks are required before plotting a latency trend chart.</p>)}
    {recorded.length ? <ol className="ev-timeline">{[...recorded].reverse().map(row => <li key={row._id || row.sequence}><span className={`ev-timeline-dot ${row.status === 'failed' || uptime && row.availabilitySuccess === false ? 'is-failed' : ''}`} /><div><strong>Check #{row.sequence} · {uptime ? row.status === 'failed' ? 'Failed' : row.availabilitySuccess ? 'Available' : 'Unavailable' : row.status.replaceAll('_', ' ')}</strong><span>{displayDate(row.completedAt)} · {row.nodeRegion || row.region || 'Region not recorded'}</span>{row.contentHash && <code title={row.contentHash}>{row.contentHash}</code>}{row.errorReason && <p>{row.errorReason}</p>}</div></li>)}</ol> : <p>No completed or failed checks have been recorded.</p>}
  </section>;
}
