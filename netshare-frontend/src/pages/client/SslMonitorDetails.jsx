import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import { actualRefundCredits, certStatusLabel, classifySslHealth, displayTimestamp } from './sslMonitorView';
import { downloadCsv, downloadJson } from './monitorExport';
import { EvidenceChart } from './ResultEvidence';
import ServiceAiInsightCard from '../../components/client/ServiceAiInsightCard';
import './EcommerceMonitors.css';

export default function SslMonitorDetails() {
  const { id } = useParams();
  const { socket } = useSocket();
  const [data, setData] = useState(null);
  const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [stateBusy, setStateBusy] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [revision, setRevision] = useState(0);
  const [runPage, setRunPage] = useState(1);

  const load = useCallback(async signal => {
    setLoading(true);
    setError('');
    try {
      const [cap, response, history] = await Promise.all([
        axiosInstance.get('/tasks/capabilities', { signal }),
        axiosInstance.get(`/ssl-monitors/${encodeURIComponent(id)}?limit=500`, { signal }),
        axiosInstance.get(`/ssl-monitors/${encodeURIComponent(id)}/history?limit=500`, { signal }),
      ]);
      if (!response.data?.monitor || !response.data?.summary) {
        throw new Error('The stored SSL monitor response is incomplete.');
      }
      setCapabilities(cap.data);
      setData({ ...response.data, runs: history.data?.runs || response.data.runs || [] });
    } catch (err) {
      if (err.code !== 'ERR_CANCELED') {
        setError(err.response?.data?.message || err.message || 'Could not load SSL monitor details.');
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return load(controller.signal);
    });
    return () => controller.abort();
  }, [load, revision]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = event => {
      if (!event?.monitorId || event.monitorId === id) setRevision(v => v + 1);
    };
    socket.on('monitor:updated', onMonitorUpdated);
    return () => socket.off('monitor:updated', onMonitorUpdated);
  }, [socket, id]);

  const monitor = data?.monitor;
  const summary = data?.summary;
  const runs = useMemo(() => data?.runs || [], [data]);
  const enabled = capabilities?.sslCertificateMonitorEnabled === true;
  const canPause = monitor?.status === 'active' && enabled;
  const canResume = monitor?.status === 'paused' && enabled;
  const canCancel = ['active', 'paused'].includes(monitor?.status);
  const health = useMemo(() => (monitor ? classifySslHealth(monitor) : null), [monitor]);

  const togglePause = async action => {
    setStateBusy(true);
    setCancelError('');
    try {
      const response = await axiosInstance.put(`/ssl-monitors/${encodeURIComponent(id)}/${action}`);
      if (response.data?.monitor) setData(prev => ({ ...prev, monitor: response.data.monitor }));
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || `Could not ${action} monitor.`);
    } finally {
      setStateBusy(false);
    }
  };

  const cancel = async () => {
    setCancelling(true);
    setCancelError('');
    try {
      const response = await axiosInstance.delete(`/ssl-monitors/${encodeURIComponent(id)}`);
      if (!response.data?.monitor || actualRefundCredits(response.data) == null) {
        throw new Error('Cancellation response did not include the updated refund summary.');
      }
      setData(prev => ({ ...prev, monitor: response.data.monitor }));
      setShowConfirm(false);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Cancellation failed.');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <ClientLayout pageTitle="SSL Monitor Details" pageSubtitle="X.509 certificate verification timeline">
      <main className="ec-page">
        <header className="ps-page-header ec-header">
          <div>
            <p className="ec-kicker">TLS SECURITY / AUDIT HISTORY</p>
            <h1 className="ps-page-title">SSL Monitor Details</h1>
            <p className="ps-page-subtitle">Recorded X.509 validity, CA issuer, SHA-256 fingerprint, and TLS handshake telemetry.</p>
          </div>
          <div className="ec-actions">
            <Link className="ps-btn-dark" to="/client/ssl-monitors">Back to monitors</Link>
            <button className="ps-btn-dark" disabled={loading} onClick={() => setRevision(v => v + 1)}>Refresh</button>
            {monitor && (
              <>
                <button
                  type="button"
                  className="ps-btn-dark"
                  onClick={() => downloadCsv(
                    `ssl-monitor-${monitor._id}.csv`,
                    [
                      'Sequence', 'Status', 'Certificate Status', 'Subject', 'Trusted', 'Days Remaining',
                      'Issuer', 'Valid From', 'Valid To', 'Handshake (ms)', 'Protocol',
                      'SHA-256 Fingerprint', 'Previous Fingerprint', 'Fingerprint Changed', 'Issuer Changed',
                      'Region', 'Credits Charged', 'Timestamp', 'Error',
                    ],
                    runs.map(r => [
                      r.sequence,
                      r.status,
                      r.certificateStatus || '',
                      r.subject || '',
                      r.trusted == null ? '' : (r.trusted ? 'true' : 'false'),
                      r.daysRemaining ?? '',
                      r.issuer || '',
                      r.validFrom || '',
                      r.validTo || '',
                      r.tlsHandshakeMs ?? '',
                      r.tlsProtocol || '',
                      r.fingerprintSha256 || '',
                      r.previousFingerprintSha256 || '',
                      r.fingerprintChanged ? 'true' : 'false',
                      r.issuerChanged ? 'true' : 'false',
                      r.nodeRegion || r.region || '',
                      r.creditsCharged ?? '',
                      r.completedAt || r.scheduledAt || '',
                      r.errorReason || '',
                    ])
                  )}
                >
                  Export CSV
                </button>
                <button type="button" className="ps-btn-dark" onClick={() => downloadJson(`ssl-monitor-${monitor._id}.json`, data)}>
                  Export JSON
                </button>
              </>
            )}
            {canPause && <button className="ps-btn-dark" disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}
            {canResume && <button className="ps-btn-white" disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}
            {canCancel && <button className="ps-btn-danger" onClick={() => setShowConfirm(true)}>Cancel monitor</button>}
          </div>
        </header>

        {error && (
          <div className="ps-alert error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <span>{error}</span>
            <button type="button" className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>Retry</button>
          </div>
        )}
        {cancelError && <div className="ps-alert error" role="alert">{cancelError}</div>}
        {loading && !monitor && <div className="ec-empty">Loading SSL certificate observations…</div>}

        {monitor && (
          <>
            <section className="ec-panel ec-product-heading">
              <div>
                <span className={`ec-status ${monitor.status}`}>{monitor.status?.replaceAll('_', ' ')}</span>
                <h2>{monitor.hostname}</h2>
                <a href={monitor.targetUrl} target="_blank" rel="noreferrer">{monitor.targetUrl}</a>
                <p>{monitor.targetRegion} · every {monitor.intervalMinutes} minutes · warning at &le;{monitor.warningDays} days · {monitor.scheduledRuns} / {monitor.maxRuns} checks{monitor.nextRunAt ? ` · next check: ${displayTimestamp(monitor.nextRunAt)}` : ''}</p>
              </div>
              <div className="ec-current-price">
                <small>CERTIFICATE STATUS</small>
                <strong>{certStatusLabel(monitor.lastCertificateStatus)}</strong>
                <span className={`ec-stock ${monitor.lastTrusted === true ? 'in' : monitor.lastTrusted === false ? 'out' : 'unknown'}`}>
                  {monitor.lastDaysRemaining != null ? `${monitor.lastDaysRemaining} days remaining` : 'Awaiting first TLS probe'}
                </span>
              </div>
            </section>

            {health && (
              <section className={`ec-health-banner is-${health.severity}`} role="status">
                <strong>{health.headline}</strong>
                <p>{health.summary}</p>
                <div className="ec-health-action">
                  <strong>Recommended action:</strong> {health.action}
                </div>
              </section>
            )}

            <ServiceAiInsightCard
              serviceType="SSL_CERTIFICATE_MONITOR"
              targetId={id}
              title="AI SSL Security & Certificate Explanation"
              placeholder="Ask about certificate expiration risk, issuer chain trust, or historical changes..."
            />

            <section className="ec-metrics ec-detail-metrics">
              {[
                ['Completed checks', summary?.measuredChecks],
                ['Failed probes', summary?.failedChecks],
                ['Avg handshake', summary?.averageHandshakeMs != null ? `${summary.averageHandshakeMs} ms` : 'Not recorded'],
                ['P95 handshake', summary?.p95HandshakeMs != null ? `${summary.p95HandshakeMs} ms` : 'Not recorded'],
                ['Credits consumed', monitor.spentCredits],
                ['Credits refunded', monitor.refundedCredits],
              ].map(([label, value]) => (
                <article key={label} className="ec-metric">
                  <span>{label}</span>
                  <strong>{value ?? 'Not recorded'}</strong>
                  <small>Persisted monitor data</small>
                </article>
              ))}
            </section>

            <section className="ec-panel">
              <div className="ec-panel-heading">
                <div><p className="ec-kicker">LATEST CERTIFICATE SNAPSHOT</p><h2>X.509 Details</h2></div>
                <span>{monitor.lastTlsProtocol || 'TLS pending'}</span>
              </div>
              <div className="ec-progress-breakdown" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                <div><span>Subject</span><strong style={{ display: 'block', wordBreak: 'break-all' }}>{monitor.lastSubject || 'Not recorded'}</strong></div>
                <div><span>Issuer</span><strong style={{ display: 'block', wordBreak: 'break-all' }}>{monitor.lastIssuer || 'Not recorded'}</strong></div>
                <div><span>Valid From</span><strong style={{ display: 'block' }}>{displayTimestamp(monitor.lastValidFrom)}</strong></div>
                <div><span>Valid To (Expires)</span><strong style={{ display: 'block' }}>{displayTimestamp(monitor.lastValidTo)}</strong></div>
                <div><span>Hostname Match &amp; Trust</span><strong style={{ display: 'block' }}>{monitor.lastTrusted === true ? 'Trusted & Domain Matched' : monitor.lastTrusted === false ? 'Failed Verification' : 'Pending'}</strong></div>
                <div><span>Next Scheduled Check</span><strong style={{ display: 'block' }}>{monitor.nextRunAt ? displayTimestamp(monitor.nextRunAt) : 'None remaining'}</strong></div>
                {monitor.lastDaysRemaining != null && (() => {
                  const spanDays = (monitor.lastValidFrom && monitor.lastValidTo)
                    ? Math.max(1, Math.round((new Date(monitor.lastValidTo).getTime() - new Date(monitor.lastValidFrom).getTime()) / 86400000))
                    : Math.max(90, Number(monitor.lastDaysRemaining) || 90);
                  const warnPct = Math.min(100, Math.max(2, Math.round(((monitor.warningDays || 30) / spanDays) * 100)));
                  return (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4, flexWrap: 'wrap', gap: 6 }}>
                        <span>Expiration Window ({spanDays}d validity · warn &le;{monitor.warningDays}d at {warnPct}% mark)</span>
                        <strong style={{ color: monitor.lastDaysRemaining <= (monitor.warningDays || 14) ? '#fbbf24' : '#34d399' }}>
                          {monitor.lastDaysRemaining} days remaining
                        </strong>
                      </div>
                      <div style={{ position: 'relative' }}>
                        <progress
                          max={spanDays}
                          value={Math.max(0, Math.min(spanDays, Number(monitor.lastDaysRemaining) || 0))}
                          style={{ width: '100%' }}
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>
              <details style={{ marginTop: 12 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12.5, color: '#94a3b8' }}>
                  Advanced Details (SHA-256 Certificate Fingerprints)
                </summary>
                <code style={{ display: 'block', marginTop: 8, wordBreak: 'break-all', fontSize: 12 }}>
                  Current: {monitor.lastFingerprintSha256 || 'Not recorded'}
                  {monitor.baselineFingerprintSha256 && monitor.baselineFingerprintSha256 !== monitor.lastFingerprintSha256
                    ? ` | Baseline: ${monitor.baselineFingerprintSha256}`
                    : ''}
                </code>
              </details>
            </section>

            {(() => {
              const changeEvents = runs.filter(r => r.fingerprintChanged || r.issuerChanged);
              return (
                <section className="ec-panel">
                  <div className="ec-panel-heading">
                    <div><p className="ec-kicker">CERTIFICATE ROTATION &amp; TRUST TIMELINE</p><h2>Historical Certificate Changes</h2></div>
                    <span>{changeEvents.length} rotation / issuer change(s) detected</span>
                  </div>
                  {changeEvents.length === 0 ? (
                    <div className="ec-empty">No certificate fingerprint or issuer changes detected relative to the baseline snapshot.</div>
                  ) : (
                    <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 8, fontSize: 13 }}>
                      {changeEvents.map(ev => (
                        <li key={ev._id || ev.sequence}>
                          <strong>Check #{ev.sequence}</strong> ({displayTimestamp(ev.completedAt || ev.scheduledAt)}) —{' '}
                          {ev.issuerChanged ? `Issuer changed to ${ev.issuer || 'unknown'}` : 'Certificate fingerprint rotated'}{' '}
                          (status: {ev.certificateStatus || ev.status})
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })()}

            <section className="ec-panel ec-budget-progress">
              <div className="ec-panel-heading">
                <div><p className="ec-kicker">RESERVATION &amp; SCHEDULE</p><h2>Budget and check progress</h2></div>
                <span>{monitor.status?.replaceAll('_', ' ')}</span>
              </div>
              <div className="ec-progress-row">
                <div><span>Credits consumed</span><strong>{monitor.spentCredits} / {monitor.creditBudget} credits</strong></div>
                <progress max={Math.max(1, monitor.creditBudget || 0)} value={Math.min(monitor.spentCredits || 0, monitor.creditBudget || 0)} />
              </div>
              <div className="ec-progress-breakdown">
                <span>Available <strong>{monitor.availableCredits}</strong></span>
                <span>In flight <strong>{monitor.inFlightCredits}</strong></span>
                <span>Refunded <strong>{monitor.refundedCredits}</strong></span>
                <span>Checks scheduled <strong>{monitor.scheduledRuns} / {monitor.maxRuns}</strong></span>
              </div>
            </section>

            <section className="ec-panel">
              <div className="ec-panel-heading">
                <div><p className="ec-kicker">HANDSHAKE LATENCY</p><h2>TLS Handshake Duration Trend</h2></div>
                <span>{runs.filter(r => Number.isFinite(r.tlsHandshakeMs)).length} measured sample(s)</span>
              </div>
              <EvidenceChart
                rows={[...runs].sort((a, b) => a.sequence - b.sequence)}
                valueKey="tlsHandshakeMs"
                label="TLS handshake latency"
                unit="ms"
              />
            </section>

            <section className="ec-panel">
              <div className="ec-panel-heading">
                <div><p className="ec-kicker">EXECUTION EVIDENCE</p><h2>TLS Probe History</h2></div>
                <span>{runs.length} recorded checks</span>
              </div>
              {runs.length ? (
                <>
                  <div className="ec-table-wrap">
                    <table className="ec-table ec-observations">
                      <thead>
                        <tr>
                          <th>Check</th>
                          <th>Time</th>
                          <th>Region</th>
                          <th>Verdict</th>
                          <th>Days left</th>
                          <th>Issuer</th>
                          <th>Handshake</th>
                          <th>Protocol</th>
                          <th>Fingerprint / Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs.slice((runPage - 1) * 25, runPage * 25).map(row => (
                          <tr key={`${row.sequence}-${row.status}`}>
                            <td>#{row.sequence}</td>
                            <td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td>
                            <td>{row.nodeRegion || row.region || monitor.targetRegion || '—'}</td>
                            <td><span className={`ec-status ${row.status}`}>{certStatusLabel(row.certificateStatus || row.status)}</span></td>
                            <td>{row.daysRemaining != null ? `${row.daysRemaining} d` : '—'}</td>
                            <td>{row.issuer || '—'}</td>
                            <td>{Number.isFinite(row.tlsHandshakeMs) ? `${row.tlsHandshakeMs} ms` : '—'}</td>
                            <td>{row.tlsProtocol || '—'}</td>
                            <td>
                              {row.fingerprintSha256 && <code title={row.fingerprintSha256}>{row.fingerprintSha256.slice(0, 16)}…</code>}
                              {row.fingerprintChanged && <small style={{ display: 'block', color: '#f59e0b' }}>Fingerprint rotated</small>}
                              {row.errorReason && <small className="ec-observation-error">{row.errorReason}</small>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {runs.length > 25 && (
                    <div className="ev-pagination" style={{ marginTop: 12 }}>
                      <button type="button" className="ps-btn-dark" disabled={runPage <= 1} onClick={() => setRunPage(p => p - 1)}>Previous</button>
                      <span>Page {runPage} of {Math.ceil(runs.length / 25)} ({runs.length} checks)</span>
                      <button type="button" className="ps-btn-dark" disabled={runPage >= Math.ceil(runs.length / 25)} onClick={() => setRunPage(p => p + 1)}>Next</button>
                    </div>
                  )}
                </>
              ) : (
                <div className="ec-empty">No SSL probe runs have completed yet.</div>
              )}
              <p className="ec-footnote">TLS inspection records the leaf X.509 certificate, issuer, validity window, and trust verdict observed by the exit node on port 443; full OCSP/CRL revocation and intermediate bundle trees are omitted when not returned by the platform socket layer.</p>
            </section>

            {showConfirm && (
              <div className="ec-modal-backdrop" role="presentation">
                <section className="ec-confirm" role="dialog" aria-modal="true" aria-labelledby="ssl-cancel-title">
                  <p className="ec-kicker">CANCEL SSL MONITOR</p>
                  <h2 id="ssl-cancel-title">Stop future TLS certificate checks?</h2>
                  <p>Queued checks will be cancelled and any unspent reserved budget will be refunded atomically to your wallet.</p>
                  <div className="ec-actions">
                    <button className="ps-btn-dark" disabled={cancelling} onClick={() => setShowConfirm(false)}>Keep monitor</button>
                    <button className="ps-btn-danger" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling…' : 'Confirm cancellation'}</button>
                  </div>
                </section>
              </div>
            )}
          </>
        )}
      </main>
    </ClientLayout>
  );
}
