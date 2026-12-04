import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useRegionAvailability } from '../../hooks/useRegionAvailability';
import { formatRegionOptionLabel, getAvailableCountries, pickLiveTargetRegion } from '../../utils/regionOptions';
import {
  SSL_MONITOR_INTERVALS,
  SSL_SERVICE_TAGLINE,
  isSslMonitorCreationEnabled,
  validateSslMonitorInput,
} from './sslMonitorView';
import './EcommerceMonitors.css';

const initialForm = {
  targetUrl: '',
  targetRegion: '',
  warningDays: 30,
  intervalMinutes: 60,
  maxRuns: 24,
  creditBudget: 24,
};

export default function CreateSslMonitor() {
  const navigate = useNavigate();
  const availability = useRegionAvailability();
  const [form, setForm] = useState(initialForm);
  const [enabled, setEnabled] = useState(false);
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [capabilityError, setCapabilityError] = useState('');
  const [perRun, setPerRun] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fieldErrors = useMemo(() => validateSslMonitorInput(form), [form]);
  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion);
  const effectivePerRun = activeRegion ? perRun : null;

  useEffect(() => {
    let active = true;
    Promise.all([axiosInstance.get('/tasks/capabilities'), axiosInstance.get('/wallet')])
      .then(([cap, walletRes]) => {
        if (!active) return;
        setEnabled(isSslMonitorCreationEnabled(cap.data));
        const balance = walletRes.data?.wallet?.balance;
        setWallet(Number.isFinite(balance) ? balance : null);
      })
      .catch(err => {
        if (active) setCapabilityError(err.response?.data?.message || 'Could not verify SSL monitor capabilities.');
      })
      .finally(() => { if (active) setCapabilityLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!activeRegion) return undefined;
    let active = true;
    axiosInstance.post('/tasks/estimate', { targetRegion: activeRegion, executionLimit: 1 })
      .then(response => {
        const value = response.data?.quote?.totalCredits;
        if (active && Number.isInteger(value) && value > 0) {
          setPerRun(value);
          setForm(prev => ({
            ...prev,
            creditBudget: Math.max(value, Math.min(prev.creditBudget, value * prev.maxRuns)),
          }));
        }
      })
      .catch(() => { if (active) setPerRun(null); });
    return () => { active = false; };
  }, [activeRegion]);

  const update = (key, value) => setForm(prev => {
    const next = { ...prev, [key]: value };
    if (key === 'maxRuns' && effectivePerRun) {
      next.creditBudget = Math.max(effectivePerRun, Math.min(next.creditBudget, effectivePerRun * Number(value || 1)));
    }
    return next;
  });

  const submit = async event => {
    event.preventDefault();
    setError('');
    if (Object.keys(fieldErrors).length) {
      setError('Review the highlighted fields before submitting.');
      return;
    }
    if (!enabled) {
      setError('SSL monitor creation is currently disabled by the backend.');
      return;
    }
    if (effectivePerRun == null || !activeRegion) {
      setError('A current regional price estimate is required before creating an SSL monitor.');
      return;
    }
    if (form.creditBudget < effectivePerRun || form.creditBudget > effectivePerRun * form.maxRuns) {
      setError(`Budget must cover at least one check and not exceed ${effectivePerRun * form.maxRuns} credits.`);
      return;
    }
    setSubmitting(true);
    try {
      const idempotencyKey = globalThis.crypto?.randomUUID?.() || `ssl-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const response = await axiosInstance.post(
        '/ssl-monitors',
        {
          targetUrl: form.targetUrl.trim(),
          targetRegion: activeRegion,
          warningDays: Number(form.warningDays),
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
        },
        { headers: { 'Idempotency-Key': idempotencyKey } }
      );
      const id = response.data?.monitor?._id;
      if (!id) throw new Error('The server response did not include the created SSL monitor.');
      navigate(`/client/ssl-monitors/${id}`);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not create the SSL monitor.');
    } finally {
      setSubmitting(false);
    }
  };

  const change = key => event => update(key, event.target.value);
  const field = (key, label, placeholder, type = 'text', hint = '') => (
    <label className="ec-field">
      <span>{label}</span>
      <input
        type={type}
        value={form[key]}
        placeholder={placeholder}
        onChange={change(key)}
        aria-invalid={Boolean(fieldErrors[key])}
      />
      {fieldErrors[key] && <small className="ec-field-error">{fieldErrors[key]}</small>}
      {hint && <small>{hint}</small>}
    </label>
  );

  return (
    <ClientLayout pageTitle="New SSL Monitor" pageSubtitle="Configure recurring regional TLS certificate checks">
      <main className="ec-page">
        <header className="ps-page-header ec-header">
          <div>
            <p className="ec-kicker">TLS SECURITY / SETUP</p>
            <h1 className="ps-page-title">Create SSL Certificate Monitor</h1>
            <p className="ps-page-subtitle">{SSL_SERVICE_TAGLINE}</p>
          </div>
          <Link className="ps-btn-dark" to="/client/ssl-monitors">Back to monitors</Link>
        </header>

        {capabilityError && <div className="ps-alert error" role="alert">{capabilityError}</div>}
        {!capabilityLoading && !enabled && (
          <div className="ec-notice" role="status">
            <strong>SSL monitor creation is disabled</strong>
            <span>SSL_CERTIFICATE_MONITOR_ENABLED must be enabled on the backend to schedule new monitors.</span>
          </div>
        )}
        {error && <div className="ps-alert error" role="alert">{error}</div>}

        <section className="ec-guide-grid" aria-label="SSL monitor setup guide">
          <article className="ec-guide-card">
            <h3>What gets checked</h3>
            <p>Hostname matching, certificate chain trust, expiration countdown, issuer authority, TLS protocol version, and SHA-256 fingerprint changes.</p>
          </article>
          <article className="ec-guide-card">
            <h3>Real-time notifications</h3>
            <p>Automatic alerts fire whenever a certificate expires, drops below your warning threshold, mismatches your domain, or fails a TLS handshake.</p>
          </article>
          <article className="ec-guide-card">
            <h3>Transparent credit billing</h3>
            <p>You only pay per scheduled TLS check. Unused credits return to your wallet automatically if you cancel early. Need more? <Link className="ec-inline-link" to="/client/marketplace">Visit Marketplace</Link>.</p>
          </article>
        </section>

        <form className="ec-form-layout" onSubmit={submit} noValidate>
          <section className="ec-panel ec-form">
            <div className="ec-panel-heading">
              <div>
                <p className="ec-kicker">MONITOR CONFIGURATION</p>
                <h2>HTTPS Endpoint &amp; Thresholds</h2>
              </div>
              <span>HTTPS · Port 443 · X.509 + SHA-256</span>
            </div>
            <div className="ec-form-grid">
              {field('targetUrl', 'HTTPS URL to inspect', 'https://example.com', 'url', 'Public HTTPS host on port 443. Credentials and fragments are not accepted.')}
              <label className="ec-field">
                <span>Target region</span>
                <select value={activeRegion} onChange={change('targetRegion')} disabled={!hasAvailableCountry}>
                  {availability.regions?.length ? (
                    availability.regions.map(country => {
                      const value = country.countryName || country.region;
                      return (
                        <option key={country.countryCode || value} value={value} disabled={!country.available}>
                          {formatRegionOptionLabel(country)}
                        </option>
                      );
                    })
                  ) : (
                    <option value="">
                      {availability.loading ? 'Checking live node countries...' : 'No verified node countries currently online'}
                    </option>
                  )}
                </select>
              </label>
              {field('warningDays', 'Expiry warning threshold (days)', '30', 'number', 'Trigger an alert when remaining certificate validity drops to this threshold (1–90 days).')}
              <label className="ec-field">
                <span>Check interval</span>
                <select value={form.intervalMinutes} onChange={change('intervalMinutes')}>
                  {SSL_MONITOR_INTERVALS.map(minutes => (
                    <option key={minutes} value={minutes}>
                      {minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hours`}
                    </option>
                  ))}
                </select>
              </label>
              {field('maxRuns', 'Maximum checks', '24', 'number', 'From 1 to 500 scheduled TLS checks.')}
              {field('creditBudget', 'Credit budget', '24', 'number', 'Reserved upfront; unused credits refund cleanly on completion or cancellation.')}
            </div>
            <div className="ec-submit-row">
              <p>All TLS handshakes execute directly inside residential Android VpnService TUN routes, never from backend servers.</p>
              <button
                type="submit"
                className="ps-btn-white"
                disabled={capabilityLoading || !enabled || !hasAvailableCountry || !activeRegion || submitting || effectivePerRun == null}
              >
                {submitting ? 'Creating…' : 'Create SSL monitor'}
              </button>
            </div>
          </section>

          <aside className="ec-panel ec-budget">
            <p className="ec-kicker">CREDIT ESTIMATE</p>
            <h2>Budget &amp; coverage</h2>
            <strong className="ec-budget-total">{form.creditBudget || '—'} <small>credits</small></strong>
            <dl>
              <div><dt>Estimated price per check</dt><dd>{effectivePerRun == null ? 'Unavailable' : `${effectivePerRun} credits`}</dd></div>
              <div><dt>Maximum checks</dt><dd>{form.maxRuns || '—'}</dd></div>
              <div><dt>Estimated maximum cost</dt><dd>{effectivePerRun == null ? 'Unavailable' : `${effectivePerRun * Number(form.maxRuns || 0)} credits`}</dd></div>
              <div><dt>Current wallet balance</dt><dd>{wallet == null ? 'Unavailable' : `${wallet} credits`}</dd></div>
            </dl>
            {wallet != null && Number(form.creditBudget) > wallet && (
              <p style={{ color: '#fca5a5', marginBottom: 10 }}>
                Your wallet balance ({wallet} credits) is below this budget. <Link className="ec-inline-link" to="/client/wallet">Top up wallet</Link> or <Link className="ec-inline-link" to="/client/marketplace">buy credits in Marketplace</Link>.
              </p>
            )}
            <p>Final quote and reservation are validated atomically when submitted.</p>
          </aside>
        </form>
      </main>
    </ClientLayout>
  );
}
