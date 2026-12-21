import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  SSL_SCOPE_LIMIT,
  SSL_TABS,
  actualRefundCredits,
  buildSslTimelineEvents,
  certStatusLabel,
  displayTimestamp,
  normalizeSslCert,
} from './sslMonitorView';
import { downloadCsv, downloadJson, triggerBlobDownload } from './monitorExport';
import ServiceAiInsightCard from '../../components/client/ServiceAiInsightCard';
import ServiceResultActionsBar from '../../components/client/ServiceResultActionsBar';
import ServiceResultShell from '../../components/client/ServiceResultShell';
import JsonStructuredViewer from '../../components/client/JsonStructuredViewer';
import {
  SslCertificateCard,
  SslEventsCard,
  SslHandshakeChart,
  SslLifetimeBar,
  SslOverviewLayout,
  SslProbeTable,
} from './monitors/ssl/SslSharedComponents';
import '../../styles/clientShared.css';
import './SslMonitorDetails.css';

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
  const [checkingNow, setCheckingNow] = useState(false);
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertSaved, setAlertSaved] = useState('');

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
  const cert = useMemo(() => normalizeSslCert({ monitor }), [monitor]);
  const events = useMemo(() => buildSslTimelineEvents({ monitor, runs }), [monitor, runs]);
  const latestRun = runs.length > 0 ? [...runs].sort((a, b) => (b.sequence || 0) - (a.sequence || 0))[0] : null;
  const storeLabel = latestRun?.observedConnectionClass === 'cloud' || monitor?.executionMode === 'cloud'
    ? 'platform certificate store'
    : "Android's certificate store";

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

  const handleCheckNow = async () => {
    try {
      setCheckingNow(true);
      setCancelError('');
      await axiosInstance.post(`/ssl-monitors/${encodeURIComponent(id)}/check-now`);
      setRevision(v => v + 1);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Could not schedule immediate SSL check.');
    } finally {
      setCheckingNow(false);
    }
  };

  const handleDownloadReport = async format => {
    try {
      const res = await axiosInstance.get(`/ssl-monitors/${encodeURIComponent(id)}/report?format=${format}`, { responseType: 'blob' });
      const mimeMap = {
        pdf: 'application/pdf',
        html: 'text/html;charset=utf-8',
        csv: 'text/csv;charset=utf-8',
        json: 'application/json;charset=utf-8',
      };
      triggerBlobDownload(`netshare-ssl-${monitor?.hostname || id}.${format}`, res.data, mimeMap[format] || 'application/octet-stream');
    } catch (err) {
      setCancelError(err.response?.data?.message || `Failed to export ${format.toUpperCase()} report.`);
    }
  };

  const handleExportCsv = () => {
    if (!monitor) return;
    downloadCsv(
      `ssl-monitor-${monitor._id}.csv`,
      ['Sequence', 'Status', 'Certificate Status', 'Subject', 'Trusted', 'Days Remaining', 'Issuer', 'Valid From', 'Valid To', 'Handshake (ms)', 'Protocol', 'SHA-256 Fingerprint', 'Region', 'Timestamp', 'Error'],
      runs.map(r => [r.sequence, r.status, r.certificateStatus || '', r.subject || '', r.trusted ?? '', r.daysRemaining ?? '', r.issuer || '', r.validFrom || '', r.validTo || '', r.tlsHandshakeMs ?? '', r.tlsProtocol || '', r.fingerprintSha256 || '', r.nodeRegion || r.region || '', r.completedAt || r.scheduledAt || '', r.errorReason || ''])
    );
  };

  const handleAlertPrefToggle = async (key, value) => {
    if (!monitor) return;
    try {
      setAlertBusy(true);
      setAlertSaved('');
      const nextPrefs = { ...(monitor.alertPreferences || {}), [key]: value };
      const res = await axiosInstance.put(`/ssl-monitors/${encodeURIComponent(id)}/alerts`, { alertPreferences: nextPrefs });
      if (res.data?.monitor) {
        setData(prev => ({ ...prev, monitor: res.data.monitor }));
        setAlertSaved('Alert preferences saved.');
      }
    } catch (err) {
      setCancelError(err.response?.data?.message || 'Could not update SSL alert preferences.');
    } finally {
      setAlertBusy(false);
    }
  };

  const btnStyle = { height: 32, fontSize: 12 };

  return (
    <ClientLayout pageTitle="SSL Certificate Intelligence" pageSubtitle="Certificate status, expiration & TLS checks">
      <main className="rp-ssl-page">
        {error && (
          <div className="ps-alert error rp-ssl-alert-bar" role="alert">
            <span>{error}</span>
            <button type="button" className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>Retry</button>
          </div>
        )}
        {cancelError && <div className="ps-alert error" role="alert" style={{ marginBottom: 14 }}>{cancelError}</div>}
        {loading && !monitor && <p className="rp-ssl-empty">Loading SSL certificate observations…</p>}

        {monitor && (() => {
          const effectiveStatus = monitor.lastAnalysisStatus || monitor.lastCertificateStatus;
          const obsStatus = certStatusLabel(effectiveStatus);
          const obsTone = ['valid', 'renewed'].includes(effectiveStatus)
            ? 'good'
            : ['expiring_soon', 'changed', 'pending'].includes(effectiveStatus)
              ? 'warn'
              : 'bad';
          const scheduleNotice = monitor.status === 'budget_exhausted'
            ? 'New scheduled checks are paused because this monitor reached its credit limit. The last observed certificate status below does not mean the certificate became invalid.'
            : monitor.status === 'paused'
              ? 'Scheduled checks are currently paused.'
              : null;

          const leadingActions = (
            <>
              <button type="button" className="ps-btn-white ps-no-print" style={btnStyle} onClick={() => handleDownloadReport('pdf')}>
                <Download size={13} /> Download report
              </button>
              <button type="button" className="ps-btn-dark ps-no-print" style={btnStyle} onClick={() => setActiveTab('certificate')}>
                Alert settings
              </button>
              {monitor.status === 'active' && monitor.inFlightRuns === 0 && enabled && (
                <button type="button" className="ps-btn-dark ps-no-print" style={btnStyle} disabled={checkingNow} onClick={handleCheckNow}>
                  {checkingNow ? 'Checking…' : 'Check Now'}
                </button>
              )}
              {canPause && (
                <button type="button" className="ps-btn-dark ps-no-print" style={btnStyle} disabled={stateBusy} onClick={() => togglePause('pause')}>
                  {stateBusy ? 'Pausing…' : 'Pause'}
                </button>
              )}
              {canResume && (
                <button type="button" className="ps-btn-dark ps-no-print" style={btnStyle} disabled={stateBusy} onClick={() => togglePause('resume')}>
                  {stateBusy ? 'Resuming…' : 'Resume'}
                </button>
              )}
              {canCancel && (
                <button type="button" className="ps-btn-danger ps-no-print" style={btnStyle} onClick={() => setShowConfirm(true)}>
                  Cancel
                </button>
              )}
            </>
          );

          return (
            <ServiceResultShell
              backTo="/client/ssl-monitors"
              backLabel="SSL Monitors"
              serviceTitle="SSL Certificate Monitoring"
              reportTitle={monitor.hostname}
              targetTitle={monitor.hostname}
              targetUrl={monitor.targetUrl}
              statusLabel={obsStatus}
              statusTone={obsTone}
              sourceSummary={`Port 443 · ${summary?.measuredChecks || 0} check(s)`}
              costSummary={`${monitor.spentCredits ?? 0} credits spent`}
              scheduleNotice={scheduleNotice}
              lastExecutedAt={monitor.lastRunAt ? displayTimestamp(monitor.lastRunAt) : 'Pending first check'}
              region={monitor.targetRegion}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              tabs={SSL_TABS}
              headerActions={
                <ServiceResultActionsBar
                  compact
                  serviceType="SSL_CERTIFICATE_MONITOR"
                  targetId={id}
                  title={`SSL Security: ${monitor.hostname}`}
                  objective={`Inspect TLS/SSL certificate trust, expiry countdown, and remediation posture for ${monitor.hostname}.`}
                  askAiPrompt={`Explain the SSL certificate status and any expiration or trust warnings for ${monitor.hostname}.`}
                  leadingActions={leadingActions}
                  moreExports={[
                    { id: 'csv', label: 'Probes CSV', onClick: handleExportCsv },
                    { id: 'html', label: 'HTML report', onClick: () => handleDownloadReport('html') },
                    { id: 'refresh', label: 'Refresh', onClick: () => setRevision(v => v + 1) },
                  ]}
                  onExport={() => downloadJson(`ssl-monitor-${monitor._id}.json`, data)}
                  exportLabel="Export JSON"
                />
              }
              footnote={SSL_SCOPE_LIMIT}
            >
              {activeTab === 'overview' && (
                <SslOverviewLayout
                  cert={cert}
                  lastCheckText={monitor.lastRunAt ? displayTimestamp(monitor.lastRunAt) : null}
                  storeLabel={storeLabel}
                  events={events}
                >
                  {summary?.missedIntervals > 0 && (
                    <div className="ns-report-notice" role="status">
                      {summary.missedIntervals} scheduled SSL check(s) delayed or missed ({summary.monitoringCoveragePercent ?? 0}% coverage) due to offline node windows or infrastructure sleep.
                    </div>
                  )}

                  <ServiceAiInsightCard
                    compact
                    title="AI summary"
                    serviceType="SSL_CERTIFICATE_MONITOR"
                    targetId={id}
                    targetLabel={monitor.hostname}
                  />
                </SslOverviewLayout>
              )}

              {activeTab === 'certificate' && (
                <div className="rp-ssl-stack">
                  <SslLifetimeBar cert={cert} />
                  <SslCertificateCard cert={cert} title="Certificate details" showFullMeta showAllSans />

                  <section className="rp-ssl-card" aria-label="Alert settings">
                    <div className="rp-ssl-card-head">
                      <h3 className="rp-ssl-card-title">Alert settings</h3>
                      {alertSaved && <span className="rp-ssl-saved">{alertSaved}</span>}
                    </div>
                    <div className="rp-ssl-prefs">
                      <label>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnExpiringSoon !== false} onChange={e => handleAlertPrefToggle('notifyOnExpiringSoon', e.target.checked)} />
                        <span>Expiring soon</span>
                      </label>
                      <label>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnExpired !== false} onChange={e => handleAlertPrefToggle('notifyOnExpired', e.target.checked)} />
                        <span>Expired certificate</span>
                      </label>
                      <label>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnHostnameMismatch !== false} onChange={e => handleAlertPrefToggle('notifyOnHostnameMismatch', e.target.checked)} />
                        <span>Hostname mismatch</span>
                      </label>
                      <label>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnRenewal !== false} onChange={e => handleAlertPrefToggle('notifyOnRenewal', e.target.checked)} />
                        <span>Certificate renewals</span>
                      </label>
                      <label>
                        <input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.emailEnabled !== false} onChange={e => handleAlertPrefToggle('emailEnabled', e.target.checked)} />
                        <span>Email alerts</span>
                      </label>
                    </div>
                  </section>

                  <SslEventsCard items={events} />
                </div>
              )}

              {activeTab === 'history' && (
                <div className="rp-ssl-stack">
                  <SslHandshakeChart runs={runs} title="TLS handshake time" />

                  <SslProbeTable
                    runs={runs}
                    defaultRegion={monitor.targetRegion}
                    page={runPage}
                    onPageChange={setRunPage}
                    headerRight={
                      runs.length > 0 && (
                        <button type="button" className="ps-btn-dark" style={btnStyle} onClick={handleExportCsv}>
                          Export CSV
                        </button>
                      )
                    }
                  />

                  <section className="rp-ssl-card" aria-label="Check progress">
                    <div className="rp-ssl-card-head">
                      <h3 className="rp-ssl-card-title">Check progress</h3>
                      <span className="rp-ssl-card-meta">{monitor.scheduledRuns} / {monitor.maxRuns} checks</span>
                    </div>
                    <div className="rp-ssl-progress-head">
                      <span>Credits used</span>
                      <strong>{monitor.spentCredits} / {monitor.creditBudget} credits</strong>
                    </div>
                    <progress
                      className="rp-ssl-progress"
                      max={Math.max(1, monitor.creditBudget || 0)}
                      value={Math.min(monitor.spentCredits || 0, monitor.creditBudget || 0)}
                    />
                  </section>
                </div>
              )}

              {activeTab === 'evidence' && (
                <div className="rp-ssl-stack">
                  <section className="rp-ssl-card" aria-label="Certificate evidence">
                    <h3 className="rp-ssl-card-title">Certificate fingerprints &amp; scope</h3>
                    <dl className="rp-ssl-dl">
                      <dt>Current SHA-256</dt>
                      <dd style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}>
                        {monitor.lastFingerprintSha256 || 'Not recorded'}
                      </dd>
                      {monitor.baselineFingerprintSha256 && monitor.baselineFingerprintSha256 !== monitor.lastFingerprintSha256 && (
                        <>
                          <dt>Baseline SHA-256</dt>
                          <dd style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}>
                            {monitor.baselineFingerprintSha256}
                          </dd>
                        </>
                      )}
                      <dt>Port</dt>
                      <dd>443</dd>
                      <dt>Next scheduled check</dt>
                      <dd>{monitor.nextRunAt ? displayTimestamp(monitor.nextRunAt) : 'None remaining'}</dd>
                    </dl>

                    <details className="rp-ssl-raw-details">
                      <summary>Raw monitor &amp; certificate JSON</summary>
                      <div style={{ marginTop: 10 }}>
                        <JsonStructuredViewer
                          title="SSL Monitor Record"
                          data={{ monitor, summary, recentRuns: runs.slice(0, 20) }}
                          advancedLabel="Raw JSON"
                        />
                      </div>
                    </details>
                  </section>
                </div>
              )}

              {showConfirm && (
                <div className="rp-ssl-modal-backdrop" role="presentation">
                  <section className="rp-ssl-confirm" role="dialog" aria-modal="true" aria-labelledby="ssl-cancel-title">
                    <h2 id="ssl-cancel-title">Stop future TLS certificate checks?</h2>
                    <p>Queued checks will be cancelled and any unspent reserved budget will be refunded to your wallet.</p>
                    <div className="rp-ssl-confirm-actions">
                      <button type="button" className="ps-btn-dark" disabled={cancelling} onClick={() => setShowConfirm(false)}>Keep monitor</button>
                      <button type="button" className="ps-btn-danger" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling…' : 'Confirm cancellation'}</button>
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
