import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  ECOMMERCE_SERVICE_TAGLINE,
  displayTimestamp,
  formatMinorUnits,
  formatPriceDelta,
  isEcommerceCreationEnabled,
  summarizeMonitors,
} from './ecommerceMonitorView';
import './EcommerceMonitors.css';

const metrics = [
  ['total', 'Products monitored'], ['active', 'Active monitors'], ['inStock', 'In stock'],
  ['outOfStock', 'Out of stock'], ['changes', 'Products with price movement'], ['checks', 'Completed checks'], ['credits', 'Credits consumed'],
];

export default function EcommerceMonitors() {
  const navigate = useNavigate();
  const { socket } = useSocket();
  const [monitors, setMonitors] = useState([]);
  const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const load = useCallback(async signal => {
    setLoading(true); setError('');
    try {
      const capRes = await axiosInstance.get('/tasks/capabilities', { signal });
      setCapabilities(capRes.data);
      let listRes;
      try { listRes = await axiosInstance.get('/ecommerce-monitors?limit=100', { signal }); }
      catch (err) {
        if (err.response?.status === 404 && err.response?.data?.code === 'SERVICE_UNAVAILABLE' && capRes.data?.ecommerceMonitorEnabled !== true) {
          setMonitors([]);
          setError('Historical monitor reads are unavailable while the e-commerce backend capability is disabled.');
          return;
        }
        throw err;
      }
      if (listRes.data?.serviceType !== 'ECOMMERCE_MONITOR' || !Array.isArray(listRes.data?.monitors)) throw new Error('The monitor history response is incomplete.');
      setCapabilities(capRes.data); setMonitors(listRes.data.monitors);
    } catch (err) {
      if (err.code !== 'ERR_CANCELED') setError(err.response?.data?.message || err.message || 'Could not load stored product monitors.');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { const controller = new AbortController(); void Promise.resolve().then(() => { if (!controller.signal.aborted) return load(controller.signal); }); return () => controller.abort(); }, [load, revision]);
  useEffect(() => {
    if (!socket) return undefined;
    const onMonitorUpdated = () => setRevision(v => v + 1);
    socket.on('monitor:updated', onMonitorUpdated);
    return () => socket.off('monitor:updated', onMonitorUpdated);
  }, [socket]);
  const summary = useMemo(() => summarizeMonitors(monitors), [monitors]);
  const canCreate = isEcommerceCreationEnabled(capabilities);
  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState('all');
  const [viewMode, setViewMode] = useState('cards');

  const filteredMonitors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return monitors.filter(m => {
      if (stockFilter === 'in' && m.stockAvailable !== true) return false;
      if (stockFilter === 'out' && m.stockAvailable !== false) return false;
      if (q) {
        const hay = `${m.productName || ''} ${m.extractedTitle || ''} ${m.websiteDomain || ''} ${m.productUrl || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [monitors, searchQuery, stockFilter]);

  const comparisonGroups = useMemo(() => {
    const byCurrency = new Map();
    for (const m of monitors) {
      if (m.currentPriceMinorUnits == null) continue;
      const cur = String(m.currency || 'USD').toUpperCase();
      if (!byCurrency.has(cur)) byCurrency.set(cur, []);
      byCurrency.get(cur).push(m);
    }
    return [...byCurrency.entries()]
      .filter(([, rows]) => rows.length >= 2)
      .map(([currency, rows]) => ({
        currency,
        rows: [...rows].sort((a, b) => (a.currentPriceMinorUnits ?? 0) - (b.currentPriceMinorUnits ?? 0)),
      }));
  }, [monitors]);

  const mixedCurrencyCount = useMemo(() => {
    const distinct = new Set(monitors.filter(m => m.currentPriceMinorUnits != null).map(m => String(m.currency || 'USD').toUpperCase()));
    return distinct.size;
  }, [monitors]);

  return <ClientLayout pageTitle="E-commerce Monitoring" pageSubtitle="">
    <main className="ec-page">
      <header className="ps-page-header ec-header"><div><p className="ec-kicker">NETSHARE / PRODUCT INTELLIGENCE</p><h1 className="ps-page-title">E-commerce monitoring</h1><p className="ps-page-subtitle">{ECOMMERCE_SERVICE_TAGLINE}</p></div><div className="ec-actions"><button className="ps-btn-dark" disabled={loading} onClick={() => setRevision(value => value + 1)}>Refresh</button>{canCreate && <Link className="ps-btn-white" to="/client/ecommerce-monitors/new">Create monitor</Link>}</div></header>
      {capabilities && !canCreate && <div className="ec-notice" role="status"><strong>Monitor creation is disabled</strong><span>Both ECOMMERCE_MONITOR and PUBLIC_DATA_FETCH capabilities must be enabled. Previously persisted history remains available when the backend allows reads.</span></div>}
      {error && <div className="ps-alert error" role="alert"><span>{error}</span><button className="ps-btn-dark" onClick={() => setRevision(value => value + 1)}>Retry</button></div>}
      <section className="ec-metrics" aria-label="Persisted product monitoring summary">{metrics.map(([key, label]) => <article className="ec-metric" key={key}><span>{label}</span><strong>{loading && !monitors.length ? 'Loading' : error && !monitors.length ? 'Unavailable' : summary[key]}</strong><small>From stored monitor records</small></article>)}</section>
      <section className="ec-guide-grid" aria-label="How e-commerce monitoring works">
        <article className="ec-guide-card">
          <h3>Track what matters</h3>
          <p>Spot competitor price drops, promotional discounts, stock-outs, restocks, and product description edits automatically without manual checking.</p>
        </article>
        <article className="ec-guide-card">
          <h3>How monitoring works</h3>
          <ul>
            <li>1. Paste a public HTTPS product page URL or JSON feed and pick a region.</li>
            <li>2. Residential Android nodes periodically extract structured price, discount, image, description, and stock metadata.</li>
            <li>3. Alerts notify you on price drops, restocks, or blocked/unsupported pages.</li>
          </ul>
        </article>
        <article className="ec-guide-card">
          <h3>Use cases &amp; credit pricing</h3>
          <p>Ideal for competitor pricing, flash-sale tracking, and distributor MAP audits. Checks bill per run with automatic unused budget refunds (<Link className="ec-inline-link" to="/client/marketplace">view credit packs</Link>).</p>
        </article>
      </section>
      <section className="ec-panel">
        <div className="ec-panel-heading" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div><p className="ec-kicker">MONITOR INVENTORY</p><h2>Tracked products</h2></div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="search"
              placeholder="Search products or domains..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{ background: 'rgba(2,6,23,0.65)', border: '1px solid rgba(148,163,184,0.25)', borderRadius: 8, padding: '6px 10px', color: '#f8fafc', fontSize: 13 }}
            />
            {[['all', 'All'], ['in', 'In Stock'], ['out', 'Out of Stock']].map(([val, lbl]) => (
              <button key={val} type="button" className={stockFilter === val ? 'ps-btn-white' : 'ps-btn-dark'} onClick={() => setStockFilter(val)} style={{ fontSize: 12, padding: '6px 10px' }}>{lbl}</button>
            ))}
            <button type="button" className="ps-btn-dark" onClick={() => setViewMode(v => (v === 'cards' ? 'table' : 'cards'))} style={{ fontSize: 12, padding: '6px 10px' }}>
              {viewMode === 'cards' ? 'Table View' : 'Card View'}
            </button>
          </div>
        </div>
        {loading && !monitors.length ? <div className="ec-empty">Loading saved product monitors…</div> : !error && !filteredMonitors.length ? <div className="ec-empty"><strong>{monitors.length ? 'No products match current filters' : 'No product monitors yet'}</strong><p>{monitors.length ? 'Clear your search or stock filter to view tracked products.' : 'When a monitor is created and its first real observation is stored, its price and availability history will appear here.'}</p>{canCreate && !monitors.length && <Link className="ps-btn-white" to="/client/ecommerce-monitors/new">Set up a monitor</Link>}</div> : viewMode === 'cards' ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 16 }}>
            {filteredMonitors.map(monitor => {
              const delta = formatPriceDelta(monitor.currentPriceMinorUnits, monitor.previousPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits);
              return (
                <article
                  key={monitor._id}
                  onClick={() => navigate(`/client/ecommerce-monitors/${monitor._id}`)}
                  tabIndex={0}
                  onKeyDown={event => { if (event.key === 'Enter') navigate(`/client/ecommerce-monitors/${monitor._id}`); }}
                  style={{ cursor: 'pointer', background: 'rgba(15, 23, 42, 0.72)', border: '1px solid rgba(148, 163, 184, 0.2)', borderRadius: 14, padding: 16, display: 'grid', gap: 10 }}
                >
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                    {monitor.productImageUrl ? (
                      <img src={monitor.productImageUrl} alt={monitor.extractedTitle || monitor.productName} style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 10, border: '1px solid rgba(148,163,184,0.2)', flexShrink: 0 }} loading="lazy" referrerPolicy="no-referrer" />
                    ) : (
                      <div style={{ width: 64, height: 64, borderRadius: 10, background: 'rgba(30,41,59,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#64748b', flexShrink: 0 }}>No Image</div>
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong style={{ display: 'block', color: '#f8fafc', fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{monitor.extractedTitle || monitor.productName}</strong>
                      <small style={{ color: '#94a3b8', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{monitor.websiteDomain || monitor.productUrl}</small>
                      <span className={`ec-stock ${monitor.stockAvailable === true ? 'in' : monitor.stockAvailable === false ? 'out' : 'unknown'}`} style={{ marginTop: 6, display: 'inline-block' }}>
                        {monitor.stockAvailable === true ? 'In stock' : monitor.stockAvailable === false ? 'Out of stock' : 'Stock unknown'}
                      </span>
                    </div>
                  </div>
                  {monitor.productDescription && <p style={{ margin: 0, fontSize: 12.5, color: '#cbd5e1', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{monitor.productDescription}</p>}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8, borderTop: '1px solid rgba(148,163,184,0.12)', paddingTop: 10 }}>
                    <div>
                      <strong style={{ fontSize: 18, color: '#38bdf8' }}>{monitor.currentPrice == null ? 'Pending' : formatMinorUnits(monitor.currentPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}</strong>
                      {monitor.originalPriceMinorUnits != null && <span className="ec-compare-price" style={{ marginLeft: 8 }}>{formatMinorUnits(monitor.originalPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}</span>}
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {monitor.discountPercent != null && <span className="ec-discount-badge">-{monitor.discountPercent}% OFF</span>}
                      <span className={`ec-direction ${monitor.priceDirection || 'unknown'}`}>{monitor.priceDirection === 'increase' ? '↑ Up' : monitor.priceDirection === 'decrease' ? '↓ Drop' : monitor.priceDirection || '—'}</span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: '#94a3b8' }}>
                    <span>{delta && monitor.priceDirection !== 'initial' ? delta : `${Number(monitor.completedRuns || 0)} checks · ${monitor.targetRegion}`}</span>
                    <span>{displayTimestamp(monitor.lastObservedAt)}</span>
                  </div>
                </article>
              );
            })}
          </div>
        ) : <div className="ec-table-wrap"><table className="ec-table"><thead><tr><th>Product</th><th>Latest price</th><th>Change</th><th>Stock</th><th>Region</th><th>Checks</th><th>Last observation</th><th>Status</th></tr></thead><tbody>{filteredMonitors.map(monitor => {
          const delta = formatPriceDelta(monitor.currentPriceMinorUnits, monitor.previousPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits);
          return <tr key={monitor._id} onClick={() => navigate(`/client/ecommerce-monitors/${monitor._id}`)} tabIndex="0" onKeyDown={event => { if (event.key === 'Enter') navigate(`/client/ecommerce-monitors/${monitor._id}`); }}><td><div className="ec-product-row-flex">{monitor.productImageUrl && <img className="ec-product-thumb-sm" src={monitor.productImageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />}<div><strong>{monitor.productName}</strong><small>{monitor.websiteDomain ? `${monitor.websiteDomain} · ` : ''}{monitor.productUrl}</small></div></div></td><td>{monitor.currentPrice == null ? 'Not recorded' : formatMinorUnits(monitor.currentPriceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}{monitor.discountPercent != null && <small><span className="ec-discount-badge">-{monitor.discountPercent}% OFF</span></small>}</td><td><span className={`ec-direction ${monitor.priceDirection || 'unknown'}`}>{monitor.priceDirection === 'increase' ? '↑ Increase' : monitor.priceDirection === 'decrease' ? '↓ Decrease' : monitor.priceDirection === 'unchanged' ? 'Unchanged' : monitor.priceDirection === 'initial' ? 'Initial' : '—'}{monitor.priceChangePercent != null && monitor.priceDirection !== 'initial' ? ` · ${monitor.priceDirection === 'decrease' ? String(monitor.priceChangePercent).replace(/^-/, '') : monitor.priceChangePercent}%` : ''}</span>{delta && monitor.priceDirection !== 'initial' && delta !== 'No change' && <small>{delta}</small>}</td><td><span className={`ec-stock ${monitor.stockAvailable === true ? 'in' : monitor.stockAvailable === false ? 'out' : 'unknown'}`}>{monitor.stockAvailable === true ? 'In stock' : monitor.stockAvailable === false ? 'Out of stock' : 'Unknown'}</span></td><td>{monitor.targetRegion}</td><td>{Number(monitor.completedRuns || 0)} complete <span className="ec-muted">/ {Number(monitor.failedRuns || 0)} failed</span>{monitor.lastFailureCategory && <small style={{ color: '#fbbf24' }}>{monitor.lastFailureCategory.replaceAll('_', ' ')}</small>}</td><td>{displayTimestamp(monitor.lastObservedAt)}</td><td><span className={`ec-status ${monitor.status}`}>{monitor.status?.replaceAll('_', ' ') || 'Unknown'}</span></td></tr>;
        })}</tbody></table></div>}
      </section>

      {mixedCurrencyCount > 1 && (
        <div className="ec-notice" role="status">
          <strong>Multiple currencies tracked</strong>
          <span>Products with different currencies ({mixedCurrencyCount} currencies) are grouped separately below and never ranked together without exchange conversion.</span>
        </div>
      )}

      {comparisonGroups.map((group) => (
        <section key={group.currency} className="ec-panel">
          <div className="ec-panel-heading">
            <div><p className="ec-kicker">CROSS-STORE BENCHMARK ({group.currency})</p><h2>Competitor &amp; Tracked Product Comparison ({group.currency})</h2></div>
            <span>Sorted lowest to highest in {group.currency}</span>
          </div>
          <div className="ec-table-wrap">
            <table className="ec-table">
              <thead><tr><th>Rank</th><th>Product</th><th>Store / Domain</th><th>Current Price</th><th>Discount</th><th>Availability</th><th>Last Checked</th></tr></thead>
              <tbody>
                {group.rows.map((m, idx) => (
                  <tr key={m._id} onClick={() => navigate(`/client/ecommerce-monitors/${m._id}`)} style={{ cursor: 'pointer' }}>
                    <td><strong>#{idx + 1}</strong></td>
                    <td><strong>{m.extractedTitle || m.productName}</strong></td>
                    <td>{m.websiteDomain || '—'}</td>
                    <td><strong>{formatMinorUnits(m.currentPriceMinorUnits, m.currency, m.currencyFractionDigits)}</strong></td>
                    <td>{m.discountPercent != null ? <span className="ec-discount-badge">-{m.discountPercent}% OFF</span> : '—'}</td>
                    <td><span className={`ec-stock ${m.stockAvailable === true ? 'in' : m.stockAvailable === false ? 'out' : 'unknown'}`}>{m.stockAvailable === true ? 'In stock' : m.stockAvailable === false ? 'Out of stock' : 'Unknown'}</span></td>
                    <td>{displayTimestamp(m.lastObservedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      <p className="ec-footnote">Prices and stock are shown only when validated observations have been persisted. Failed and incomplete checks do not update product state.</p>
    </main>
  </ClientLayout>;
}
