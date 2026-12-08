import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import { actualRefundCredits, certStatusLabel, classifySslHealth, displayTimestamp, formatIssuerShort, formatSslExpiration } from './sslMonitorView';
import { downloadCsv, downloadJson } from './monitorExport';
import { EvidenceChart } from './ResultEvidence';
import ServiceAiInsightCard from '../../components/client/ServiceAiInsightCard';
import ServiceResultActionsBar from '../../components/client/ServiceResultActionsBar';
import ServiceResultShell from '../../components/client/ServiceResultShell';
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
  const [activeTab, setActiveTab] = useState('overview');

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
    <ClientLayout pageTitle="SSL Certificate Intelligence" pageSubtitle="Certificate status, expiration & TLS checks">
      <main className="ec-page">
        {error && (
          <div className="ps-alert error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span>{error}</span>
            <button type="button" className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>Retry</button>
          </div>
        )}
        {cancelError && <div className="ps-alert error" role="alert" style={{ marginBottom: 14 }}>{cancelError}</div>}
        {loading && !monitor && <div className="ec-empty">Loading SSL certificate observations…</div>}

        {monitor && (() => {
          const obsStatus = certStatusLabel(monitor.lastCertificateStatus);
          const obsTone = monitor.lastCertificateStatus === 'valid'
            ? 'good'
            : ['expiring_soon', 'changed', 'pending'].includes(monitor.lastCertificateStatus)
              ? 'warn'
              : 'bad';
          const scheduleNotice = monitor.status === 'budget_exhausted'
            ? 'New scheduled checks are paused because this monitor reached its credit limit. The last observed certificate status below does not mean the certificate became invalid.'
            : monitor.status === 'paused'
              ? 'Scheduled checks are currently paused.'
              : null;
          const changeEvents = runs.filter(r => r.fingerprintChanged || r.issuerChanged);

          return (
            <ServiceResultShell
              backTo="/client/ssl-monitors"
              backLabel="SSL Monitors"
              serviceTitle="SSL Certificate Intelligence"
              targetTitle={monitor.hostname}
              targetUrl={monitor.targetUrl}
              statusLabel={obsStatus}
              statusTone={obsTone}
              scheduleNotice={scheduleNotice}
              lastExecutedAt={monitor.lastRunAt ? displayTimestamp(monitor.lastRunAt) : 'Pending first check'}
              region={monitor.targetRegion}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              headerActions={
                <>
                  <button type="button" className="ps-btn-dark" disabled={loading} onClick={() => setRevision(v => v + 1)}>Refresh</button>
                  {canPause && <button type="button" className="ps-btn-dark" disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}
                  {canResume && <button type="button" className="ps-btn-white" disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}
                  {canCancel && <button type="button" className="ps-btn-danger" onClick={() => setShowConfirm(true)}>Cancel</button>}
                </>
              }
              metrics={[
                { label: 'Certificate Status', value: obsStatus, tone: obsTone },
                { label: 'Expires In', value: formatSslExpiration(monitor.lastDaysRemaining, monitor.lastCertificateStatus, monitor.lastValidTo), tone: monitor.lastDaysRemaining != null && monitor.lastDaysRemaining <= (monitor.warningDays || 14) ? 'warn' : 'neutral' },
                { label: 'Completed Checks', value: summary?.measuredChecks ?? monitor.completedRuns ?? 0 },
                { label: 'Monitor State', value: monitor.status?.replaceAll('_', ' ') || 'Active' },
              ]}
              actionsBar={
                <ServiceResultActionsBar
                  serviceType="SSL_CERTIFICATE_MONITOR"
                  targetId={id}
                  title={`SSL Security: ${monitor.hostname}`}
                  objective={`Inspect TLS/SSL certificate trust, expiry countdown, and remediation posture for ${monitor.hostname}.`}
                  askAiPrompt={`Explain the SSL certificate status and any expiration or trust warnings for ${monitor.hostname}.`}
                  executedAt={monitor.lastRunAt || monitor.updatedAt}
                  region={monitor.targetRegion}
                  nodeEvidence={`${summary?.measuredChecks || 0} TLS check(s)`}
                  onExport={() => downloadJson(`ssl-monitor-${monitor._id}.json`, data)}
                  exportLabel="Export JSON"
                  limitations={[
                    'A valid TLS certificate confirms transport identity and encryption only; it does not mean the website application is completely secure.',
                  ]}
                />
              }
            >
              {activeTab === 'overview' && (
                <div style={{ display: 'grid', gap: 16 }}>
                  {health && (
                    <section className={`ec-health-banner is-${health.severity}`} role="status" style={{ marginBottom: 0 }}>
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
                    targetLabel={monitor.hostname}
                  />

                  {monitor.lastDaysRemaining != null && (() => {
                    const spanDays = (monitor.lastValidFrom && monitor.lastValidTo)
                      ? Math.max(1, Math.round((new Date(monitor.lastValidTo).getTime() - new Date(monitor.lastValidFrom).getTime()) / 86400000))
                      : Math.max(90, Number(monitor.lastDaysRemaining) || 90);
                    return (
                      <section className="ec-panel">
                        <div className="ec-panel-heading">
                          <div><h2>Expiration Window</h2></div>
                          <strong style={{ color: monitor.lastDaysRemaining <= (monitor.warningDays || 14) ? '#fbbf24' : '#34d399' }}>
                            {formatSslExpiration(monitor.lastDaysRemaining, monitor.lastCertificateStatus, monitor.lastValidTo)}
                          </strong>
                        </div>
                        <progress
                          max={spanDays}
                          value={Math.max(0, Math.min(spanDays, Number(monitor.lastDaysRemaining) || 0))}
                          style={{ width: '100%' }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ps-text-secondary)', marginTop: 6 }}>
                          <span>Issued: {displayTimestamp(monitor.lastValidFrom)}</span>
                          <span>Expires: {displayTimestamp(monitor.lastValidTo)}</span>
                        </div>
                      </section>
                    );
                  })()}
                </div>
              )}

              {activeTab === 'details' && (
                <div style={{ display: 'grid', gap: 16 }}>
                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Certificate Summary</h2></div>
                      <span>{monitor.lastTlsProtocol || 'TLS pending'}</span>
                    </div>
                    <div className="ec-progress-breakdown" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                      <div><span>Subject</span><strong style={{ display: 'block', wordBreak: 'break-all' }}>{monitor.lastSubject || 'Not recorded'}</strong></div>
                      <div><span>Issuer</span><strong style={{ display: 'block', wordBreak: 'break-all' }} title={monitor.lastIssuer || ''}>{formatIssuerShort(monitor.lastIssuer)}</strong></div>
                      <div><span>Valid From</span><strong style={{ display: 'block' }}>{displayTimestamp(monitor.lastValidFrom)}</strong></div>
                      <div><span>Valid To</span><strong style={{ display: 'block' }}>{displayTimestamp(monitor.lastValidTo)}</strong></div>
                      <div><span>Hostname Validation</span><strong style={{ display: 'block' }}>{monitor.lastTrusted === true ? 'Trusted & Domain Matched' : monitor.lastTrusted === false ? 'Failed Verification' : 'Pending'}</strong></div>
                      <div><span>Next Scheduled Check</span><strong style={{ display: 'block' }}>{monitor.nextRunAt ? displayTimestamp(monitor.nextRunAt) : 'None remaining'}</strong></div>
                    </div>
                  </section>

                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Certificate Changes</h2></div>
                      <span>{changeEvents.length} change(s)</span>
                    </div>
                    {changeEvents.length === 0 ? (
                      <div className="ec-empty">No certificate fingerprint or issuer changes detected against the baseline.</div>
                    ) : (
                      <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 8, fontSize: 13 }}>
                        {changeEvents.map(ev => (
                          <li key={ev._id || ev.sequence}>
                            <strong>Check #{ev.sequence}</strong> ({displayTimestamp(ev.completedAt || ev.scheduledAt)}) —{' '}
                            {ev.issuerChanged ? `Issuer changed to ${ev.issuer || 'unknown'}` : 'Certificate fingerprint rotated'}{' '}
                            ({ev.certificateStatus || ev.status})
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              )}

              {activeTab === 'history' && (
                <div style={{ display: 'grid', gap: 16 }}>
                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>TLS Handshake Duration</h2></div>
                      <span>{runs.filter(r => Number.isFinite(r.tlsHandshakeMs)).length} measured check(s)</span>
                    </div>
                    <EvidenceChart
                      rows={[...runs].sort((a, b) => a.sequence - b.sequence)}
                      valueKey="tlsHandshakeMs"
                      label="TLS handshake latency"
                      unit="ms"
                    />
                  </section>

                  <section className="ec-panel ec-budget-progress">
                    <div className="ec-panel-heading">
                      <div><h2>Check Progress</h2></div>
                      <span>{monitor.scheduledRuns} / {monitor.maxRuns} checks</span>
                    </div>
                    <div className="ec-progress-row">
                      <div><span>Credits used</span><strong>{monitor.spentCredits} / {monitor.creditBudget} credits</strong></div>
                      <progress max={Math.max(1, monitor.creditBudget || 0)} value={Math.min(monitor.spentCredits || 0, monitor.creditBudget || 0)} />
                    </div>
                  </section>
                </div>
              )}

              {activeTab === 'evidence' && (
                <div style={{ display: 'grid', gap: 16 }}>
                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Technical Certificate Signatures</h2></div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="ps-btn-dark"
                          onClick={() => downloadCsv(
                            `ssl-monitor-${monitor._id}.csv`,
                            ['Sequence', 'Status', 'Certificate Status', 'Subject', 'Trusted', 'Days Remaining', 'Issuer', 'Valid From', 'Valid To', 'Handshake (ms)', 'Protocol', 'SHA-256 Fingerprint', 'Region', 'Timestamp', 'Error'],
                            runs.map(r => [r.sequence, r.status, r.certificateStatus || '', r.subject || '', r.trusted ?? '', r.daysRemaining ?? '', r.issuer || '', r.validFrom || '', r.validTo || '', r.tlsHandshakeMs ?? '', r.tlsProtocol || '', r.fingerprintSha256 || '', r.nodeRegion || r.region || '', r.completedAt || r.scheduledAt || '', r.errorReason || ''])
                          )}
                        >
                          Export CSV
                        </button>
                      </div>
                    </div>
                    <code style={{ display: 'block', wordBreak: 'break-all', fontSize: 12, color: '#cbd5e1' }}>
                      Current SHA-256: {monitor.lastFingerprintSha256 || 'Not recorded'}
                      {monitor.baselineFingerprintSha256 && monitor.baselineFingerprintSha256 !== monitor.lastFingerprintSha256
                        ? `\nBaseline SHA-256: ${monitor.baselineFingerprintSha256}`
                        : ''}
                    </code>
                  </section>

                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Probe History</h2></div>
                      <span>{runs.length} recorded check(s)</span>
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
                            <span>Page {runPage} of {Math.ceil(runs.length / 25)}</span>
                            <button type="button" className="ps-btn-dark" disabled={runPage >= Math.ceil(runs.length / 25)} onClick={() => setRunPage(p => p + 1)}>Next</button>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="ec-empty">No SSL probe runs have completed yet.</div>
                    )}
                    <p className="ec-footnote">TLS inspection records the leaf X.509 certificate, issuer, validity window, and trust verdict observed by the exit node on port 443.</p>
                  </section>
                </div>
              )}

              {showConfirm && (
                <div className="ec-modal-backdrop" role="presentation">
                  <section className="ec-confirm" role="dialog" aria-modal="true" aria-labelledby="ssl-cancel-title">
                    <h2 id="ssl-cancel-title">Stop future TLS certificate checks?</h2>
                    <p>Queued checks will be cancelled and any unspent reserved budget will be refunded to your wallet.</p>
                    <div className="ec-actions">
                      <button className="ps-btn-dark" disabled={cancelling} onClick={() => setShowConfirm(false)}>Keep monitor</button>
                      <button className="ps-btn-danger" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling…' : 'Confirm cancellation'}</button>
                    </div>
                  </section>
                </div>
              )}
            </ServiceResultShell>
          );
        })()}
      </main>
    </ClientLayout>
  );
}
