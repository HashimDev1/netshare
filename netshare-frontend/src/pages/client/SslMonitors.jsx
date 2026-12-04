import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  SSL_SERVICE_TAGLINE,
  certStatusLabel,
  displayTimestamp,
  isSslMonitorCreationEnabled,
  shortFingerprint,
  summarizeSslMonitors,
} from './sslMonitorView';
import './EcommerceMonitors.css';

const metrics = [
  ['total', 'Monitored endpoints'],
  ['active', 'Active monitors'],
  ['healthy', 'Valid certificates'],
  ['alerts', 'Cert warnings / alerts'],
  ['checks', 'Completed TLS checks'],
  ['credits', 'Credits consumed'],
];

export default function SslMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  const load = useCallback(async signal => {
    setLoading(true);
    setError('');
    try {
      const capRes = await axiosInstance.get('/tasks/capabilities', { signal });
      setCapabilities(capRes.data);
      const listRes = await axiosInstance.get('/ssl-monitors?limit=100', { signal });
      if (listRes.data?.serviceType !== 'SSL_CERTIFICATE_MONITOR' || !Array.isArray(listRes.data?.monitors)) {
        throw new Error('The SSL monitor response is incomplete.');
      }
      setMonitors(listRes.data.monitors);
    } catch (err) {
      if (err.code !== 'ERR_CANCELED') {
        setError(err.response?.data?.message || err.message || 'Could not load SSL certificate monitors.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return load(controller.signal);
    });
    return () => controller.abort();
  }, [load, revision]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => setRevision(v => v + 1);
    socket.on('monitor:updated', onMonitorUpdated);
    return () => socket.off('monitor:updated', onMonitorUpdated);
  }, [socket]);

  const summary = useMemo(() => summarizeSslMonitors(monitors), [monitors]);
  const canCreate = isSslMonitorCreationEnabled(capabilities);
  const [searchQuery, setSearchQuery] = useState('');
  const [healthFilter, setHealthFilter] = useState('all');

  const filteredMonitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return monitors.filter(m => {
      if (healthFilter === 'valid' && m.lastCertificateStatus !== 'valid') return false;
      if (healthFilter === 'alerts' && ['valid', 'pending'].includes(m.lastCertificateStatus || 'pending')) return false;
      if (healthFilter === 'pending' && (m.lastCertificateStatus || 'pending') !== 'pending') return false;
      if (q) {
        const hay = `${m.hostname || ''} ${m.targetUrl || ''} ${m.lastIssuer || ''} ${m.targetRegion || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [monitors, searchQuery, healthFilter]);

  return (
    <ClientLayout pageTitle="SSL Certificate Monitoring" pageSubtitle="Regional X.509 certificate & TLS checks">
      <main className="ec-page">
        <header className="ps-page-header ec-header">
          <div>
            <p className="ec-kicker">NETSHARE / TLS SECURITY &amp; COMPLIANCE</p>
            <h1 className="ps-page-title">SSL Certificate Monitoring</h1>
            <p className="ps-page-subtitle">{SSL_SERVICE_TAGLINE}</p>
          </div>
          <div className="ec-actions">
            <button className="ps-btn-dark" disabled={loading} onClick={() => setRevision(v => v + 1)}>Refresh</button>
            {canCreate && <Link className="ps-btn-white" to="/client/ssl-monitors/new">Create SSL monitor</Link>}
          </div>
        </header>

        {capabilities && !canCreate && (
          <div className="ec-notice" role="status">
            <strong>New SSL monitor scheduling is currently unavailable</strong>
            <span>Existing stored certificate history remains accessible below. Contact platform operations to enable new SSL schedules.</span>
          </div>
        )}

        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
            <button className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>Retry</button>
          </div>
        )}

        <section className="ec-metrics" aria-label="SSL monitoring summary">
          {metrics.map(([key, label]) => (
            <article className="ec-metric" key={key}>
              <span>{label}</span>
              <strong>{loading && !monitors.length ? 'Loading' : error && !monitors.length ? 'Unavailable' : summary[key]}</strong>
              <small>Verified TLS observations</small>
            </article>
          ))}
        </section>

        <section className="ec-guide-grid" aria-label="How SSL monitoring works">
          <article className="ec-guide-card">
            <h3>Why teams monitor SSL</h3>
            <p>Catch expiring certificates, untrusted chains, or wrong-domain TLS configs before customers see security warnings.</p>
          </article>
          <article className="ec-guide-card">
            <h3>How checks run</h3>
            <ul>
              <li>1. Enter your HTTPS website and choose a warning window (e.g., 30 days before expiry).</li>
              <li>2. NetShare checks the live certificate from residential Android devices in your chosen region.</li>
              <li>3. Alerts trigger on expiry, untrusted CAs, hostname mismatch, or fingerprint changes.</li>
            </ul>
          </article>
          <article className="ec-guide-card">
            <h3>Common use cases &amp; pricing</h3>
            <p>Protect e-commerce checkouts, customer portals, and APIs. Checks reserve credits upfront and refund unused budget if cancelled (<Link className="ec-inline-link" to="/client/marketplace">view credit packs</Link>).</p>
          </article>
        </section>

        <section className="ec-panel">
          <div className="ec-panel-heading" style={{ flexWrap: 'wrap', gap: 12 }}>
            <div>
              <p className="ec-kicker">CERTIFICATE INVENTORY</p>
              <h2>Monitored HTTPS endpoints</h2>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="search"
                placeholder="Search domains or issuers..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                style={{ background: 'rgba(2,6,23,0.65)', border: '1px solid rgba(148,163,184,0.25)', borderRadius: 8, padding: '6px 10px', color: '#f8fafc', fontSize: 13 }}
              />
              {[['all', 'All'], ['valid', 'Valid'], ['alerts', 'Alerts'], ['pending', 'Pending']].map(([val, lbl]) => (
                <button key={val} type="button" className={healthFilter === val ? 'ps-btn-white' : 'ps-btn-dark'} onClick={() => setHealthFilter(val)} style={{ fontSize: 12, padding: '6px 10px' }}>{lbl}</button>
              ))}
            </div>
          </div>
          {loading && !monitors.length ? (
            <div className="ec-empty">Loading SSL certificate monitors…</div>
          ) : !error && !filteredMonitors.length ? (
            <div className="ec-empty">
              <strong>{monitors.length ? 'No endpoints match current filter' : 'No SSL monitors yet'}</strong>
              <p>{monitors.length ? 'Clear the domain search or health filter to view all monitors.' : 'Create a monitor to verify HTTPS certificates, expiry windows, and SHA-256 fingerprints from regional nodes.'}</p>
              {canCreate && !monitors.length && <Link className="ps-btn-white" to="/client/ssl-monitors/new">Set up an SSL monitor</Link>}
            </div>
          ) : (
            <div className="ec-table-wrap">
              <table className="ec-table">
                <thead>
                  <tr>
                    <th>Domain</th>
                    <th>Certificate health</th>
                    <th>Days left</th>
                    <th>Issuer</th>
                    <th>SHA-256 fingerprint</th>
                    <th>Region</th>
                    <th>Last check</th>
                    <th>Schedule</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMonitors.map(monitor => (
                    <tr
                      key={monitor._id}
                      onClick={() => navigate(`/client/ssl-monitors/${monitor._id}`)}
                      tabIndex="0"
                      onKeyDown={event => { if (event.key === 'Enter') navigate(`/client/ssl-monitors/${monitor._id}`); }}
                    >
                      <td>
                        <strong>{monitor.hostname || monitor.targetUrl}</strong>
                        <small>{monitor.targetUrl}</small>
                      </td>
                      <td>
                        <span className={`ec-stock ${monitor.lastCertificateStatus === 'valid' ? 'in' : monitor.lastCertificateStatus === 'pending' ? 'unknown' : 'out'}`}>
                          {certStatusLabel(monitor.lastCertificateStatus)}
                        </span>
                      </td>
                      <td>{monitor.lastDaysRemaining != null ? `${monitor.lastDaysRemaining} days` : 'Not recorded'}</td>
                      <td>{monitor.lastIssuer || 'Not recorded'}</td>
                      <td><code>{shortFingerprint(monitor.lastFingerprintSha256)}</code></td>
                      <td>{monitor.targetRegion}</td>
                      <td>{displayTimestamp(monitor.lastRunAt)}</td>
                      <td><span className={`ec-status ${monitor.status}`}>{monitor.status?.replaceAll('_', ' ') || 'Unknown'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </ClientLayout>
  );
}
