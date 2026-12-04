import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useRegionAvailability } from '../../hooks/useRegionAvailability';
import { formatRegionOptionLabel, getAvailableCountries, pickLiveTargetRegion } from '../../utils/regionOptions';
import {
  ECOMMERCE_INTERVALS,
  ECOMMERCE_SERVICE_TAGLINE,
  isEcommerceCreationEnabled,
  validateEcommerceInput,
} from './ecommerceMonitorView';
import './EcommerceMonitors.css';

const initialForm = { productName: '', productUrl: '', targetRegion: '', priceFieldPath: '', currency: 'PKR', stockFieldPath: '', intervalMinutes: 60, maxRuns: 24, creditBudget: 24 };

export default function CreateEcommerceMonitor() {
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
  const fieldErrors = useMemo(() => validateEcommerceInput(form), [form]);
  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion);
  const effectivePerRun = activeRegion ? perRun : null;
  useEffect(() => {
    let active = true;
    Promise.all([axiosInstance.get('/tasks/capabilities'), axiosInstance.get('/wallet')]).then(([cap, walletResponse]) => {
      if (!active) return;
      setEnabled(isEcommerceCreationEnabled(cap.data));
      const balance = walletResponse.data?.wallet?.balance;
      setWallet(Number.isFinite(balance) ? balance : null);
    }).catch(err => { if (active) setCapabilityError(err.response?.data?.message || 'Service capability and wallet balance could not be verified.'); }).finally(() => { if (active) setCapabilityLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!activeRegion) {
      return undefined;
    }
    let active = true;
    axiosInstance.post('/tasks/estimate', { targetRegion: activeRegion, executionLimit: 1 }).then(response => {
      const value = response.data?.quote?.totalCredits;
      if (active && Number.isInteger(value) && value > 0) { setPerRun(value); setForm(prev => ({ ...prev, creditBudget: Math.max(value, Math.min(prev.creditBudget, value * prev.maxRuns)) })); }
    }).catch(() => { if (active) setPerRun(null); });
    return () => { active = false; };
  }, [activeRegion]);
  const update = (key, value) => setForm(prev => {
    const next = { ...prev, [key]: value };
    if (key === 'maxRuns' && effectivePerRun) next.creditBudget = Math.max(effectivePerRun, Math.min(next.creditBudget, effectivePerRun * Number(value || 1)));
    return next;
  });
  const submit = async event => {
    event.preventDefault(); setError('');
    if (Object.keys(fieldErrors).length) { setError('Review the highlighted fields before submitting.'); return; }
    if (!enabled) { setError('Creation is unavailable until both required backend capabilities are enabled.'); return; }
    if (effectivePerRun == null || !activeRegion) { setError('A current regional estimate is required before creating a monitor.'); return; }
    if (form.creditBudget < effectivePerRun || form.creditBudget > effectivePerRun * form.maxRuns) { setError(`Budget must cover at least one check and not exceed ${effectivePerRun * form.maxRuns} credits.`); return; }
    setSubmitting(true);
    try {
      const idempotencyKey = globalThis.crypto?.randomUUID?.() || `ecom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const response = await axiosInstance.post('/ecommerce-monitors', { ...form, targetRegion: activeRegion, currency: form.currency.trim().toUpperCase(), intervalMinutes: Number(form.intervalMinutes), maxRuns: Number(form.maxRuns), creditBudget: Number(form.creditBudget), stockFieldPath: form.stockFieldPath.trim() || null }, { headers: { 'Idempotency-Key': idempotencyKey } });
      const id = response.data?.monitor?._id;
      if (!id) throw new Error('The server response did not include the created monitor.');
      navigate(`/client/ecommerce-monitors/${id}`);
    } catch (err) { setError(err.response?.data?.message || err.message || 'Could not create the monitor.'); }
    finally { setSubmitting(false); }
  };
  const change = key => event => update(key, event.target.value);
  const field = (key, label, placeholder, type = 'text', hint = '') => <label className="ec-field"><span>{label}</span><input type={type} value={form[key]} placeholder={placeholder} onChange={change(key)} aria-invalid={Boolean(fieldErrors[key])} />{fieldErrors[key] && <small className="ec-field-error">{fieldErrors[key]}</small>}{hint && <small>{hint}</small>}</label>;
  return <ClientLayout pageTitle="New E-commerce Monitor" pageSubtitle=""><main className="ec-page"><header className="ps-page-header ec-header"><div><p className="ec-kicker">PRODUCT INTELLIGENCE / SETUP</p><h1 className="ps-page-title">Create product monitor</h1><p className="ps-page-subtitle">{ECOMMERCE_SERVICE_TAGLINE}</p></div><Link className="ps-btn-dark" to="/client/ecommerce-monitors">Back to monitors</Link></header>
    <section className="ec-guide-grid" aria-label="E-commerce monitoring guide">
      <article className="ec-guide-card">
        <h3>What gets captured</h3>
        <p>Current price, compare-at discount price, percentage savings, product image, description changes, and stock status across public product URLs.</p>
      </article>
      <article className="ec-guide-card">
        <h3>Supported pages</h3>
        <p>Public HTTPS JSON product APIs and static HTML product pages with JSON-LD or OpenGraph tags. JavaScript-only or CAPTCHA-gated sites are flagged clearly without guessing.</p>
      </article>
      <article className="ec-guide-card">
        <h3>Credit budget &amp; refunds</h3>
        <p>Each completed observation uses your per-check rate. Unused reserved credits automatically return to your wallet (<Link className="ec-inline-link" to="/client/marketplace">get credit packs</Link>).</p>
      </article>
    </section>
    {capabilityError && <div className="ps-alert error" role="alert">{capabilityError}</div>}
    {!capabilityLoading && !enabled && <div className="ec-notice" role="status"><strong>Monitor creation is disabled</strong><span>Both ECOMMERCE_MONITOR and PUBLIC_DATA_FETCH capabilities must be enabled by the backend. You can still view previously stored monitors where available.</span></div>}
    {error && <div className="ps-alert error" role="alert">{error}</div>}
    <form className="ec-form-layout" onSubmit={submit} noValidate><section className="ec-panel ec-form"><div className="ec-panel-heading"><div><p className="ec-kicker">MONITOR CONFIGURATION</p><h2>Product and endpoint</h2></div><span>HTTPS · JSON / HTML · 1 MiB max</span></div>
      <div className="ec-form-grid">{field('productName', 'Product name', 'Example: Wireless keyboard')}{field('productUrl', 'Public JSON / HTML product URL', 'https://shop.example/product/42', 'url', 'HTTPS on port 443. Credentials and fragments are not accepted.')}
        <label className="ec-field"><span>Target region</span><select value={activeRegion} onChange={change('targetRegion')} disabled={!hasAvailableCountry}>{availability.regions?.length ? availability.regions.map(country => { const value = country.countryName || country.region; return <option key={country.countryCode || value} value={value} disabled={!country.available}>{formatRegionOptionLabel(country)}</option>; }) : <option value="">{availability.loading ? 'Checking live node countries...' : 'No verified node countries currently online'}</option>}</select></label>
        {field('priceFieldPath', 'Price JSON path or HTML extractor', 'auto', 'text', 'Use product.price, auto (JSON-LD/OpenGraph), meta:og:price:amount, or css:.price.')}
        {field('currency', 'ISO currency code', 'PKR', 'text', 'Use a supported three-letter ISO 4217 code.')}
        {field('stockFieldPath', 'Stock path / selector (optional)', 'auto', 'text', 'Leave blank, use JSON path, or auto / meta:... / css:...')}
        <label className="ec-field"><span>Check interval</span><select value={form.intervalMinutes} onChange={change('intervalMinutes')}>{ECOMMERCE_INTERVALS.map(minutes => <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hours`}</option>)}</select></label>
        {field('maxRuns', 'Maximum checks', '24', 'number', 'From 1 to 500 scheduled checks.')}
        {field('creditBudget', 'Credit budget', '24', 'number', 'Reserved upfront; unused credits are returned according to backend settlement.')}
      </div>
      <div className="ec-submit-row"><p>Monitor setup uses the verified regional HTTPS fetch path (supporting JSON APIs and HTML JSON-LD/OpenGraph/CSS product pages).</p><button type="submit" className="ps-btn-white" disabled={capabilityLoading || !enabled || !hasAvailableCountry || !activeRegion || submitting || effectivePerRun == null}>{submitting ? 'Creating…' : 'Create monitor'}</button></div>
    </section><aside className="ec-panel ec-budget"><p className="ec-kicker">CREDIT ESTIMATE</p><h2>Budget &amp; coverage</h2><strong className="ec-budget-total">{form.creditBudget || '—'} <small>credits</small></strong><dl><div><dt>Estimated price per check</dt><dd>{effectivePerRun == null ? 'Unavailable' : `${effectivePerRun} credits`}</dd></div><div><dt>Maximum checks</dt><dd>{form.maxRuns || '—'}</dd></div><div><dt>Estimated maximum cost</dt><dd>{effectivePerRun == null ? 'Unavailable' : `${effectivePerRun * Number(form.maxRuns || 0)} credits`}</dd></div><div><dt>Current wallet balance</dt><dd>{wallet == null ? 'Unavailable' : `${wallet} credits`}</dd></div></dl>{wallet != null && Number(form.creditBudget) > wallet && <p style={{ color: '#fca5a5', marginBottom: 10 }}>Your wallet balance ({wallet} credits) is below this budget. <Link className="ec-inline-link" to="/client/wallet">Top up wallet</Link> or <Link className="ec-inline-link" to="/client/marketplace">visit Marketplace</Link>.</p>}<p>Final quote and reservation are validated by the backend when submitted. No price observations are created by this form.</p></aside></form>
  </main></ClientLayout>;
}
