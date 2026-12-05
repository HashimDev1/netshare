import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  actualRefundCredits,
  classifyEcommerceHealth,
  displayTimestamp,
  formatMinorUnits,
  formatPriceDelta,
  observedPrice,
  observedStock,
} from './ecommerceMonitorView';
import { downloadCsv, downloadJson } from './monitorExport';
import ServiceAiInsightCard from '../../components/client/ServiceAiInsightCard';
import './EcommerceMonitors.css';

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
      setCapabilities(cap.data); setData({ ...response.data, observations: history.data.observations });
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
  useEffect(() => {
    void Promise.resolve().then(() => {
      setImgBroken(false);
      setObsPage(1);
    });
  }, [id]);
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
  return <ClientLayout pageTitle="Product Monitor Details" pageSubtitle=""><main className="ec-page">
    <header className="ps-page-header ec-header"><div><p className="ec-kicker">PRODUCT INTELLIGENCE / OBSERVATION HISTORY</p><h1 className="ps-page-title">Product monitor details</h1><p className="ps-page-subtitle">Recorded price and stock evidence from the selected regional route.</p></div><div className="ec-actions"><Link className="ps-btn-dark" to="/client/ecommerce-monitors">Back to monitors</Link><button className="ps-btn-dark" disabled={loading} onClick={() => setRevision(value => value + 1)}>Refresh</button>{monitor && <><button type="button" className="ps-btn-dark" onClick={() => downloadCsv(`ecommerce-monitor-${monitor._id}.csv`, ['Sequence', 'Status', 'Observed Price', 'Currency', 'Direction', 'Change %', 'Stock Available', 'Region', 'HTTP Status', 'Latency (ms)', 'Timestamp', 'Error'], observations.map(o => [o.sequence, o.status, observedPrice(o, monitor.currency, monitor.currencyFractionDigits), monitor.currency, o.direction || '', o.priceChangePercent ?? '', o.stockAvailable === true ? 'In Stock' : o.stockAvailable === false ? 'Out of Stock' : '', o.nodeRegion || monitor.targetRegion || '', o.httpStatus ?? '', o.responseLatencyMs ?? '', o.completedAt || o.scheduledAt || '', o.errorReason || '']))}>Export CSV</button><button type="button" className="ps-btn-dark" onClick={() => downloadJson(`ecommerce-monitor-${monitor._id}.json`, data)}>Export JSON</button></>}{canPause && <button className="ps-btn-dark" disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}{canResume && <button className="ps-btn-white" disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}{canCancel && <button className="ps-btn-danger" onClick={() => setShowConfirm(true)}>Cancel monitor</button>}</div></header>
    {error && <div className="ps-alert error" role="alert">{error}{!monitor && <button className="ps-btn-dark" onClick={() => setRevision(value => value + 1)}>Retry</button>}</div>}{cancelError && <div className="ps-alert error" role="alert">{cancelError}</div>}
    {loading && !monitor && <div className="ec-empty">Loading persisted product observations…</div>}
    {monitor && <>
      <section className="ec-panel ec-product-heading">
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
            <span className={`ec-status ${monitor.status}`}>{monitor.status?.replaceAll('_', ' ')}</span>
            {monitor.descriptionChanged && <span className="ec-discount-badge" style={{ marginLeft: 8 }}>Description updated</span>}
            <h2>{monitor.productName}</h2>
            {monitor.extractedTitle && monitor.extractedTitle !== monitor.productName && (
              <p style={{ margin: '0 0 4px', color: '#cbd5e1' }}>Page title: {monitor.extractedTitle}</p>
            )}
            <a href={monitor.productUrl} target="_blank" rel="noreferrer">{monitor.websiteDomain ? `${monitor.websiteDomain} · ` : ''}{monitor.productUrl}</a>
            <p>{monitor.targetRegion} · every {monitor.intervalMinutes} minutes · {monitor.scheduledRuns} / {monitor.maxRuns} scheduled checks{monitor.nextRunAt ? ` · next check: ${displayTimestamp(monitor.nextRunAt)}` : ''}</p>
            {monitor.productDescription && (
              <p className="ec-product-desc">{monitor.productDescription}</p>
            )}
          </div>
        </div>
        <div className="ec-current-price">
          <small>LATEST VALID PRICE</small>
          <strong>{monitor.currentPriceMinorUnits == null ? 'Not recorded' : formatMinorUnits(monitor.currentPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}</strong>
          {(monitor.originalPriceMinorUnits != null || monitor.discountPercent != null || monitor.promotionText) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {monitor.originalPriceMinorUnits != null && (
                <span className="ec-compare-price">
                  {formatMinorUnits(monitor.originalPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}
                </span>
              )}
              {monitor.discountPercent != null && (
                <span className="ec-discount-badge">-{monitor.discountPercent}% OFF</span>
              )}
              {monitor.promotionText && (
                <span className="ec-discount-badge">{monitor.promotionText}</span>
              )}
            </div>
          )}
          <span className={`ec-direction ${monitor.priceDirection || 'unknown'}`}>
            {monitor.priceDirection === 'increase' ? '↑ Price increased' : monitor.priceDirection === 'decrease' ? '↓ Price decreased' : monitor.priceDirection === 'unchanged' ? 'No change' : monitor.priceDirection === 'initial' ? 'Initial observation' : 'No valid change recorded'}
            {monitor.priceChangePercent != null && monitor.priceDirection !== 'initial' ? ` · ${monitor.priceDirection === 'decrease' ? String(monitor.priceChangePercent).replace(/^-/, '') : monitor.priceChangePercent}%` : ''}
            {monitor.previousPriceMinorUnits != null && monitor.priceDirection !== 'initial' ? ` (${formatPriceDelta(monitor.currentPriceMinorUnits, monitor.previousPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)})` : ''}
          </span>
          <span className={`ec-stock ${monitor.stockAvailable === true ? 'in' : monitor.stockAvailable === false ? 'out' : 'unknown'}`}>
            {monitor.stockAvailable === true ? 'In stock' : monitor.stockAvailable === false ? 'Out of stock' : 'Stock unknown'}
          </span>
        </div>
      </section>
      {diagnostic && (
        <section className={`ec-health-banner is-${diagnostic.severity}`} role="status">
          <strong>{diagnostic.headline}</strong>
          <p>{diagnostic.detail}</p>
          <div className="ec-health-action">
            <strong>Guidance:</strong> {diagnostic.action}
          </div>
        </section>
      )}
      <ServiceAiInsightCard
        serviceType="ECOMMERCE_MONITOR"
        targetId={id}
        title="AI Market, Price & Competitor Findings"
        placeholder="Ask about discounts, price volatility, stock changes, or competitor pricing..."
        onInsightLoaded={ins => {
          if (Array.isArray(ins?.competitorComparison)) setCompetitorRows(ins.competitorComparison);
        }}
      />
      {competitorRows.length > 1 && (
        <section className="ec-panel">
          <div className="ec-panel-heading">
            <div><p className="ec-kicker">MARKET BENCHMARK</p><h2>Competitor Comparison ({competitorRows.length} tracked products)</h2></div>
            <span>Prices across your monitored product catalog</span>
          </div>
          <div className="ec-table-wrap">
            <table className="ec-table">
              <thead><tr><th>Product</th><th>Store / Domain</th><th>Current Price</th><th>Original</th><th>Discount</th><th>Stock</th></tr></thead>
              <tbody>
                {competitorRows.map(row => (
                  <tr key={row.monitorId} style={row.isCurrentTarget ? { background: 'rgba(56, 189, 248, 0.08)' } : undefined}>
                    <td><strong>{row.productName}</strong>{row.isCurrentTarget && <small style={{ color: '#38bdf8' }}>Current product</small>}{row.currencyCompatible === false && <small style={{ color: '#fbbf24' }}>Different currency ({row.currency}) — not ranked against {monitor.currency}</small>}</td>
                    <td>{row.domain || '—'}</td>
                    <td><strong>{row.currentPriceFormatted || 'Pending'}</strong></td>
                    <td>{row.originalPriceFormatted || '—'}</td>
                    <td>{row.discountPercent != null ? `-${row.discountPercent}%` : '—'}</td>
                    <td>{row.stockAvailable === true ? 'In Stock' : row.stockAvailable === false ? 'Out of Stock' : 'Unknown'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="ec-metrics ec-detail-metrics">{[['Completed checks', summary.completedObservations], ['Failed checks', summary.failedObservations], ['Price increases', summary.priceIncreases], ['Price decreases', summary.priceDecreases], ['Credits consumed', monitor.spentCredits], ['Credits refunded', monitor.refundedCredits]].map(([label, value]) => <article key={label} className="ec-metric"><span>{label}</span><strong>{Number.isFinite(value) ? value : 'Not recorded'}</strong><small>Persisted monitor data</small></article>)}</section>
      <section className="ec-panel ec-budget-progress"><div className="ec-panel-heading"><div><p className="ec-kicker">RESERVATION &amp; SCHEDULE</p><h2>Budget and check progress</h2></div><span>{monitor.status?.replaceAll('_', ' ')}</span></div><div className="ec-progress-row"><div><span>Credits consumed</span><strong>{monitor.spentCredits} / {monitor.creditBudget} credits</strong></div><progress max={Math.max(1, monitor.creditBudget || 0)} value={Math.min(monitor.spentCredits || 0, monitor.creditBudget || 0)} /></div><div className="ec-progress-breakdown"><span>Available <strong>{monitor.availableCredits}</strong></span><span>In flight <strong>{monitor.inFlightCredits}</strong></span><span>Refunded <strong>{monitor.refundedCredits}</strong></span><span>Checks scheduled <strong>{monitor.scheduledRuns} / {monitor.maxRuns}</strong></span></div></section>
      <section className="ec-panel"><div className="ec-panel-heading"><div><p className="ec-kicker">PRICE HISTORY</p><h2>Observed price trend</h2></div><span>{summary.completedObservations} valid observations</span></div><PriceChart observations={observations} currency={monitor.currency} exponent={monitor.currencyFractionDigits}/></section>
      {monitor.stockFieldPath && <section className="ec-panel"><div className="ec-panel-heading"><div><p className="ec-kicker">AVAILABILITY HISTORY</p><h2>Stock observations</h2></div><span>{summary.availabilitySamples} recorded stock checks ({stockRows.filter(r => r.stockAvailable).length} in stock · {stockRows.filter(r => !r.stockAvailable).length} out)</span></div>{stockRows.length ? <><div style={{ display: 'flex', gap: 3, height: 10, borderRadius: 99, overflow: 'hidden', marginBottom: 12, background: '#111827' }} aria-label="Product stock availability ratio">{stockRows.slice(-60).map(row => <span key={row.sequence} title={`Check #${row.sequence}: ${row.stockAvailable ? 'In stock' : 'Out of stock'}`} style={{ flex: 1, background: row.stockAvailable ? '#10b981' : '#ef4444' }} />)}</div><div className="ec-stock-timeline">{stockRows.slice(-25).map(row => <div key={row.sequence} className="ec-stock-event"><i className={row.stockAvailable ? 'in' : 'out'} /><strong>{row.stockAvailable ? 'In stock' : 'Out of stock'}</strong><span>Check {row.sequence}</span><time>{displayTimestamp(row.completedAt)}</time></div>)}</div></> : <div className="ec-empty">Stock availability has not been recorded. Failed and unknown checks do not count as stock changes.</div>}</section>}
      <section className="ec-panel"><div className="ec-panel-heading"><div><p className="ec-kicker">EXECUTION EVIDENCE</p><h2>Observation history</h2></div><span>Newest observations are shown last</span></div>{observations.length ? <><div className="ec-table-wrap"><table className="ec-table ec-observations"><thead><tr><th>Check</th><th>Observed at</th><th>Region</th><th>Price</th><th>Change</th><th>Stock</th><th>HTTP</th><th>Latency</th><th>State / details</th></tr></thead><tbody>{observations.slice((obsPage - 1) * 25, obsPage * 25).map(row => <tr key={`${row.sequence}-${row.status}`}><td>#{row.sequence}</td><td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td><td>{row.nodeRegion || monitor.targetRegion || '—'}</td><td>{observedPrice(row, monitor.currency, monitor.currencyFractionDigits)}{row.discountPercent != null && <small><span className="ec-discount-badge">-{row.discountPercent}%</span></small>}</td><td>{row.status !== 'observed' ? '—' : row.direction === 'increase' ? `↑ ${row.priceChangePercent ?? '—'}%` : row.direction === 'decrease' ? `↓ ${row.priceChangePercent != null ? String(row.priceChangePercent).replace(/^-/, '') : '—'}%` : row.direction === 'initial' ? 'Initial' : row.direction === 'unchanged' ? 'Unchanged' : 'Unknown'}</td><td>{observedStock(row)}{row.stockChanged && <small style={{ color: '#fbbf24' }}>Availability changed</small>}</td><td>{row.httpStatus ?? '—'}</td><td>{Number.isFinite(row.responseLatencyMs) ? `${row.responseLatencyMs} ms` : '—'}</td><td><span className={`ec-status ${row.status}`}>{row.status}</span>{row.descriptionChanged && <small style={{ color: '#38d6a0' }}>Description changed</small>}{row.errorReason && <small className="ec-observation-error">{row.errorReason}</small>}</td></tr>)}</tbody></table></div>{observations.length > 25 && <div className="ev-pagination" style={{ marginTop: 12 }}><button type="button" className="ps-btn-dark" disabled={obsPage <= 1} onClick={() => setObsPage(p => p - 1)}>Previous</button><span>Page {obsPage} of {Math.ceil(observations.length / 25)} ({observations.length} observations)</span><button type="button" className="ps-btn-dark" disabled={obsPage >= Math.ceil(observations.length / 25)} onClick={() => setObsPage(p => p + 1)}>Next</button></div>}</> : <div className="ec-empty">No observations have been persisted yet.</div>}<p className="ec-footnote">Failed, CAPTCHA-blocked, JS-rendered, or malformed responses never overwrite previously validated price or availability history.</p></section>
      {showConfirm && <div className="ec-modal-backdrop" role="presentation"><section className="ec-confirm" role="dialog" aria-modal="true" aria-labelledby="ec-cancel-title"><p className="ec-kicker">CANCEL MONITOR</p><h2 id="ec-cancel-title">Stop future product checks?</h2><p>Queued work may be cancelled. Any refund is determined by the backend and shown from the updated monitor record.</p><div className="ec-actions"><button className="ps-btn-dark" disabled={cancelling} onClick={() => setShowConfirm(false)}>Keep monitor</button><button className="ps-btn-danger" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling…' : 'Confirm cancellation'}</button></div></section></div>}
    </>}
  </main></ClientLayout>;
}
