import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  MATCH_STATUS_META,
  actualRefundCredits,
  buildEcommerceBusinessInsights,
  classifyEcommerceHealth,
  displayTimestamp,
  formatMinorUnits,
  formatPriceDelta,
  getAvailabilityBadgeMeta,
  observedPrice,
  observedStock,
} from './ecommerceMonitorView';
import { downloadCsv, downloadJson } from './monitorExport';
import ServiceAiInsightCard from '../../components/client/ServiceAiInsightCard';
import ServiceResultActionsBar from '../../components/client/ServiceResultActionsBar';
import ServiceResultShell from '../../components/client/ServiceResultShell';
import { PricePositionTrack } from '../../components/client/ResultVisuals';
import '../../styles/clientShared.css';
import './EcommerceMonitorDetails.css';

function PriceChart({ observations, currency, exponent }) {
  const points = observations.filter(item => item.status === 'observed' && Number.isSafeInteger(item.priceMinorUnits) && item.priceMinorUnits >= 0);
  if (points.length < 2) return <div className="ec-empty ec-chart-empty">{points.length ? 'One valid price observation is recorded. More observations are needed to show a trend.' : 'No valid price observations are recorded yet.'}</div>;
  const values = points.map(item => item.priceMinorUnits);
  const min = Math.min(...values); const max = Math.max(...values); const isFlat = max === min; const span = Math.max(1, max - min);
  const coords = points.map((item, index) => ({
    x: 28 + index * (544 / (points.length - 1)),
    y: isFlat ? 88 : 146 - ((item.priceMinorUnits - min) / span) * 116,
  }));
  const path = coords.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
  return <div className="ec-chart-wrap"><div className="ec-chart-labels"><span>{formatMinorUnits(max, currency, exponent)}</span><span>{isFlat ? 'Constant price' : formatMinorUnits(min, currency, exponent)}</span></div><svg viewBox="0 0 600 180" role="img" aria-label={`${points.length} persisted price observations over time`}>{[30, 88, 146].map(gy => <line key={gy} x1="28" x2="572" y1={gy} y2={gy} stroke="rgba(148,163,184,0.16)" strokeDasharray="3 3" />)}<path d={`${path} L ${coords.at(-1).x} 160 L ${coords[0].x} 160 Z`} className="ec-chart-area"/><path d={path} className="ec-chart-line"/>{coords.map((point, index) => <circle key={points[index].sequence} cx={point.x} cy={point.y} r="4" className="ec-chart-dot"><title>{`${displayTimestamp(points[index].completedAt)} · ${formatMinorUnits(points[index].priceMinorUnits, currency, exponent)}`}</title></circle>)}</svg><div className="ec-chart-dates"><span>{displayTimestamp(points[0].completedAt)}</span><span>{displayTimestamp(points.at(-1).completedAt)}</span></div></div>;
}

export default function EcommerceMonitorDetails() {
  const { id } = useParams();
  const { socket } = useSocket();
  const [data, setData] = useState(null); const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [cancelError, setCancelError] = useState(''); const [cancelling, setCancelling] = useState(false); const [stateBusy, setStateBusy] = useState(false); const [showConfirm, setShowConfirm] = useState(false); const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [checkNowBusy, setCheckNowBusy] = useState(false);
  const [alertsForm, setAlertsForm] = useState(null);
  const [alertsBusy, setAlertsBusy] = useState(false);
  const load = useCallback(async signal => {
    setLoading(true); setError('');
    try {
      const [cap, response, history] = await Promise.all([
        axiosInstance.get('/tasks/capabilities', { signal }),
        axiosInstance.get(`/ecommerce-monitors/${encodeURIComponent(id)}?limit=500`, { signal }),
        axiosInstance.get(`/ecommerce-monitors/${encodeURIComponent(id)}/history?limit=500`, { signal }),
      ]);
      if (!response.data?.monitor || !response.data?.summary || !Array.isArray(response.data?.observations)) throw new Error('The stored observation response is incomplete.');
      if (history.data?.monitorId !== id || !Array.isArray(history.data?.observations)) throw new Error('The stored observation history response is incomplete.');
      setCapabilities(cap.data);
      setData({ ...response.data, observations: history.data.observations });
      const rules = response.data.monitor?.alertRules;
      if (rules) {
        setAlertsForm({
          priceBelow: rules.priceBelow || '',
          priceDropPercent: rules.priceDropPercent ?? '',
          priceIncreaseEnabled: Boolean(rules.priceIncreaseEnabled),
          restockAlert: rules.restockAlert !== false,
          outOfStockAlert: rules.outOfStockAlert !== false,
          cooldownMinutes: rules.cooldownMinutes ?? 60,
        });
      }
    } catch (err) { if (err.code !== 'ERR_CANCELED') setError(err.response?.data?.message || err.message || 'Could not load product observations.'); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { const controller = new AbortController(); void Promise.resolve().then(() => { if (!controller.signal.aborted) return load(controller.signal); }); return () => controller.abort(); }, [load, revision]);
  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = event => { if (!event?.monitorId || event.monitorId === id) setRevision(v => v + 1); };
    socket.on('monitor:updated', onMonitorUpdated);
    return () => socket.off('monitor:updated', onMonitorUpdated);
  }, [socket, id]);
  const monitor = data?.monitor; const summary = data?.summary; const observations = useMemo(() => data?.observations || [], [data]);
  const enabled = capabilities?.ecommerceMonitorEnabled === true && capabilities?.publicDataFetchEnabled === true;
  const canPause = monitor?.status === 'active' && enabled;
  const canResume = monitor?.status === 'paused' && enabled;
  const canCancel = ['active', 'paused'].includes(monitor?.status) && enabled;
  const stockRows = useMemo(() => observations.filter(row => row.status === 'observed' && typeof row.stockAvailable === 'boolean'), [observations]);
  const diagnostic = useMemo(() => classifyEcommerceHealth(monitor), [monitor]);
  const [imgBroken, setImgBroken] = useState(false);
  const [competitorRows, setCompetitorRows] = useState([]);
  const [obsPage, setObsPage] = useState(1);
  const [activeTab, setActiveTab] = useState('overview');
  useEffect(() => {
    void Promise.resolve().then(() => {
      setImgBroken(false);
      setObsPage(1);
    });
  }, [id]);

  const handleCheckNow = async () => {
    setCheckNowBusy(true); setCancelError(''); setNotice('');
    try {
      const res = await axiosInstance.post(`/ecommerce-monitors/${encodeURIComponent(id)}/check-now`);
      setNotice(res.data?.queued ? 'Scheduled immediate check across available regional nodes.' : 'A check is already in flight for this listing.');
      setRevision(v => v + 1);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Check-now failed.');
    } finally { setCheckNowBusy(false); }
  };

  const handleMatchReview = async (nextMatchStatus) => {
    setStateBusy(true); setCancelError(''); setNotice('');
    try {
      const res = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/match`, { matchStatus: nextMatchStatus });
      if (res.data?.monitor) setData(prev => ({ ...prev, monitor: res.data.monitor }));
      setNotice(`Product match status updated to "${nextMatchStatus}".`);
    } catch (err) {
      setCancelError(err.response?.data?.message || 'Could not update product match status.');
    } finally { setStateBusy(false); }
  };

  const handleSaveAlerts = async (e) => {
    e.preventDefault();
    if (!alertsForm) return;
    setAlertsBusy(true); setCancelError(''); setNotice('');
    try {
      const res = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/alerts`, {
        priceBelow: String(alertsForm.priceBelow || '').trim() || null,
        priceDropPercent: String(alertsForm.priceDropPercent || '').trim() ? Number(alertsForm.priceDropPercent) : null,
        priceIncreaseEnabled: Boolean(alertsForm.priceIncreaseEnabled),
        restockAlert: Boolean(alertsForm.restockAlert),
        outOfStockAlert: Boolean(alertsForm.outOfStockAlert),
        cooldownMinutes: Number(alertsForm.cooldownMinutes || 60),
      });
      if (res.data?.monitor) setData(prev => ({ ...prev, monitor: res.data.monitor }));
      setNotice('Alert rules saved.');
    } catch (err) {
      setCancelError(err.response?.data?.message || 'Could not save alert rules.');
    } finally { setAlertsBusy(false); }
  };

  const handleExportReport = async (fmt) => {
    try {
      const res = await axiosInstance.get(`/ecommerce-monitors/${encodeURIComponent(id)}/export?format=${fmt}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ecommerce-monitor-${id}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setCancelError(err.response?.data?.message || `Failed to export ${fmt.toUpperCase()} report.`);
    }
  };
  const togglePause = async action => {
    setStateBusy(true); setCancelError('');
    try { const response = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/${action}`); if (response.data?.monitor) setData(previous => ({ ...previous, monitor: response.data.monitor })); }
    catch (err) { setCancelError(err.response?.data?.message || err.message || `Could not ${action} monitor.`); }
    finally { setStateBusy(false); }
  };
  const cancel = async () => {
    setCancelling(true); setCancelError('');
    try { const response = await axiosInstance.delete(`/ecommerce-monitors/${encodeURIComponent(id)}`); if (!response.data?.monitor) throw new Error('Cancellation response did not include the updated monitor.'); if (actualRefundCredits(response.data) == null) throw new Error('Cancellation response did not include the backend refund total.'); setData(previous => ({ ...previous, monitor: response.data.monitor })); setShowConfirm(false); }
    catch (err) { setCancelError(err.response?.data?.message || err.message || 'Cancellation failed.'); }
    finally { setCancelling(false); }
  };
  return <ClientLayout pageTitle="E-commerce Intelligence" pageSubtitle="Product pricing, stock & comparison">
    <main className="ec-page">
      {error && <div className="ps-alert error" role="alert">{error}{!monitor && <button className="ps-btn-dark" onClick={() => setRevision(value => value + 1)}>Retry</button>}</div>}
      {cancelError && <div className="ps-alert error" role="alert">{cancelError}</div>}
      {notice && <div className="ec-health-banner is-healthy" role="status" style={{ padding: '10px 14px' }}><span>{notice}</span></div>}
      {loading && !monitor && <div className="ec-empty">Loading persisted product observations…</div>}

      {monitor && (() => {
        const currentPrice = monitor.currentPriceMinorUnits == null
          ? 'Not recorded'
          : formatMinorUnits(monitor.currentPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits);
        const availMeta = getAvailabilityBadgeMeta(monitor.stockAvailable);
        const stockText = availMeta.label;
        const stockTone = monitor.stockAvailable === true ? 'good' : monitor.stockAvailable === false ? 'bad' : 'neutral';

        const comparisonGroups = Array.isArray(data?.comparisons) && data.comparisons.length > 0
          ? data.comparisons
          : [{
              bucketKey: `single-${monitor._id}`,
              productGroupName: monitor.productGroupName || monitor.productName,
              currency: monitor.currency,
              currencyFractionDigits: monitor.currencyFractionDigits,
              condition: monitor.condition || 'unknown',
              variant: monitor.variant || 'default',
              listings: [{
                monitorId: String(monitor._id || id),
                productName: monitor.productName,
                extractedTitle: monitor.extractedTitle || monitor.productName,
                seller: monitor.seller || monitor.websiteDomain || 'Store',
                websiteDomain: monitor.websiteDomain || '',
                listedPriceMinorUnits: monitor.currentPriceMinorUnits ?? null,
                currency: monitor.currency,
                currencyFractionDigits: monitor.currencyFractionDigits,
                stockAvailable: typeof monitor.stockAvailable === 'boolean' ? monitor.stockAvailable : null,
                matchStatus: monitor.matchStatus || 'verified',
                matchConfidence: monitor.matchConfidence ?? 100,
                lastObservedAt: monitor.lastObservedAt || null,
                isStale: Boolean(monitor.isStale),
              }],
            }];

        const primaryGroup = comparisonGroups[0];
        const biz = buildEcommerceBusinessInsights(primaryGroup, comparisonGroups);
        const executiveConclusion = diagnostic?.headline
          || (monitor.currentPriceMinorUnits != null
            ? `${monitor.extractedTitle || monitor.productName} — ${currentPrice} (${stockText})`
            : `${monitor.productName} — awaiting first valid price observation`);
        const executiveSummaryText = diagnostic?.detail
          || (monitor.stockWarning
            ? monitor.stockWarning
            : (monitor.lastObservedAt
              ? `Last checked ${displayTimestamp(monitor.lastObservedAt)} from ${monitor.targetRegion}.`
              : `Configured for checks from ${monitor.targetRegion} in ${monitor.currency}.`));

        const monitorStatusText = monitor.status
          ? monitor.status.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase())
          : 'Active';

        return (
          <ServiceResultShell
            backTo="/client/ecommerce-monitors"
            backLabel="E-commerce Monitors"
            serviceTitle="E-commerce Product Intelligence"
            reportTitle={monitor.extractedTitle || monitor.productName}
            targetTitle={monitor.productName}
            targetUrl={monitor.productUrl}
            statusLabel={monitorStatusText}
            statusTone={monitor.status === 'active' ? 'good' : monitor.status === 'budget_exhausted' ? 'warn' : 'neutral'}
            executiveHeadline={executiveConclusion}
            executiveSummary={executiveSummaryText}
            sourceSummary={`${summary?.completedObservations || 0} observation(s)`}
            costSummary={`${monitor.spentCredits ?? 0} credits spent`}
            scheduleNotice={monitor.status === 'budget_exhausted' ? 'New checks are paused because the monitor credit budget has been exhausted.' : null}
            lastExecutedAt={monitor.lastObservedAt ? displayTimestamp(monitor.lastObservedAt) : 'Pending'}
            region={monitor.targetRegion}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            headerActions={
              <>
                <button type="button" className="ps-btn-dark" disabled={loading} onClick={() => setRevision(value => value + 1)}>Refresh</button>
                {monitor.status === 'active' && enabled && (
                  <button type="button" className="ps-btn-white" disabled={checkNowBusy || monitor.inFlightRuns > 0} onClick={handleCheckNow}>
                    {checkNowBusy ? 'Queuing…' : (monitor.inFlightRuns > 0 ? 'Check Running' : 'Check Now')}
                  </button>
                )}
                {canPause && <button type="button" className="ps-btn-dark" disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}
                {canResume && <button type="button" className="ps-btn-white" disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}
                {canCancel && <button type="button" className="ps-btn-danger" onClick={() => setShowConfirm(true)}>Cancel</button>}
              <ServiceResultActionsBar
                compact
                serviceType="ECOMMERCE_MONITOR"
                targetId={id}
                title={`Product Intelligence: ${monitor.productName}`}
                objective={`Analyze price history, stock availability, discounts, and competitor pricing for ${monitor.productName} (${monitor.productUrl}).`}
                askAiPrompt={`Which competitor has better pricing for ${monitor.productName}, and what do the stored price trends show?`}
                onExport={() => downloadJson(`ecommerce-monitor-${monitor._id}.json`, data)}
                exportLabel="Export JSON"
              />
</>
            }
            metrics={[
              { label: 'Current Price', value: currentPrice },
              { label: 'Availability', value: stockText, tone: stockTone },
              { label: 'Completed Checks', value: summary.completedObservations ?? 0 },
              { label: 'Discount', value: monitor.discountPercent != null ? `-${monitor.discountPercent}%` : 'None' },
            ]}
            footnote={[
                  ...(monitor.currentPriceMinorUnits == null ? ['Current product price has not been extracted yet.'] : []),
                  'Compare currencies or product variants carefully—never rank mismatched currencies without conversion.',
                ]}
          >
            {activeTab === 'overview' && (
              <div>
                {/* 2. Key findings */}
                {biz && biz.insights.length > 0 && (
                  <section className="ns-report-section" aria-label="Key findings">
                    <h2 className="ns-report-h2">Key findings</h2>
                    <ul className="ns-report-list">
                      {biz.insights.map((line, i) => <li key={i}>{line}</li>)}
                    </ul>
                  </section>
                )}

                {/* 3. Store comparison (Prisync-style positioning) */}
                {biz && biz.rows.length > 0 && (() => {
                  const comparableValues = (primaryGroup.listings || [])
                    .filter(l => l.matchStatus !== 'different' && Number.isSafeInteger(l.listedPriceMinorUnits) && l.listedPriceMinorUnits >= 0)
                    .map(l => l.listedPriceMinorUnits);
                  const minMinor = comparableValues.length ? Math.min(...comparableValues) : null;
                  const maxMinor = comparableValues.length ? Math.max(...comparableValues) : null;
                  const spreadMinor = minMinor != null && maxMinor != null ? maxMinor - minMinor : null;
                  const inStockCount = biz.rows.filter(r => r.availability.label === 'In Stock').length;
                  const outOfStockCount = biz.rows.filter(r => r.availability.label === 'Out of Stock').length;
                  const unverifiedCount = biz.rows.filter(r => r.availability.label === 'Unverified').length;
                  const listingById = new Map((primaryGroup.listings || []).map(l => [String(l.monitorId), l]));

                  return (
                    <section className="ns-report-section" aria-label="Store comparison">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                        <h2 className="ns-report-h2" style={{ margin: 0 }}>Store comparison</h2>
                        <span style={{ fontSize: 12.5, color: 'var(--ps-text-muted)' }}>
                          {primaryGroup.productGroupName || monitor.productName} · {primaryGroup.currency}
                          {primaryGroup.condition && primaryGroup.condition !== 'unknown' ? ` · ${primaryGroup.condition}` : ''}
                          {primaryGroup.variant && primaryGroup.variant !== 'default' ? ` · ${primaryGroup.variant}` : ''}
                        </span>
                      </div>

                      {minMinor != null && (
                        <div className="ns-vis-severity-strip" aria-label="Price position summary">
                          <span className="ns-vis-sev-pill tone-good">
                            Lowest: <strong>{formatMinorUnits(minMinor, primaryGroup.currency, primaryGroup.currencyFractionDigits)}</strong>
                          </span>
                          {maxMinor != null && maxMinor !== minMinor && (
                            <>
                              <span className="ns-vis-sev-pill tone-neutral">
                                Highest: <strong>{formatMinorUnits(maxMinor, primaryGroup.currency, primaryGroup.currencyFractionDigits)}</strong>
                              </span>
                              <span className="ns-vis-sev-pill tone-warn">
                                Spread: <strong>{formatMinorUnits(spreadMinor, primaryGroup.currency, primaryGroup.currencyFractionDigits)}</strong>
                              </span>
                            </>
                          )}
                          <span className="ns-vis-sev-pill tone-good"><strong>{inStockCount}</strong> In Stock</span>
                          {outOfStockCount > 0 && <span className="ns-vis-sev-pill tone-bad"><strong>{outOfStockCount}</strong> Out of Stock</span>}
                          {unverifiedCount > 0 && <span className="ns-vis-sev-pill tone-warn"><strong>{unverifiedCount}</strong> Unverified</span>}
                        </div>
                      )}

                      <div className="ec-table-wrap">
                        <table className="ec-table">
                          <thead>
                            <tr>
                              <th>Store</th>
                              <th>Product Title</th>
                              <th>Price</th>
                              <th>Price Position</th>
                              <th>Currency</th>
                              <th>Availability</th>
                              <th>Match Confidence</th>
                              <th>Last Checked</th>
                            </tr>
                          </thead>
                          <tbody>
                            {biz.rows.map(row => {
                              const rawItem = listingById.get(String(row.monitorId));
                              return (
                                <tr key={row.monitorId} style={row.monitorId === id ? { background: 'rgba(16, 185, 129, 0.06)' } : undefined}>
                                  <td>
                                    <strong>{row.store}</strong>
                                    {row.domain && row.domain !== row.store ? <small style={{ display: 'block', color: 'var(--ps-text-muted)' }}>{row.domain}</small> : null}
                                  </td>
                                  <td style={{ maxWidth: 220 }}>{row.productTitle}</td>
                                  <td><strong>{row.priceFormatted}</strong></td>
                                  <td>
                                    <PricePositionTrack
                                      value={rawItem?.listedPriceMinorUnits}
                                      min={minMinor}
                                      max={maxMinor}
                                      excluded={row.excludedFromComparison}
                                    />
                                  </td>
                                  <td>{row.currency}</td>
                                  <td><span className={`ps-badge ${row.availability.tone}`}>{row.availability.label}</span></td>
                                  <td>
                                    <span className={`ps-badge ${row.matchTone === 'good' ? 'completed' : row.matchTone === 'bad' ? 'failed' : ''}`}>
                                      {row.matchConfidence}
                                    </span>
                                    {row.excludedFromComparison && (
                                      <small style={{ display: 'block', color: 'var(--ps-amber)', marginTop: 2 }}>Excluded from price comparison</small>
                                    )}
                                  </td>
                                  <td>
                                    <span>{row.lastChecked}</span>
                                    {row.isStale && <small style={{ display: 'block', color: 'var(--ps-accent-rose)' }}>Stale</small>}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {comparisonGroups.length > 1 && (
                        <p style={{ margin: '10px 0 0', fontSize: 12.5, color: 'var(--ps-text-muted)' }}>
                          {comparisonGroups.length - 1} additional comparison bucket{comparisonGroups.length - 1 === 1 ? ' is' : 's are'} separated by currency, variant, or condition in the Details tab.
                        </p>
                      )}
                    </section>
                  );
                })()}

                {/* 4. Recommended next action */}
                {biz?.recommendedAction && (
                  <section className="ns-report-section" aria-label="Recommended next action">
                    <h2 className="ns-report-h2">Recommended next action</h2>
                    <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: 'var(--ps-text-primary)' }}>
                      {diagnostic?.action || biz.recommendedAction}
                    </p>
                  </section>
                )}

                {/* 5. Technical evidence (expandable) */}
                <details className="ns-report-advanced" style={{ marginTop: 14 }}>
                  <summary>Technical evidence &amp; product details</summary>
                  <div style={{ display: 'grid', gap: 14, marginTop: 12 }}>
                    <div className="ec-product-heading" style={{ border: 'none', padding: 0, background: 'transparent', marginBottom: 0 }}>
                      <div className="ec-product-identity">
                        {monitor.productImageUrl && !imgBroken && (
                          <img
                            className="ec-product-thumb"
                            src={monitor.productImageUrl}
                            alt={monitor.extractedTitle || monitor.productName}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() => setImgBroken(true)}
                          />
                        )}
                        <div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 13, color: 'var(--ps-text-secondary)', margin: '0 0 8px' }}>
                            {monitor.brand && <span><strong>Brand:</strong> {monitor.brand}</span>}
                            {monitor.model && <span><strong>Model:</strong> {monitor.model}</span>}
                            {monitor.variant && <span><strong>Variant:</strong> {monitor.variant}</span>}
                            {monitor.seller && <span><strong>Seller:</strong> {monitor.seller}</span>}
                            {monitor.deliveryInfo && <span><strong>Delivery:</strong> {monitor.deliveryInfo}</span>}
                            {monitor.warrantyInfo && <span><strong>Warranty:</strong> {monitor.warrantyInfo}</span>}
                            {monitor.condition && monitor.condition !== 'unknown' && <span><strong>Condition:</strong> {monitor.condition}</span>}
                            {monitor.identifiers?.sku && <span><strong>SKU:</strong> {monitor.identifiers.sku}</span>}
                            {monitor.identifiers?.gtin && <span><strong>GTIN:</strong> {monitor.identifiers.gtin}</span>}
                            {monitor.lowestObservedPriceMinorUnits != null && (
                              <span><strong>Historical Low:</strong> {formatMinorUnits(monitor.lowestObservedPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}</span>
                            )}
                          </div>
                          {monitor.latestPriceSource && (
                            <p style={{ margin: '4px 0', fontSize: 12.5, color: 'var(--ps-text-muted)' }}>
                              Price source: <code>{monitor.latestPriceSource}</code>
                              {monitor.latestStockSource ? <> · Stock source: <code>{monitor.latestStockSource}</code></> : ' · Stock source: not verified'}
                            </p>
                          )}
                          {monitor.stockWarning && (
                            <p style={{ margin: '6px 0', fontSize: 12.5, color: 'var(--ps-amber)' }}>
                              {monitor.stockWarning}
                            </p>
                          )}
                          {monitor.matchStatus && (
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '8px 0' }}>
                              <span className={`ps-badge ${(MATCH_STATUS_META[monitor.matchStatus]?.tone === 'good') ? 'completed' : (MATCH_STATUS_META[monitor.matchStatus]?.tone === 'bad') ? 'failed' : ''}`}>
                                {MATCH_STATUS_META[monitor.matchStatus]?.label || monitor.matchStatus}
                              </span>
                              {monitor.isStale && <span className="ps-badge failed">Stale observation</span>}
                              <button type="button" className="ps-btn-dark" style={{ height: 26, fontSize: 11, padding: '0 8px' }} disabled={stateBusy} onClick={() => handleMatchReview('verified')}>Verify Match</button>
                              <button type="button" className="ps-btn-dark" style={{ height: 26, fontSize: 11, padding: '0 8px' }} disabled={stateBusy} onClick={() => handleMatchReview('different')}>Mark Different</button>
                            </div>
                          )}
                          {monitor.productDescription && (
                            <p className="ec-product-desc">{monitor.productDescription}</p>
                          )}
                        </div>
                      </div>
                      <div className="ec-current-price">
                        <small>LATEST VALID PRICE</small>
                        <strong>{currentPrice}</strong>
                        {monitor.originalPriceMinorUnits != null && (
                          <span className="ec-compare-price">
                            {formatMinorUnits(monitor.originalPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}
                          </span>
                        )}
                        <span className={`ec-direction ${monitor.priceDirection || 'unknown'}`}>
                          {monitor.priceDirection === 'increase' ? '↑ Price increased' : monitor.priceDirection === 'decrease' ? '↓ Price decreased' : monitor.priceDirection === 'unchanged' ? 'No change' : monitor.priceDirection === 'initial' ? 'Initial observation' : 'Pending change'}
                          {monitor.previousPriceMinorUnits != null && monitor.priceDirection !== 'initial' ? ` (${formatPriceDelta(monitor.currentPriceMinorUnits, monitor.previousPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)})` : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                </details>

                {/* 6. Export report */}
                <section className="ns-report-section" aria-label="Export report" style={{ marginTop: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <h2 className="ns-report-h2" style={{ margin: 0 }}>Export report</h2>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {['pdf', 'html', 'csv', 'json'].map(fmt => (
                        <button key={fmt} type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => handleExportReport(fmt)}>
                          Export {fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <ServiceAiInsightCard
                  serviceType="ECOMMERCE_MONITOR"
                  targetId={id}
                  targetLabel={monitor.productName}
                  onInsightLoaded={ins => {
                    if (Array.isArray(ins?.competitorComparison)) setCompetitorRows(ins.competitorComparison);
                  }}
                />
              </div>
            )}

            {activeTab === 'details' && (
              <div style={{ display: 'grid', gap: 16 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 12.5, color: 'var(--ps-text-secondary)' }}>Download Report:</span>
                  {['pdf', 'html', 'csv', 'json'].map(fmt => (
                    <button key={fmt} type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => handleExportReport(fmt)}>
                      Export {fmt.toUpperCase()}
                    </button>
                  ))}
                </div>

                {Array.isArray(data?.comparisons) && data.comparisons.length > 0 && data.comparisons.map(grp => (
                  <section key={grp.bucketKey} className="ec-panel">
                    <div className="ec-panel-heading">
                      <div>
                        <h2>Seller Comparison — {grp.productGroupName} ({grp.currency})</h2>
                        <span style={{ fontSize: 12, color: 'var(--ps-text-secondary)' }}>{grp.comparisonBasisLabel}</span>
                      </div>
                      {grp.bestAvailableOffer && (
                        <strong style={{ fontSize: 13, color: 'var(--ps-emerald, #059669)' }}>
                          Lowest Observed: {grp.bestAvailableOffer.seller} ({formatMinorUnits(grp.bestAvailableOffer.priceMinorUnits, grp.currency, grp.currencyFractionDigits)})
                        </strong>
                      )}
                    </div>
                    <div className="ec-table-wrap">
                      <table className="ec-table">
                        <thead><tr><th>Seller</th><th>Match</th><th>Listed Price</th><th>Shipping / Delivered</th><th>Stock</th><th>Freshness</th></tr></thead>
                        <tbody>
                          {grp.listings.map(row => (
                            <tr key={row.monitorId} style={row.monitorId === id ? { background: 'rgba(16, 185, 129, 0.08)' } : undefined}>
                              <td><strong>{row.seller}</strong><small>{row.websiteDomain}</small></td>
                              <td>{MATCH_STATUS_META[row.matchStatus]?.label || row.matchStatus}</td>
                              <td><strong>{row.listedPriceMinorUnits != null ? formatMinorUnits(row.listedPriceMinorUnits, grp.currency, grp.currencyFractionDigits) : 'Pending'}</strong></td>
                              <td>{row.deliveredPriceMinorUnits != null ? formatMinorUnits(row.deliveredPriceMinorUnits, grp.currency, grp.currencyFractionDigits) : (row.deliveryInfo || 'Listed only')}</td>
                              <td>
                                {(() => {
                                  const meta = getAvailabilityBadgeMeta(row.stockAvailable);
                                  return <span className={`ps-badge ${meta.tone}`}>{meta.label}</span>;
                                })()}
                              </td>
                              <td>{row.isStale ? 'Stale' : 'Fresh'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ))}

                {(!data?.comparisons?.length && competitorRows.length > 1) ? (
                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Tracked Products ({competitorRows.length})</h2></div>
                    </div>
                    <div className="ec-table-wrap">
                      <table className="ec-table">
                        <thead><tr><th>Product</th><th>Store</th><th>Price</th><th>Original</th><th>Discount</th><th>Stock</th></tr></thead>
                        <tbody>
                          {competitorRows.map(row => (
                            <tr key={row.monitorId} style={row.isCurrentTarget ? { background: 'rgba(16, 185, 129, 0.08)' } : undefined}>
                              <td><strong>{row.productName}</strong>{row.currencyCompatible === false && <small style={{ color: 'var(--ps-amber, #d97706)' }}> ({row.currency})</small>}</td>
                              <td>{row.domain || '—'}</td>
                              <td><strong>{row.currentPriceFormatted || 'Pending'}</strong></td>
                              <td>{row.originalPriceFormatted || '—'}</td>
                              <td>{row.discountPercent != null ? `-${row.discountPercent}%` : '—'}</td>
                              <td>
                                {(() => {
                                  const meta = getAvailabilityBadgeMeta(row.stockAvailable);
                                  return <span className={`ps-badge ${meta.tone}`}>{meta.label}</span>;
                                })()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ) : (!data?.comparisons?.length && (
                  <section className="ec-panel">
                    <div className="ec-empty">Add additional competitor product monitors in the same project to compare sellers side by side.</div>
                  </section>
                ))}

                {alertsForm && (
                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Price &amp; Stock Alert Rules</h2></div>
                      <span>Notifications + Brevo email without duplicate alerts</span>
                    </div>
                    <form onSubmit={handleSaveAlerts} className="ec-form-grid">
                      <label className="ec-field">
                        <span>Alert when price at or below ({monitor.currency})</span>
                        <input type="text" value={alertsForm.priceBelow} placeholder="e.g. 250.00" onChange={e => setAlertsForm(p => ({ ...p, priceBelow: e.target.value }))} />
                      </label>
                      <label className="ec-field">
                        <span>Minimum drop % to trigger alert</span>
                        <input type="number" min="0.1" max="99" step="0.5" value={alertsForm.priceDropPercent} placeholder="Any drop" onChange={e => setAlertsForm(p => ({ ...p, priceDropPercent: e.target.value }))} />
                      </label>
                      <label className="ec-field">
                        <span>Alert cooldown (minutes)</span>
                        <input type="number" min="0" max="10080" value={alertsForm.cooldownMinutes} onChange={e => setAlertsForm(p => ({ ...p, cooldownMinutes: e.target.value }))} />
                      </label>
                      <div className="ec-field" style={{ justifyContent: 'center', gap: 6 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <input type="checkbox" checked={alertsForm.restockAlert} onChange={e => setAlertsForm(p => ({ ...p, restockAlert: e.target.checked }))} /> Restock alerts
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <input type="checkbox" checked={alertsForm.outOfStockAlert} onChange={e => setAlertsForm(p => ({ ...p, outOfStockAlert: e.target.checked }))} /> Out-of-stock alerts
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <input type="checkbox" checked={alertsForm.priceIncreaseEnabled} onChange={e => setAlertsForm(p => ({ ...p, priceIncreaseEnabled: e.target.checked }))} /> Price increase alerts
                        </label>
                      </div>
                      <div style={{ gridColumn: '1 / -1' }}>
                        <button type="submit" className="ps-btn-white" disabled={alertsBusy}>{alertsBusy ? 'Saving…' : 'Save Alert Rules'}</button>
                      </div>
                    </form>
                  </section>
                )}

                <section className="ec-panel ec-budget-progress">
                  <div className="ec-panel-heading">
                    <div><h2>Monitor Configuration</h2></div>
                    <span>{monitor.scheduledRuns} / {monitor.maxRuns} checks</span>
                  </div>
                  <div className="ec-progress-row">
                    <div><span>Credits consumed</span><strong>{monitor.spentCredits} / {monitor.creditBudget} credits</strong></div>
                    <progress max={Math.max(1, monitor.creditBudget || 0)} value={Math.min(monitor.spentCredits || 0, monitor.creditBudget || 0)} />
                  </div>
                </section>
              </div>
            )}

            {activeTab === 'history' && (
              <div style={{ display: 'grid', gap: 16 }}>
                <section className="ec-panel">
                  <div className="ec-panel-heading">
                    <div><h2>Observed Price Trend</h2></div>
                    <span>{summary.completedObservations} valid observation(s)</span>
                  </div>
                  <PriceChart observations={observations} currency={monitor.currency} exponent={monitor.currencyFractionDigits} />
                </section>

                {monitor.stockFieldPath && (
                  <section className="ec-panel">
                    <div className="ec-panel-heading">
                      <div><h2>Stock Timeline</h2></div>
                      <span>{summary.availabilitySamples} sample(s)</span>
                    </div>
                    {stockRows.length ? (
                      <>
                        <div style={{ display: 'flex', gap: 3, height: 10, borderRadius: 99, overflow: 'hidden', marginBottom: 12, background: 'var(--ps-border-subtle, #18181b)' }}>
                          {stockRows.slice(-60).map(row => <span key={row.sequence} title={`Check #${row.sequence}: ${row.stockAvailable ? 'In stock' : 'Out of stock'}`} style={{ flex: 1, background: row.stockAvailable ? '#10b981' : '#ef4444' }} />)}
                        </div>
                        <div className="ec-stock-timeline">{stockRows.slice(-25).map(row => <div key={row.sequence} className="ec-stock-event"><i className={row.stockAvailable ? 'in' : 'out'} /><strong>{row.stockAvailable ? 'In stock' : 'Out of stock'}</strong><span>Check {row.sequence}</span><time>{displayTimestamp(row.completedAt)}</time></div>)}</div>
                      </>
                    ) : <div className="ec-empty">Stock availability has not been recorded yet.</div>}
                  </section>
                )}
              </div>
            )}

            {activeTab === 'evidence' && (
              <section className="ec-panel">
                <div className="ec-panel-heading">
                  <div><h2>Observation Log</h2></div>
                  <button type="button" className="ps-btn-dark" onClick={() => downloadCsv(`ecommerce-monitor-${monitor._id}.csv`, ['Sequence', 'Status', 'Observed Price', 'Currency', 'Direction', 'Change %', 'Stock Available', 'Region', 'HTTP Status', 'Latency (ms)', 'Timestamp', 'Error'], observations.map(o => [o.sequence, o.status, observedPrice(o, monitor.currency, monitor.currencyFractionDigits), monitor.currency, o.direction || '', o.priceChangePercent ?? '', o.stockAvailable === true ? 'In Stock' : o.stockAvailable === false ? 'Out of Stock' : '', o.nodeRegion || monitor.targetRegion || '', o.httpStatus ?? '', o.responseLatencyMs ?? '', o.completedAt || o.scheduledAt || '', o.errorReason || '']))}>Export CSV</button>
                </div>
                {observations.length ? <>
                  <div className="ec-table-wrap">
                    <table className="ec-table ec-observations">
                      <thead><tr><th>Check</th><th>Observed at</th><th>Region</th><th>Price</th><th>Change</th><th>Stock</th><th>HTTP</th><th>Latency</th><th>State</th></tr></thead>
                      <tbody>
                        {observations.slice((obsPage - 1) * 25, obsPage * 25).map(row => (
                          <tr key={`${row.sequence}-${row.status}`}>
                            <td>#{row.sequence}</td>
                            <td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td>
                            <td>{row.nodeRegion || monitor.targetRegion || '—'}</td>
                            <td>{observedPrice(row, monitor.currency, monitor.currencyFractionDigits)}{row.discountPercent != null && <small><span className="ec-discount-badge">-{row.discountPercent}%</span></small>}</td>
                            <td>{row.status !== 'observed' ? '—' : row.direction === 'increase' ? `↑ ${row.priceChangePercent ?? '—'}%` : row.direction === 'decrease' ? `↓ ${row.priceChangePercent != null ? String(row.priceChangePercent).replace(/^-/, '') : '—'}%` : row.direction === 'initial' ? 'Initial' : row.direction === 'unchanged' ? 'Unchanged' : 'Unknown'}</td>
                            <td>{observedStock(row)}</td>
                            <td>{row.httpStatus ?? '—'}</td>
                            <td>{Number.isFinite(row.responseLatencyMs) ? `${row.responseLatencyMs} ms` : '—'}</td>
                            <td><span className={`ec-status ${row.status}`}>{row.status}</span>{row.errorReason && <small className="ec-observation-error">{row.errorReason}</small>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {observations.length > 25 && <div className="ev-pagination" style={{ marginTop: 12 }}><button type="button" className="ps-btn-dark" disabled={obsPage <= 1} onClick={() => setObsPage(p => p - 1)}>Previous</button><span>Page {obsPage} of {Math.ceil(observations.length / 25)}</span><button type="button" className="ps-btn-dark" disabled={obsPage >= Math.ceil(observations.length / 25)} onClick={() => setObsPage(p => p + 1)}>Next</button></div>}
                </> : <div className="ec-empty">No observations recorded yet.</div>}
                <p className="ec-footnote">Failed, CAPTCHA-blocked, or malformed checks never overwrite previously validated price history.</p>
              </section>
            )}

            {showConfirm && <div className="ec-modal-backdrop" role="presentation"><section className="ec-confirm" role="dialog" aria-modal="true" aria-labelledby="ec-cancel-title"><h2 id="ec-cancel-title">Stop future product checks?</h2><p>Queued checks will be cancelled and unspent reserved budget will be refunded.</p><div className="ec-actions"><button className="ps-btn-dark" disabled={cancelling} onClick={() => setShowConfirm(false)}>Keep monitor</button><button className="ps-btn-danger" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling…' : 'Confirm cancellation'}</button></div></section></div>}
          </ServiceResultShell>
        );
      })()}
    </main>
  </ClientLayout>;
}
