import './ResultEvidence.css';

import { displayMetric, displayDate } from './resultFormatting';
import { formatSslExpiration } from './sslMonitorView';
import JsonStructuredViewer from '../../components/client/JsonStructuredViewer';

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
        <Metric label="Exit country" value={evidence.observedExitCountry || 'Not recorded'} note={evidence.observedExitCountryCode ? `ISO code: ${evidence.observedExitCountryCode}` : 'Country not detected'} />
      </section>
      {evidence.error && <div className="ev-notice" role="status">{evidence.error}</div>}
      {task.serviceType === 'performance_testing' && (() => {
        const hasSocketPhases =
          metrics.averageDnsLookupMs != null ||
          metrics.averageTcpConnectMs != null ||
          metrics.averageTlsHandshakeMs != null ||
          metrics.averageContentDownloadMs != null;
        const failureEntries = Object.entries(metrics.failureBreakdown || {});
        const sampleCount = metrics.latencySamples || 0;
        return (
          <section className="ev-panel">
            <div className="ev-panel-heading">
              <h2>Execution performance</h2>
              <span>
                {metrics.successRatePercent != null ? `Success rate: ${metrics.successRatePercent}% · ` : ''}
                TTFB: {displayMetric(metrics.averageTtfbMs, 'ms')} · Node exit: {evidence.observedExitCountry || 'Unspecified'}
              </span>
            </div>
            <div className="ev-metrics" style={{ marginBottom: 14 }}>
              <Metric label="Success rate" value={metrics.successRatePercent != null ? `${metrics.successRatePercent}%` : 'Not recorded'} note={`${metrics.successfulExecutions || 0}/${metrics.recordedExecutions || 0} requests`} />
              {metrics.medianLatencyMs != null && <Metric label="Median latency" value={displayMetric(metrics.medianLatencyMs, 'ms')} />}
              {metrics.consistencyScorePercent != null && <Metric label="Consistency" value={`${metrics.consistencyScorePercent}%`} note={metrics.stdDevLatencyMs != null ? `σ ${metrics.stdDevLatencyMs} ms` : undefined} />}
              {metrics.percentilesMeaningful || (sampleCount >= 2 && metrics.p95LatencyMs != null) ? <Metric label="p95 Latency" value={displayMetric(metrics.p95LatencyMs, 'ms')} /> : null}
              {metrics.percentilesMeaningful || (sampleCount >= 2 && metrics.p99LatencyMs != null) ? <Metric label="p99 Latency" value={displayMetric(metrics.p99LatencyMs, 'ms')} /> : null}
              <Metric label="Throughput" value={metrics.throughputBytesPerSec != null ? `${Math.round(metrics.throughputBytesPerSec).toLocaleString()} B/s` : 'Not recorded'} />
            </div>
            {hasSocketPhases && (
              <div className="ev-metrics" style={{ marginBottom: 14 }}>
                {metrics.averageDnsLookupMs != null && <Metric label="DNS lookup (avg)" value={displayMetric(metrics.averageDnsLookupMs, 'ms')} />}
                {metrics.averageTcpConnectMs != null && <Metric label="TCP connect (avg)" value={displayMetric(metrics.averageTcpConnectMs, 'ms')} />}
                {metrics.averageTlsHandshakeMs != null && <Metric label="TLS handshake (avg)" value={displayMetric(metrics.averageTlsHandshakeMs, 'ms')} />}
                {metrics.averageTtfbMs != null && <Metric label="TTFB (avg)" value={displayMetric(metrics.averageTtfbMs, 'ms')} />}
                {metrics.averageContentDownloadMs != null && <Metric label="Content download (avg)" value={displayMetric(metrics.averageContentDownloadMs, 'ms')} />}
              </div>
            )}
            {failureEntries.length > 0 && (
              <div className="ev-notice" role="status" style={{ marginBottom: 12 }}>
                <strong>Failure categories:</strong>{' '}
                {failureEntries.map(([cat, n]) => `${cat.replaceAll('_', ' ')} (${n})`).join(' · ')}
              </div>
            )}
            <p className="ev-note" style={{ marginBottom: 12 }}>
              {hasSocketPhases
                ? 'Measures Android HTTP/socket timings (DNS, TCP, TLS, TTFB, download) over active tunnel — does not represent browser page load or Web Vitals.'
                : 'Measures Android HttpClient request timings over active tunnel — does not isolate DNS/TCP/TLS sockets separately or browser Web Vitals (LCP/CLS/INP).'}
            </p>
            {sampleCount >= 2 ? (
              <>
                {!metrics.percentilesMeaningful && (
                  <p className="ev-note" style={{ marginBottom: 10 }}>
                    Percentiles (p95/p99) require at least 5 repeated observations (currently {sampleCount}).
                  </p>
                )}
                <EvidenceChart rows={rows} demo={isDemo} />
                {metrics.ttfbSamples >= 2 && (
                  <div style={{ marginTop: 14 }}>
                    <EvidenceChart rows={rows} valueKey="ttfbMs" label="Time to first byte (TTFB)" demo={isDemo} />
                  </div>
                )}
              </>
            ) : (
              <p className="ev-note">Trend charts and latency percentiles require at least 2 repeated requests (5+ for p95/p99).</p>
            )}
          </section>
        );
      })()}
      {task.serviceType === 'accessibility_testing' && (() => {
        const latestAcc = [...rows].reverse().find(r => r.serviceEvidence)?.serviceEvidence || null;
        const a11ySummary = evidence.accessibilitySummary || {};
        const a11yIssues = Array.isArray(a11ySummary.issues) ? a11ySummary.issues : [];
        const checks = [
          latestAcc?.hasHtmlLang,
          latestAcc?.hasDocumentTitle,
          latestAcc?.hasMainLandmark,
          latestAcc?.hasViewportMeta,
          latestAcc?.hasH1Heading,
        ].filter(v => typeof v === 'boolean');
        const passedChecks = checks.filter(Boolean).length;
        const passedPct = checks.length ? Math.round((passedChecks / checks.length) * 100) : null;
        return <section className="ev-panel">
          <h2>Accessibility observation</h2>
          <p>{code > 0 ? `The target was reachable and returned HTTP ${code}.` : code === 0 ? 'The request did not receive an HTTP response.' : 'No HTTP reachability evidence was recorded.'} A reachable response can still be an HTTP error.</p>
          <p>Requested country: {task.targetRegion || 'Not recorded'} · Observed exit country: {evidence.observedExitCountry || 'Not recorded'}{evidence.observedExitCountryCode ? ` (${evidence.observedExitCountryCode})` : ''} · Outcome: {evidence.success == null ? 'Not recorded' : evidence.success ? 'Succeeded' : 'Failed'}</p>
          {passedPct !== null && (
            <div style={{ marginTop: 12, marginBottom: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                <span>Static Structural Checks Passed ({passedChecks} / {checks.length})</span>
                <strong>{passedPct}%</strong>
              </div>
              <progress max={checks.length} value={passedChecks} style={{ width: '100%' }} />
            </div>
          )}
          {latestAcc && (latestAcc.hasHtmlLang !== undefined || latestAcc.hasDocumentTitle !== undefined || latestAcc.imageCount !== undefined) && (
            <div className="ev-metrics" style={{ marginTop: 12 }}>
              <Metric label="HTML lang attribute" value={latestAcc.hasHtmlLang === true ? 'Present' : latestAcc.hasHtmlLang === false ? 'Missing' : 'Not recorded'} />
              <Metric label="Document <title>" value={latestAcc.hasDocumentTitle === true ? 'Present' : latestAcc.hasDocumentTitle === false ? 'Missing' : 'Not recorded'} />
              <Metric label="<main> landmark" value={latestAcc.hasMainLandmark === true ? 'Present' : latestAcc.hasMainLandmark === false ? 'Missing' : 'Not recorded'} />
              <Metric label="<h1> heading" value={latestAcc.hasH1Heading === true ? 'Present' : latestAcc.hasH1Heading === false ? 'Missing' : 'Not recorded'} />
              <Metric label="Viewport <meta>" value={latestAcc.hasViewportMeta === true ? 'Present' : latestAcc.hasViewportMeta === false ? 'Missing' : 'Not recorded'} />
              <Metric label="Images missing alt" value={latestAcc.imageCount != null ? `${latestAcc.imagesMissingAlt ?? 0} / ${latestAcc.imageCount}` : 'Not recorded'} />
              {(a11ySummary.navCount > 0 || latestAcc.navCount > 0) && <Metric label="<nav> landmarks" value={String(a11ySummary.navCount ?? latestAcc.navCount)} />}
              {(a11ySummary.unlabeledFormFields > 0 || latestAcc.unlabeledFormFields > 0) && <Metric label="Unlabeled form fields" value={String(a11ySummary.unlabeledFormFields ?? latestAcc.unlabeledFormFields)} />}
              {(a11ySummary.positiveTabIndexCount > 0 || latestAcc.positiveTabIndexCount > 0) && <Metric label="Positive tabindex" value={String(a11ySummary.positiveTabIndexCount ?? latestAcc.positiveTabIndexCount)} />}
            </div>
          )}
          {a11yIssues.length > 0 && (
            <div className="ev-notice" role="status" style={{ marginTop: 12 }}>
              <strong>Detected Static HTML Issues:</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {a11yIssues.map((issue, idx) => <li key={idx}>{issue}</li>)}
              </ul>
            </div>
          )}
          <p className="ev-note" style={{ marginTop: 10 }}>Static HTML response inspection only — does not execute client-side JavaScript or compute visual CSS color contrast.</p>
        </section>;
      })()}
      {task.serviceType === 'localization_testing' && (() => {
        const l10nSummary = evidence.localizationSummary || {};
        const l10nWarnings = Array.isArray(l10nSummary.warnings) ? l10nSummary.warnings : [];
        const latestL10n = [...rows].reverse().find(r => r.serviceEvidence)?.serviceEvidence || null;
        return <section className="ev-panel">
        <div className="ev-panel-heading"><h2>Localization observations</h2><span>Observed language: {evidence.languages?.length ? evidence.languages.join(', ') : 'Not recorded'}</span></div>
        <p>HTTP Content-Language, HTML lang/dir, and hreflang observations collected by the regional exit node.</p>
        <div className="ev-metrics" style={{ marginTop: 10, marginBottom: 10 }}>
          <Metric label="HTML lang" value={latestL10n?.htmlLanguage || l10nSummary.htmlLanguages?.[0] || 'Not declared'} />
          <Metric label="Content-Language" value={latestL10n?.contentLanguage || l10nSummary.contentLanguages?.[0] || 'Not declared'} />
          <Metric label="Text direction" value={latestL10n?.textDirection || l10nSummary.textDirection || 'Not declared'} />
          <Metric label="Hreflang alternates" value={String(l10nSummary.hreflangCount ?? latestL10n?.hreflangCount ?? 0)} />
        </div>
        {l10nWarnings.length > 0 && (
          <div className="ev-notice" role="status" style={{ marginTop: 8 }}>
            {l10nWarnings.map((w, idx) => <div key={idx}>{w}</div>)}
          </div>
        )}
        {rows.length > 0 && (
          <div className="ev-table-scroll" style={{ marginTop: 10 }}>
            <table className="ev-table">
              <thead><tr><th>Run</th><th>Content-Type</th><th>Content-Language</th><th>HTML lang</th><th>Meta lang</th><th>Dir</th><th>Hreflang</th></tr></thead>
              <tbody>
                {rows.map((row, idx) => (
                  <tr key={idx}>
                    <td>#{row.execution ?? idx + 1}</td>
                    <td>{row.contentType || '—'}</td>
                    <td>{row.serviceEvidence?.contentLanguage || '—'}</td>
                    <td>{row.serviceEvidence?.htmlLanguage || '—'}</td>
                    <td>{row.serviceEvidence?.metaLanguage || '—'}</td>
                    <td>{row.serviceEvidence?.textDirection || '—'}</td>
                    <td>{row.serviceEvidence?.hreflangCount ?? '—'}{Array.isArray(row.serviceEvidence?.hreflangLocales) && row.serviceEvidence.hreflangLocales.length > 0 ? ` (${row.serviceEvidence.hreflangLocales.join(', ')})` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="ev-note" style={{ marginTop: 10 }}>Static HTTP header and HTML inspection only — does not evaluate client-side i18n bundles or translation quality.</p>
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--ps-text-secondary)' }}>Advanced Details (Response Headers &amp; Localization Metadata)</summary>
          <div style={{ marginTop: 10 }}>
            <JsonStructuredViewer
              title="Localization Headers"
              data={rows.map(row => ({
                execution: row.execution,
                contentType: row.contentType,
                contentLanguage: row.serviceEvidence?.contentLanguage ?? null,
                htmlLanguage: row.serviceEvidence?.htmlLanguage ?? null,
                metaLanguage: row.serviceEvidence?.metaLanguage ?? null,
                textDirection: row.serviceEvidence?.textDirection ?? null,
                hreflangCount: row.serviceEvidence?.hreflangCount ?? null,
                hreflangLocales: row.serviceEvidence?.hreflangLocales ?? [],
              }))}
              advancedLabel="Raw Localization JSON"
            />
          </div>
        </details>
      </section>;
      })()}
      {task.serviceType === 'SSL_CERTIFICATE_CHECK' && evidence.sslCheck && <section className="ev-panel">
        <div className="ev-panel-heading"><h2>SSL / TLS Certificate Evidence</h2><span>{evidence.sslCheck.tlsProtocol || 'TLS'} · {evidence.sslCheck.hostname}:{evidence.sslCheck.port || 443}</span></div>
        <div className="ev-metrics">
          <Metric label="Trust status" value={evidence.sslCheck.trusted ? 'Trusted' : 'Untrusted / Alert'} />
          <Metric
            label="Validity"
            value={formatSslExpiration({
              lastCertificateStatus:
                evidence.sslCheck.daysRemaining != null && evidence.sslCheck.daysRemaining < 0
                  ? 'expired'
                  : 'valid',
              lastDaysRemaining: evidence.sslCheck.daysRemaining,
              lastValidTo: evidence.sslCheck.validTo,
            })}
          />
          <Metric label="TLS handshake" value={displayMetric(evidence.sslCheck.tlsHandshakeMs, 'ms')} />
          <Metric label="Valid from" value={displayDate(evidence.sslCheck.validFrom)} />
          <Metric label="Valid until" value={displayDate(evidence.sslCheck.validTo)} />
        </div>
        {evidence.sslCheck.daysRemaining != null && (
          <div style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
              <span>Certificate Remaining Validity</span>
              <strong>
                {formatSslExpiration({
                  lastCertificateStatus: evidence.sslCheck.daysRemaining < 0 ? 'expired' : 'valid',
                  lastDaysRemaining: evidence.sslCheck.daysRemaining,
                  lastValidTo: evidence.sslCheck.validTo,
                })}
              </strong>
            </div>
            <progress max={365} value={Math.max(0, Math.min(365, Number(evidence.sslCheck.daysRemaining) || 0))} style={{ width: '100%' }} />
          </div>
        )}
        {evidence.sslCheck.trustError && <div className="ev-notice" role="status">{evidence.sslCheck.trustError}</div>}
        <p className="ev-note" style={{ marginTop: 10 }}>Leaf X.509 certificate and platform TLS handshake verification on port 443; full OCSP/CRL revocation status is outside static probe scope.</p>
        <div className="ev-table-scroll" style={{ marginTop: 12 }}>
          <table className="ev-table">
            <tbody>
              <tr><th>Subject</th><td style={{ wordBreak: 'break-all' }}>{evidence.sslCheck.subject || 'Not recorded'}</td></tr>
              <tr><th>Issuer</th><td style={{ wordBreak: 'break-all' }}>{evidence.sslCheck.issuer || 'Not recorded'}</td></tr>
              <tr><th>SHA-256 Fingerprint</th><td style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>{evidence.sslCheck.fingerprintSha256 || 'Not recorded'}</td></tr>
            </tbody>
          </table>
        </div>
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--ps-text-secondary)' }}>Advanced Details (Certificate Technical Data)</summary>
          <div style={{ marginTop: 10 }}>
            <JsonStructuredViewer
              title="X.509 Certificate Metadata"
              data={{
                hostname: evidence.sslCheck.hostname,
                port: evidence.sslCheck.port || 443,
                tlsProtocol: evidence.sslCheck.tlsProtocol,
                trusted: evidence.sslCheck.trusted,
                subject: evidence.sslCheck.subject,
                issuer: evidence.sslCheck.issuer,
                validFrom: evidence.sslCheck.validFrom,
                validTo: evidence.sslCheck.validTo,
                daysRemaining: evidence.sslCheck.daysRemaining,
                fingerprintSha256: evidence.sslCheck.fingerprintSha256,
              }}
              advancedLabel="Raw Certificate JSON"
            />
          </div>
        </details>
      </section>}
      <section className="ev-panel"><div className="ev-panel-heading"><h2>Execution history</h2><span>{rows.length} {isDemo ? 'sample' : 'recorded'} {rows.length === 1 ? 'run' : 'runs'}</span></div>{!rows.length ? <p>No individual execution records were stored for this result. Response metadata is shown separately where available.</p> : <div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Run</th><th>Outcome</th><th>HTTP</th><th>Latency</th><th>TTFB</th><th>Bytes</th><th>Recorded time</th><th>Advanced Details</th></tr></thead><tbody>{rows.map((row, index) => <tr key={index}><td>#{row.execution}</td><td><span className={`ps-badge ${row.success === true ? 'completed' : row.success === false ? 'failed' : ''}`}>{row.success === true ? 'Succeeded' : row.success === false ? 'Failed' : 'Unknown'}</span></td><td>{row.statusCode === 0 ? 'No response' : row.statusCode ?? 'Not recorded'}</td><td>{displayMetric(row.latencyMs, 'ms')}</td><td>{displayMetric(row.ttfbMs, 'ms')}</td><td>{displayMetric(row.responseSizeBytes)}</td><td>{displayDate(row.completedAt || row.startedAt)}</td><td><details><summary>Structured metadata</summary><div style={{ marginTop: 6, minWidth: 260 }}><JsonStructuredViewer title={null} data={row} advancedLabel="Raw JSON" /></div></details></td></tr>)}</tbody></table></div>}</section>
      <details className="ev-panel" open={Boolean(tun.samples)}><summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 15 }}>Advanced Network Diagnostics (Interface Counters)</summary><div style={{ marginTop: 10 }}>{tun.samples ? <><div className="ev-metrics"><Metric label="Bytes in" value={displayMetric(tun.bytesInDelta)} /><Metric label="Bytes out" value={displayMetric(tun.bytesOutDelta)} /><Metric label="Packets in" value={displayMetric(tun.packetsInDelta)} /><Metric label="Packets out" value={displayMetric(tun.packetsOutDelta)} /></div><p>{tun.samples} runs contain node-reported traffic deltas. These counters do not independently verify the source IP.</p></> : <p>Interface traffic counters were not persisted in this record. No synthetic byte or packet counts are reconstructed.</p>}</div></details>
    </>}
  </div>;
}

export function MonitorEvidence({ kind, data, demo = false }) {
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
