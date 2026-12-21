import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, Download } from 'lucide-react';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import CheckList from '../../components/client/results/CheckList';
import {
  SignatureStage,
  DetailsDrawer,
  DetailsButton,
  DaysLeftRing,
  Seal,
} from '../../components/client/results/signature';
import { toneStyle } from '../../components/client/results/tones';
import {
  SSL_SCOPE_LIMIT,
  actualRefundCredits,
  buildSslChecks,
  buildSslTimelineEvents,
  certStatusLabel,
  displayTimestamp,
  formatColonFingerprint,
  formatIssuerShort,
  formatReadableDn,
  formatShortDate,
  hostMatchesSan,
  normalizeSslCert,
} from './sslMonitorView';
import {
  buildSslRenewSentence,
  buildSslSignatureStamps,
  computeSslSealGrade,
} from './trackBSignatureHelpers';
import { downloadCsv, downloadJson, triggerBlobDownload } from './monitorExport';
import ServiceResultActionsBar from '../../components/client/ServiceResultActionsBar';
import {
  SslEventsCard,
  SslHandshakeChart,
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
  const [checkingNow, setCheckingNow] = useState(false);
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertSaved, setAlertSaved] = useState('');

  const load = useCallback(async (signal) => {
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
    } finally { setLoading(false); }
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) return load(controller.signal); });
    return () => controller.abort();
  }, [load, revision]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = (event) => {
      if (!event?.monitorId || event.monitorId === id) setRevision((v) => v + 1);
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

  const sealGrade = useMemo(() => computeSslSealGrade(cert), [cert]);
  const stamps = useMemo(() => buildSslSignatureStamps(cert), [cert]);
  const renewSentence = useMemo(() => buildSslRenewSentence(cert), [cert]);
  const checks = useMemo(() => buildSslChecks(cert, { storeLabel }), [cert, storeLabel]);

  const togglePause = async (action) => {
    setStateBusy(true); setCancelError('');
    try {
      const response = await axiosInstance.put(`/ssl-monitors/${encodeURIComponent(id)}/${action}`);
      if (response.data?.monitor) setData((prev) => ({ ...prev, monitor: response.data.monitor }));
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || `Could not ${action} monitor.`);
    } finally { setStateBusy(false); }
  };

  const cancel = async () => {
    setCancelling(true); setCancelError('');
    try {
      const response = await axiosInstance.delete(`/ssl-monitors/${encodeURIComponent(id)}`);
      if (!response.data?.monitor || actualRefundCredits(response.data) == null) {
        throw new Error('Cancellation response did not include the updated refund summary.');
      }
      setData((prev) => ({ ...prev, monitor: response.data.monitor }));
      setShowConfirm(false);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Cancellation failed.');
    } finally { setCancelling(false); }
  };

  const handleCheckNow = async () => {
    setCheckingNow(true); setCancelError('');
    try {
      await axiosInstance.post(`/ssl-monitors/${encodeURIComponent(id)}/check-now`);
      setRevision((v) => v + 1);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Could not schedule immediate SSL check.');
    } finally { setCheckingNow(false); }
  };

  const handleDownloadReport = async (format) => {
    try {
      const res = await axiosInstance.get(`/ssl-monitors/${encodeURIComponent(id)}/report?format=${format}`, { responseType: 'blob' });
      const mimeMap = { pdf: 'application/pdf', html: 'text/html;charset=utf-8', csv: 'text/csv;charset=utf-8', json: 'application/json;charset=utf-8' };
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
      runs.map((r) => [r.sequence, r.status, r.certificateStatus || '', r.subject || '', r.trusted ?? '', r.daysRemaining ?? '', r.issuer || '', r.validFrom || '', r.validTo || '', r.tlsHandshakeMs ?? '', r.tlsProtocol || '', r.fingerprintSha256 || '', r.nodeRegion || r.region || '', r.completedAt || r.scheduledAt || '', r.errorReason || ''])
    );
  };

  const handleAlertPrefToggle = async (key, value) => {
    if (!monitor) return;
    setAlertBusy(true); setAlertSaved('');
    try {
      const nextPrefs = { ...(monitor.alertPreferences || {}), [key]: value };
      const res = await axiosInstance.put(`/ssl-monitors/${encodeURIComponent(id)}/alerts`, { alertPreferences: nextPrefs });
      if (res.data?.monitor) {
        setData((prev) => ({ ...prev, monitor: res.data.monitor }));
        setAlertSaved('Alert preferences saved.');
      }
    } catch (err) {
      setCancelError(err.response?.data?.message || 'Could not update SSL alert preferences.');
    } finally { setAlertBusy(false); }
  };

  const sans = Array.isArray(cert?.subjectAltNames) ? cert.subjectAltNames : [];
  const effectiveStatus = monitor?.lastAnalysisStatus || monitor?.lastCertificateStatus;
  const statusTone = ['valid', 'renewed'].includes(effectiveStatus) ? 'good' : ['expiring_soon', 'changed', 'pending'].includes(effectiveStatus) ? 'warn' : 'bad';

  const pills = monitor ? [
    { id: 'checks', tone: statusTone, label: `${certStatusLabel(effectiveStatus)} · view checks`, drawerSection: 'checks' },
    { id: 'events', tone: 'neutral', label: `Events · ${events.length} recorded`, drawerSection: 'events' },
    { id: 'not-tested', tone: 'neutral', label: 'Not tested: ciphers & revocation', drawerSection: 'not-tested' },
  ] : [];

  const drawerSections = monitor ? [
    {
      id: 'checks',
      title: 'Certificate checks',
      content: <CheckList checks={checks} emptyText="No checks recorded yet." />,
    },
    {
      id: 'subject',
      title: 'Subject & SANs',
      content: (
        <div className="r3-ssl-drawer-stack">
          <dl className="rp-ssl-dl">
            <dt>Issued to</dt><dd>{cert?.subject ? formatReadableDn(cert.subject) : monitor.hostname}</dd>
            {cert?.subject && (<><dt>Full Subject DN</dt><dd>{cert.subject}</dd></>)}
            <dt>Fingerprint</dt>
            <dd style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}>
              {cert?.fingerprintSha256 || 'Not recorded'}
            </dd>
          </dl>
          {sans.length > 0 && (
            <ul className="rp-ssl-chips">
              {sans.map((san) => (
                <li key={san} className={`rp-ssl-chip${hostMatchesSan(cert?.hostname, san) ? ' is-hi' : ''}`}>{san}</li>
              ))}
            </ul>
          )}
        </div>
      ),
    },
    {
      id: 'issuer',
      title: 'Issuer chain',
      content: (
        <dl className="rp-ssl-dl">
          <dt>Issuer</dt><dd>{cert?.issuer ? formatIssuerShort(cert.issuer) : 'Not recorded'}</dd>
          {cert?.issuer && (<><dt>Full Issuer DN</dt><dd>{cert.issuer}</dd></>)}
          <dt>Chain trusted</dt><dd>{cert?.chainTrusted === true ? 'Yes' : cert?.chainTrusted === false ? 'No' : 'Not measured'}</dd>
          <dt>Self-signed</dt><dd>{cert?.isSelfSigned === true ? 'Yes' : cert?.isSelfSigned === false ? 'No' : 'Not measured'}</dd>
        </dl>
      ),
    },
    {
      id: 'events',
      title: `Events (${events.length})`,
      content: <SslEventsCard items={events} />,
    },
    {
      id: 'history',
      title: `Probe history (${runs.length})`,
      content: (
        <div className="r3-ssl-drawer-stack">
          <SslHandshakeChart runs={runs} title="TLS handshake time" />
          <SslProbeTable runs={runs} defaultRegion={monitor.targetRegion} page={runPage} onPageChange={setRunPage} />
        </div>
      ),
    },
    {
      id: 'not-tested',
      title: 'Not tested',
      content: (
        <p className="r3-ssl-not-tested">
          NetShare checks the live certificate, expiry date, hostname match, chain trust, and TLS version. It does <strong>not</strong> test cipher suites, key exchange parameters, or CRL/OCSP revocation — this is <strong>not</strong> an SSL Labs server grade.
        </p>
      ),
    },
    {
      id: 'settings',
      title: 'Alerts & schedule',
      content: (
        <div className="r3-ssl-drawer-stack">
          {alertSaved && <span className="rp-ssl-saved">{alertSaved}</span>}
          <div className="rp-ssl-prefs">
            <label><input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnExpiringSoon !== false} onChange={(e) => handleAlertPrefToggle('notifyOnExpiringSoon', e.target.checked)} /><span>Expiring soon</span></label>
            <label><input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnExpired !== false} onChange={(e) => handleAlertPrefToggle('notifyOnExpired', e.target.checked)} /><span>Expired certificate</span></label>
            <label><input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnHostnameMismatch !== false} onChange={(e) => handleAlertPrefToggle('notifyOnHostnameMismatch', e.target.checked)} /><span>Hostname mismatch</span></label>
            <label><input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.notifyOnRenewal !== false} onChange={(e) => handleAlertPrefToggle('notifyOnRenewal', e.target.checked)} /><span>Renewals</span></label>
            <label><input type="checkbox" disabled={alertBusy} checked={monitor.alertPreferences?.emailEnabled !== false} onChange={(e) => handleAlertPrefToggle('emailEnabled', e.target.checked)} /><span>Email alerts</span></label>
          </div>
          <dl className="rp-ssl-dl">
            <dt>Checks run</dt><dd>{monitor.scheduledRuns} / {monitor.maxRuns}</dd>
            <dt>Credits spent</dt><dd>{monitor.spentCredits} / {monitor.creditBudget}</dd>
            <dt>Next check</dt><dd>{monitor.nextRunAt ? displayTimestamp(monitor.nextRunAt) : 'None remaining'}</dd>
          </dl>
        </div>
      ),
    },
    {
      id: 'evidence',
      title: 'Raw evidence',
      evidence: {
        data: { monitor, summary, recentRuns: runs.slice(0, 20) },
        title: 'Raw SSL monitor JSON',
        limitations: [SSL_SCOPE_LIMIT],
      },
    },
  ] : [];

  return (
    <ClientLayout pageTitle="SSL Certificate Intelligence" pageSubtitle="Certificate status, expiration & TLS checks">
      <main className="rp-ssl-page r3-ssl-wrap">
        <div className="r3-back-row">
          <Link to="/client/ssl-monitors" className="r3-back-link">
            <ArrowLeft size={14} aria-hidden="true" /> SSL Monitors
          </Link>
        </div>

        {error && (
          <div className="ps-alert error rp-ssl-alert-bar" role="alert">
            <span>{error}</span>
            <button type="button" className="ps-btn-dark" onClick={() => setRevision((v) => v + 1)}>Retry</button>
          </div>
        )}
        {cancelError && <div className="ps-alert error" role="alert">{cancelError}</div>}
        {loading && !monitor && <p className="rp-ssl-empty">Loading SSL certificate observations…</p>}

        {monitor && (
          <>
            <SignatureStage
              eyebrow={['SSL', monitor.hostname, `checked every ${monitor.intervalMinutes} min from ${monitor.targetRegion}`]}
              title="Certificate health"
              actions={
                <>
                  <ServiceResultActionsBar
                    compact
                    serviceType="SSL_CERTIFICATE_MONITOR"
                    targetId={id}
                    title={`SSL Security: ${monitor.hostname}`}
                    objective={`Inspect TLS/SSL certificate trust, expiry countdown, and remediation posture for ${monitor.hostname}.`}
                    askAiPrompt={`Explain the SSL certificate status and any expiration or trust warnings for ${monitor.hostname}.`}
                    leadingActions={
                      <>
                        <button type="button" className="ps-btn-white ps-no-print" style={{ height: 34, fontSize: 12.5 }} onClick={() => handleDownloadReport('pdf')}>
                          <Download size={13} /> PDF
                        </button>
                        {monitor.status === 'active' && monitor.inFlightRuns === 0 && enabled && (
                          <button type="button" className="ps-btn-dark ps-no-print" style={{ height: 34, fontSize: 12.5 }} disabled={checkingNow} onClick={handleCheckNow}>
                            {checkingNow ? 'Checking…' : 'Check now'}
                          </button>
                        )}
                        {canPause && <button type="button" className="ps-btn-dark ps-no-print" style={{ height: 34, fontSize: 12.5 }} disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}
                        {canResume && <button type="button" className="ps-btn-dark ps-no-print" style={{ height: 34, fontSize: 12.5 }} disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}
                        {canCancel && <button type="button" className="ps-btn-danger ps-no-print" style={{ height: 34, fontSize: 12.5 }} onClick={() => setShowConfirm(true)}>Cancel</button>}
                      </>
                    }
                    moreExports={[
                      { id: 'csv', label: 'Probes CSV', onClick: handleExportCsv },
                      { id: 'html', label: 'HTML report', onClick: () => handleDownloadReport('html') },
                      { id: 'refresh', label: 'Refresh', onClick: () => setRevision((v) => v + 1) },
                    ]}
                    onExport={() => downloadJson(`ssl-monitor-${monitor._id}.json`, data)}
                    exportLabel="JSON"
                  />
                  <DetailsButton className="ps-btn-dark" />
                </>
              }
              visual={
                <div className="r3-ssl-cert">
                  <h3>ISSUED TO</h3>
                  <p className="r3-ssl-cn">{cert?.hostname || monitor.hostname}</p>
                  {sans.length > 0 && (
                    <p className="r3-ssl-sans">
                      also {sans.slice(0, 3).join(', ')}{sans.length > 3 ? ` +${sans.length - 3} more` : ''}
                    </p>
                  )}
                  <dl className="r3-ssl-dl">
                    <dt>Issued by</dt><dd>{cert?.issuer ? formatIssuerShort(cert.issuer) : 'Not recorded'}</dd>
                    <dt>Valid</dt><dd>{cert?.validFrom && cert?.validTo ? `${formatShortDate(cert.validFrom)} → ${formatShortDate(cert.validTo)}` : 'Not recorded'}</dd>
                    <dt>Protocol</dt><dd>{cert?.tlsProtocol || 'Not measured'}</dd>
                    <dt>Fingerprint</dt><dd className="r3-ssl-mono">{cert?.fingerprintSha256 ? formatColonFingerprint(cert.fingerprintSha256) : 'Not recorded'}</dd>
                  </dl>
                  {sealGrade && (
                    <div className="r3-ssl-seal-pos">
                      <Seal value={sealGrade.value} tone={sealGrade.tone} caption="cert health" />
                    </div>
                  )}
                </div>
              }
              verdict={{
                lead: renewSentence,
                sub: monitor.lastRunAt ? `Last checked ${displayTimestamp(monitor.lastRunAt)} · ${storeLabel}` : 'Pending first check.',
              }}
              side={
                <div className="r3-ssl-side">
                  <DaysLeftRing
                    daysLeft={cert?.daysRemaining ?? null}
                    validFrom={cert?.validFrom ?? null}
                    validTo={cert?.validTo ?? null}
                    caption={cert?.validTo ? `Expires ${formatShortDate(cert.validTo)}` : null}
                  />
                  {stamps.length > 0 && (
                    <div className="r3-ssl-stamps" aria-label="Certificate status checks">
                      {stamps.map((s) => (
                        <span key={s.label} className="r3-ssl-stamp" style={toneStyle(s.tone)}>{s.label}</span>
                      ))}
                    </div>
                  )}
                </div>
              }
              pills={pills}
              footnote={SSL_SCOPE_LIMIT}
            />

            <DetailsDrawer title="Certificate details" sections={drawerSections} />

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
          </>
        )}
      </main>
    </ClientLayout>
  );
}
