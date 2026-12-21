import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ArrowLeft, Download, Package } from 'lucide-react';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  actualRefundCredits,
  buildEcommerceBusinessInsights,
  buildAxisLabels,
  buildSellerSeries,
  buildSellerTimeline,
  buildFailureExplanation,
  classifyEcommerceHealth,
  compute30DayLow,
  displayTimestamp,
  formatMinorUnits,
  formatStock,
  observedPrice,
  observedStock,
} from './ecommerceMonitorView';
import {
  buildEcommerceLadderData,
  buildEcommerceTodayMovePill,
  computeUnchangedDays,
  extractRealProductImage,
} from './trackBSignatureHelpers';
import { downloadCsv, downloadJson } from './monitorExport';
import ServiceResultActionsBar from '../../components/client/ServiceResultActionsBar';
import Timeline from '../../components/client/results/Timeline';
import LineChart from '../../components/client/results/LineChart';
import {
  SignatureStage,
  DetailsDrawer,
  DetailsButton,
  PriceLadder,
} from '../../components/client/results/signature';
import '../../styles/clientShared.css';
import './EcommerceMonitorDetails.css';

export default function EcommerceMonitorDetails() {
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
  const [notice, setNotice] = useState('');
  const [checkNowBusy, setCheckNowBusy] = useState(false);
  const [alertsForm, setAlertsForm] = useState(null);
  const [alertsBusy, setAlertsBusy] = useState(false);
  const [obsPage, setObsPage] = useState(1);

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const [cap, response, history] = await Promise.all([
        axiosInstance.get('/tasks/capabilities', { signal }),
        axiosInstance.get(`/ecommerce-monitors/${encodeURIComponent(id)}?limit=500`, { signal }),
        axiosInstance.get(`/ecommerce-monitors/${encodeURIComponent(id)}/history?limit=500`, { signal }),
      ]);
      if (!response.data?.monitor || !response.data?.summary || !Array.isArray(response.data?.observations)) {
        throw new Error('The stored observation response is incomplete.');
      }
      if (history.data?.monitorId !== id || !Array.isArray(history.data?.observations)) {
        throw new Error('The stored observation history response is incomplete.');
      }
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
    } catch (err) {
      if (err.code !== 'ERR_CANCELED') {
        setError(err.response?.data?.message || err.message || 'Could not load product observations.');
      }
    } finally {
      setLoading(false);
    }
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

  useEffect(() => { void Promise.resolve().then(() => setObsPage(1)); }, [id]);

  const monitor = data?.monitor;
  const summary = data?.summary;
  const observations = useMemo(() => (Array.isArray(data?.observations) ? data.observations : []), [data]);
  const enabled = capabilities?.ecommerceMonitorEnabled === true && capabilities?.publicDataFetchEnabled === true;
  const canPause = monitor?.status === 'active' && enabled;
  const canResume = monitor?.status === 'paused' && enabled;
  const canCancel = ['active', 'paused'].includes(monitor?.status) && enabled;
  const diagnostic = useMemo(() => classifyEcommerceHealth(monitor), [monitor]);

  const handleCheckNow = async () => {
    setCheckNowBusy(true); setCancelError(''); setNotice('');
    try {
      const res = await axiosInstance.post(`/ecommerce-monitors/${encodeURIComponent(id)}/check-now`);
      setNotice(res.data?.queued ? 'Check started. The page updates when it is done.' : 'A check is already running for this listing.');
      setRevision((v) => v + 1);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Check-now failed.');
    } finally { setCheckNowBusy(false); }
  };

  const handleMatchReview = async (nextMatchStatus) => {
    setStateBusy(true); setCancelError(''); setNotice('');
    try {
      const res = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/match`, { matchStatus: nextMatchStatus });
      if (res.data?.monitor) setData((prev) => ({ ...prev, monitor: res.data.monitor }));
      setNotice(nextMatchStatus === 'different' ? 'Marked as a different product. It is no longer compared.' : 'Confirmed as the same product.');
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
      if (res.data?.monitor) setData((prev) => ({ ...prev, monitor: res.data.monitor }));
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

  const togglePause = async (action) => {
    setStateBusy(true); setCancelError('');
    try {
      const response = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/${action}`);
      if (response.data?.monitor) setData((prev) => ({ ...prev, monitor: response.data.monitor }));
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || `Could not ${action} monitor.`);
    } finally { setStateBusy(false); }
  };

  const cancel = async () => {
    setCancelling(true); setCancelError('');
    try {
      const response = await axiosInstance.delete(`/ecommerce-monitors/${encodeURIComponent(id)}`);
      if (!response.data?.monitor || actualRefundCredits(response.data) == null) {
        throw new Error('Cancellation response did not include the updated monitor refund summary.');
      }
      setData((prev) => ({ ...prev, monitor: response.data.monitor }));
      setShowConfirm(false);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Cancellation failed.');
    } finally { setCancelling(false); }
  };

  const exportObservationsCsv = () => {
    if (!monitor) return;
    downloadCsv(
      `ecommerce-monitor-${monitor._id}.csv`,
      ['Sequence', 'Status', 'Observed Price', 'Currency', 'Direction', 'Change %', 'Availability', 'Region', 'HTTP Status', 'Latency (ms)', 'Timestamp', 'Error'],
      observations.map((o) => [
        o.sequence, o.status, observedPrice(o, monitor.currency, monitor.currencyFractionDigits),
        monitor.currency, o.direction || '', o.priceChangePercent ?? '', observedStock(o),
        o.nodeRegion || monitor.targetRegion || '', o.httpStatus ?? '', o.responseLatencyMs ?? '',
        o.completedAt || o.scheduledAt || '', o.errorReason || '',
      ])
    );
  };

  const comparisonGroups = useMemo(() => {
    if (!monitor) return [];
    if (Array.isArray(data?.comparisons) && data.comparisons.length > 0) return data.comparisons;
    return [{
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
        seller: monitor.seller || monitor.websiteDomain || 'Tracked seller',
        websiteDomain: monitor.websiteDomain || '',
        listedPriceMinorUnits: monitor.currentPriceMinorUnits ?? null,
        deliveredPriceMinorUnits: monitor.totalDeliveredMinorUnits ?? null,
        currency: monitor.currency,
        currencyFractionDigits: monitor.currencyFractionDigits,
        stockAvailable: typeof monitor.stockAvailable === 'boolean' ? monitor.stockAvailable : null,
        matchStatus: monitor.matchStatus || 'verified',
        matchConfidence: monitor.matchConfidence ?? 100,
        lastObservedAt: monitor.lastObservedAt || null,
        isStale: Boolean(monitor.isStale),
      }],
    }];
  }, [data, monitor, id]);

  const primaryGroup = comparisonGroups[0] || null;
  const biz = useMemo(() => (primaryGroup ? buildEcommerceBusinessInsights(primaryGroup, comparisonGroups) : null), [primaryGroup, comparisonGroups]);
  const sellerHistory = useMemo(() => {
    if (data?.sellerHistory?.length) return data.sellerHistory;
    return monitor ? [{ monitorId: id, seller: monitor.seller || monitor.websiteDomain, observations }] : [];
  }, [data, monitor, observations, id]);
  const changeTimeline = useMemo(
    () => (monitor ? buildSellerTimeline(sellerHistory, monitor.currency, monitor.currencyFractionDigits) : []),
    [sellerHistory, monitor]
  );
  const low30d = useMemo(() => compute30DayLow(observations), [observations]);
  const failedObservations = useMemo(() => observations.filter((o) => o.status === 'failed'), [observations]);
  const history = useMemo(() => buildSellerSeries(sellerHistory, id), [sellerHistory, id]);
  const [mountNow] = useState(() => Date.now());

  const ladder = useMemo(
    () => (primaryGroup ? buildEcommerceLadderData({ group: primaryGroup, currentMonitorId: id }) : null),
    [primaryGroup, id]
  );
  const productImage = useMemo(() => extractRealProductImage(monitor, observations), [monitor, observations]);
  const unchangedDays = useMemo(() => computeUnchangedDays(observations, mountNow), [observations, mountNow]);
  const todayMovePill = useMemo(
    () => (monitor ? buildEcommerceTodayMovePill(sellerHistory, monitor.currency, monitor.currencyFractionDigits, mountNow) : null),
    [sellerHistory, monitor, mountNow]
  );

  const stockChanged = useMemo(
    () => observations.some((o) => o.status === 'observed' && typeof o.stockAvailable === 'boolean' && o.previousStockAvailable !== undefined && o.stockAvailable !== o.previousStockAvailable),
    [observations]
  );

  const pills = useMemo(() => {
    const list = [];
    if (todayMovePill) list.push(todayMovePill);
    if (stockChanged) {
      list.push({ id: 'stock-change', tone: 'warn', label: 'Stock status changed recently', drawerSection: 'history' });
    }
    list.push({
      id: 'price-chart',
      tone: 'neutral',
      label: low30d && monitor
        ? `30-day price chart · low ${formatMinorUnits(low30d.priceMinorUnits, monitor.currency, monitor.currencyFractionDigits)}`
        : '30-day price chart',
      drawerSection: 'history',
    });
    return list;
  }, [todayMovePill, stockChanged, low30d, monitor]);

  const ownPriceMinor = monitor?.totalDeliveredMinorUnits ?? monitor?.currentPriceMinorUnits ?? null;
  const ownPriceFormatted = monitor && ownPriceMinor != null
    ? formatMinorUnits(ownPriceMinor, monitor.currency, monitor.currencyFractionDigits)
    : 'Not measured';
  const ownStockLabel = monitor?.lastObservedAt
    ? (monitor.stockAvailable == null ? 'Stock not stated' : formatStock(monitor))
    : 'Pending first check';

  const drawerSections = monitor && ladder ? [
    {
      id: 'history',
      title: 'Price history & changes',
      content: (
        <div className="r3-ec-drawer-stack">
          <LineChart
            title="Price history"
            series={history.series}
            labels={buildAxisLabels(history.times)}
            formatValue={(v) => formatMinorUnits(Math.round(v), monitor.currency, monitor.currencyFractionDigits)}
            height={190}
          />
          <Timeline
            title="Change log"
            items={changeTimeline}
            emptyText="No price, stock, or description changes recorded yet."
          />
        </div>
      ),
    },
    {
      id: 'sellers',
      title: 'Sellers & match confidence',
      content: biz && biz.rows.length > 0 ? (
        <div>
          <div className="ec-table-wrap">
            <table className="ec-table">
              <thead>
                <tr><th>Seller</th><th>Price</th><th>Stock</th><th>Same product?</th></tr>
              </thead>
              <tbody>
                {biz.rows.map((row) => (
                  <tr key={row.monitorId} style={row.monitorId === id ? { background: 'color-mix(in srgb, var(--ps-emerald) 8%, transparent)' } : undefined}>
                    <td><strong>{row.store}</strong></td>
                    <td><strong>{row.priceFormatted}</strong></td>
                    <td>{row.availability.label === 'Unverified' ? 'Not stated' : row.stockText}</td>
                    <td><span className={`ps-badge ${row.matchTone === 'good' ? 'completed' : row.matchTone === 'bad' ? 'failed' : 'pending'}`}>{row.matchLabel}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {biz.recommendedAction && <p className="rp-ecom-formula"><strong>Recommended next action:</strong> {biz.recommendedAction}</p>}
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <button type="button" className="ps-btn-dark" style={{ height: 30, fontSize: 12 }} disabled={stateBusy} onClick={() => handleMatchReview('verified')}>Same product</button>
            <button type="button" className="ps-btn-dark" style={{ height: 30, fontSize: 12 }} disabled={stateBusy} onClick={() => handleMatchReview('different')}>Different product</button>
          </div>
        </div>
      ) : (
        <p className="ns-res-empty">No seller comparison rows available.</p>
      ),
    },
    {
      id: 'observations',
      title: `Observations (${observations.length})`,
      content: (
        <div className="r3-ec-drawer-stack">
          {failedObservations.length > 0 && (
            <div className="ec-table-wrap">
              <table className="ec-table">
                <thead><tr><th>#</th><th>Time</th><th>Reason</th></tr></thead>
                <tbody>
                  {failedObservations.slice(0, 10).map((row) => (
                    <tr key={`f-${row.sequence}`} className="rp-ecom-fail-row">
                      <td>#{row.sequence}</td>
                      <td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td>
                      <td>{buildFailureExplanation(row.failureCategory, row.errorReason, row.failure)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="ec-table-wrap">
            <table className="ec-table">
              <thead><tr><th>#</th><th>Price</th><th>Stock</th><th>State</th></tr></thead>
              <tbody>
                {observations.slice((obsPage - 1) * 15, obsPage * 15).map((row) => (
                  <tr key={`${row.sequence}-${row.status}`} className={row.status === 'failed' ? 'rp-ecom-fail-row' : undefined}>
                    <td>#{row.sequence}</td>
                    <td>{observedPrice(row, monitor.currency, monitor.currencyFractionDigits)}</td>
                    <td>{row.status === 'observed' ? formatStock(row) : '—'}</td>
                    <td>{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {observations.length > 15 && (
            <div className="ev-pagination">
              <button type="button" className="ps-btn-dark" disabled={obsPage <= 1} onClick={() => setObsPage((p) => p - 1)}>Previous</button>
              <span>Page {obsPage} of {Math.ceil(observations.length / 15)}</span>
              <button type="button" className="ps-btn-dark" disabled={obsPage >= Math.ceil(observations.length / 15)} onClick={() => setObsPage((p) => p + 1)}>Next</button>
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'evidence',
      title: 'Raw evidence',
      evidence: {
        data,
        title: 'Raw e-commerce monitor JSON',
        limitations: [
          `Only prices in ${monitor.currency} are compared.`,
          'Missing stock data is shown as "Not stated" and never assumed out of stock.',
        ],
      },
    },
    ...(alertsForm ? [{
      id: 'settings',
      title: 'Alert rules & settings',
      content: (
        <form onSubmit={handleSaveAlerts} className="r3-ec-drawer-stack">
          <label className="ec-field">
            <span>Alert at or below ({monitor.currency})</span>
            <input type="text" value={alertsForm.priceBelow} placeholder="e.g. 40.00" onChange={(e) => setAlertsForm((p) => ({ ...p, priceBelow: e.target.value }))} />
          </label>
          <label className="ec-field">
            <span>Minimum drop %</span>
            <input type="number" min="0.1" max="99" step="0.5" value={alertsForm.priceDropPercent} onChange={(e) => setAlertsForm((p) => ({ ...p, priceDropPercent: e.target.value }))} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={alertsForm.restockAlert} onChange={(e) => setAlertsForm((p) => ({ ...p, restockAlert: e.target.checked }))} /> Restock alerts
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={alertsForm.outOfStockAlert} onChange={(e) => setAlertsForm((p) => ({ ...p, outOfStockAlert: e.target.checked }))} /> Out-of-stock alerts
          </label>
          <button type="submit" className="ps-btn-white" disabled={alertsBusy}>{alertsBusy ? 'Saving…' : 'Save Alert Rules'}</button>
          <dl className="r3-ec-dl">
            <dt>Currency</dt><dd>{monitor.currency}</dd>
            <dt>Region</dt><dd>{monitor.targetRegion}</dd>
            <dt>Interval</dt><dd>Every {monitor.intervalMinutes} min</dd>
            <dt>Credits spent</dt><dd>{monitor.spentCredits ?? 0} / {monitor.creditBudget ?? 0}</dd>
          </dl>
        </form>
      ),
    }] : []),
  ] : [];

  return (
    <ClientLayout pageTitle="E-commerce Intelligence" pageSubtitle="Product pricing, stock & comparison">
      <main className="ec-page r3-ec-wrap">
        <div className="r3-back-row">
          <Link to="/client/ecommerce-monitors" className="r3-back-link">
            <ArrowLeft size={14} aria-hidden="true" /> E-commerce Monitors
          </Link>
        </div>

        {error && (
          <div className="ps-alert error" role="alert">
            {error}
            {!monitor && <button className="ps-btn-dark" onClick={() => setRevision((v) => v + 1)}>Retry</button>}
          </div>
        )}
        {cancelError && <div className="ps-alert error" role="alert">{cancelError}</div>}
        {notice && <div className="ec-health-banner is-healthy" role="status" style={{ padding: '10px 14px' }}><span>{notice}</span></div>}
        {loading && !monitor && <div className="ec-empty">Loading persisted product observations…</div>}

        {monitor && ladder && (
          <>
            <SignatureStage
              eyebrow={[
                'E-commerce',
                `${ladder.items.length} seller${ladder.items.length === 1 ? '' : 's'} in ${monitor.targetRegion}`,
                `every ${monitor.intervalMinutes} min`,
              ]}
              title={monitor.extractedTitle || monitor.productName}
              actions={
                <>
                  <ServiceResultActionsBar
                    compact
                    serviceType="ECOMMERCE_MONITOR"
                    targetId={id}
                    title={`Product Intelligence: ${monitor.productName}`}
                    objective={`Analyze price history, stock availability, and competitor pricing for ${monitor.productName}.`}
                    askAiPrompt={`Which seller has better pricing for ${monitor.productName}, and what do the stored price trends show?`}
                    onExport={() => downloadJson(`ecommerce-monitor-${monitor._id}.json`, data)}
                    exportLabel="JSON"
                    leadingActions={
                      <>
                        <button type="button" className="ps-btn-white" style={{ height: 34, fontSize: 12.5 }} onClick={exportObservationsCsv}>
                          <Download size={13} /> CSV
                        </button>
                        {monitor.status === 'active' && enabled && (
                          <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} disabled={checkNowBusy || monitor.inFlightRuns > 0} onClick={handleCheckNow}>
                            {checkNowBusy ? 'Queuing…' : monitor.inFlightRuns > 0 ? 'Running' : 'Check now'}
                          </button>
                        )}
                        {canPause && <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}
                        {canResume && <button type="button" className="ps-btn-dark" style={{ height: 34, fontSize: 12.5 }} disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}
                        {canCancel && <button type="button" className="ps-btn-danger" style={{ height: 34, fontSize: 12.5 }} onClick={() => setShowConfirm(true)}>Cancel</button>}
                      </>
                    }
                    moreExports={[
                      { id: 'pdf', label: 'Export PDF', onClick: () => handleExportReport('pdf') },
                      { id: 'html', label: 'Export HTML', onClick: () => handleExportReport('html') },
                    ]}
                  />
                  <DetailsButton className="ps-btn-dark" />
                </>
              }
              visual={
                <div className="ps-card r3-ec-product-card">
                  <div className="r3-ec-img-box">
                    {productImage ? (
                      <img src={productImage} alt={monitor.productName} />
                    ) : (
                      <Package size={44} aria-hidden="true" />
                    )}
                  </div>
                  <div className="r3-ec-prod-info">
                    <span className="r3-ec-price-tag">{ownPriceFormatted}</span>
                    <p className="r3-ec-prod-meta">
                      Your price · {ownStockLabel}
                      {unchangedDays != null ? ` · unchanged ${unchangedDays} day${unchangedDays === 1 ? '' : 's'}` : ''}
                    </p>
                    <p className="r3-ec-prod-url">{monitor.websiteDomain || monitor.productUrl}</p>
                    {summary?.completedObservations === 0 && (
                      <p className="r3-ec-prod-note">First price observation pending.</p>
                    )}
                  </div>
                </div>
              }
              verdict={{
                lead: diagnostic?.headline || ladder.verdictLead,
                sub: diagnostic?.detail || ladder.verdictSub,
              }}
              side={
                <PriceLadder
                  title={`Price ladder (${ladder.currency})`}
                  items={ladder.items}
                  formatValue={(v) => formatMinorUnits(v, ladder.currency, ladder.digits)}
                  height={190}
                />
              }
              pills={pills}
              footnote={monitor.currencyPending ? 'Currency will be confirmed by the first successful check.' : `All prices compared in ${monitor.currency}. Missing stock is shown as "Not stated".`}
            />

            <DetailsDrawer title="Price details" sections={drawerSections} />

            {showConfirm && (
              <div className="ec-modal-backdrop" role="presentation">
                <section className="ec-confirm" role="dialog" aria-modal="true" aria-labelledby="ec-cancel-title">
                  <h2 id="ec-cancel-title">Stop future product checks?</h2>
                  <p>Queued checks will be cancelled and unspent reserved budget will be refunded.</p>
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
