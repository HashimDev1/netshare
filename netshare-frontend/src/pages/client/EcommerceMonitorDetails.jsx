import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Download } from 'lucide-react';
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
  computePricePosition,
  displayTimestamp,
  formatMinorUnits,
  formatStock,
  observedPrice,
  observedStock,
} from './ecommerceMonitorView';
import { downloadCsv, downloadJson } from './monitorExport';
import ServiceResultActionsBar from '../../components/client/ServiceResultActionsBar';
import ServiceResultShell from '../../components/client/ServiceResultShell';
import ResultVerdict from '../../components/client/results/ResultVerdict';
import KpiRow from '../../components/client/results/KpiRow';
import HBarList from '../../components/client/results/HBarList';
import Timeline from '../../components/client/results/Timeline';
import LineChart from '../../components/client/results/LineChart';
import '../../styles/clientShared.css';
import './EcommerceMonitorDetails.css';

const formatInterval = (minutes) => (minutes % 1440 === 0 ? (minutes === 1440 ? 'day' : `${minutes / 1440} days`)
  : minutes % 60 === 0 ? (minutes === 60 ? 'hour' : `${minutes / 60} hours`) : `${minutes} minutes`);

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'sellers', label: 'Sellers' },
  { id: 'history', label: 'History' },
  { id: 'evidence', label: 'Evidence' },
];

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
  const [activeTab, setActiveTab] = useState('overview');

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
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return load(controller.signal);
    });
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

  useEffect(() => {
    void Promise.resolve().then(() => setObsPage(1));
  }, [id]);

  const monitor = data?.monitor;
  const summary = data?.summary;
  const observations = useMemo(() => (Array.isArray(data?.observations) ? data.observations : []), [data]);
  const enabled = capabilities?.ecommerceMonitorEnabled === true && capabilities?.publicDataFetchEnabled === true;
  const canPause = monitor?.status === 'active' && enabled;
  const canResume = monitor?.status === 'paused' && enabled;
  const canCancel = ['active', 'paused'].includes(monitor?.status) && enabled;
  const diagnostic = useMemo(() => classifyEcommerceHealth(monitor), [monitor]);

  const handleCheckNow = async () => {
    setCheckNowBusy(true);
    setCancelError('');
    setNotice('');
    try {
      const res = await axiosInstance.post(`/ecommerce-monitors/${encodeURIComponent(id)}/check-now`);
      setNotice(res.data?.queued ? 'Check started. The page updates when it is done.' : 'A check is already running for this listing.');
      setRevision((v) => v + 1);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Check-now failed.');
    } finally {
      setCheckNowBusy(false);
    }
  };

  const handleMatchReview = async (nextMatchStatus) => {
    setStateBusy(true);
    setCancelError('');
    setNotice('');
    try {
      const res = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/match`, { matchStatus: nextMatchStatus });
      if (res.data?.monitor) setData((prev) => ({ ...prev, monitor: res.data.monitor }));
      setNotice(nextMatchStatus === 'different' ? 'Marked as a different product. It is no longer compared.' : 'Confirmed as the same product.');
    } catch (err) {
      setCancelError(err.response?.data?.message || 'Could not update product match status.');
    } finally {
      setStateBusy(false);
    }
  };

  const handleSaveAlerts = async (e) => {
    e.preventDefault();
    if (!alertsForm) return;
    setAlertsBusy(true);
    setCancelError('');
    setNotice('');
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
    } finally {
      setAlertsBusy(false);
    }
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
    setStateBusy(true);
    setCancelError('');
    try {
      const response = await axiosInstance.put(`/ecommerce-monitors/${encodeURIComponent(id)}/${action}`);
      if (response.data?.monitor) setData((previous) => ({ ...previous, monitor: response.data.monitor }));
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
      const response = await axiosInstance.delete(`/ecommerce-monitors/${encodeURIComponent(id)}`);
      if (!response.data?.monitor || actualRefundCredits(response.data) == null) {
        throw new Error('Cancellation response did not include the updated monitor refund summary.');
      }
      setData((previous) => ({ ...previous, monitor: response.data.monitor }));
      setShowConfirm(false);
    } catch (err) {
      setCancelError(err.response?.data?.message || err.message || 'Cancellation failed.');
    } finally {
      setCancelling(false);
    }
  };

  const exportObservationsCsv = () => {
    if (!monitor) return;
    downloadCsv(
      `ecommerce-monitor-${monitor._id}.csv`,
      ['Sequence', 'Status', 'Observed Price', 'Currency', 'Direction', 'Change %', 'Availability', 'Region', 'HTTP Status', 'Latency (ms)', 'Timestamp', 'Error'],
      observations.map((o) => [
        o.sequence,
        o.status,
        observedPrice(o, monitor.currency, monitor.currencyFractionDigits),
        monitor.currency,
        o.direction || '',
        o.priceChangePercent ?? '',
        observedStock(o),
        o.nodeRegion || monitor.targetRegion || '',
        o.httpStatus ?? '',
        o.responseLatencyMs ?? '',
        o.completedAt || o.scheduledAt || '',
        o.errorReason || '',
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
  const biz = useMemo(
    () => (primaryGroup ? buildEcommerceBusinessInsights(primaryGroup, comparisonGroups) : null),
    [primaryGroup, comparisonGroups]
  );
  const pricePos = useMemo(
    () => (primaryGroup ? computePricePosition({
      group: primaryGroup,
      currentMonitorId: id,
      trackedName: primaryGroup.listings.find((l) => l.monitorId === id)?.seller || null,
    }) : null),
    [primaryGroup, id]
  );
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
  const priceChart = (height) => (
    <>
      <LineChart
        title="Price history"
        series={history.series}
        labels={buildAxisLabels(history.times)}
        formatValue={(v) => formatMinorUnits(Math.round(v), monitor.currency, monitor.currencyFractionDigits)}
        height={height}
      />
      <p className="rp-ecom-formula">
        {history.series.length > 1 ? 'One line per seller. ' : ''}A gap means that the product was out of stock or the check failed.
      </p>
    </>
  );

  return (
    <ClientLayout pageTitle="E-commerce Intelligence" pageSubtitle="Product pricing, stock & comparison">
      <main className="ec-page">
        {error && (
          <div className="ps-alert error" role="alert">
            {error}
            {!monitor && <button className="ps-btn-dark" onClick={() => setRevision((v) => v + 1)}>Retry</button>}
          </div>
        )}
        {cancelError && <div className="ps-alert error" role="alert">{cancelError}</div>}
        {notice && <div className="ec-health-banner is-healthy" role="status" style={{ padding: '10px 14px' }}><span>{notice}</span></div>}
        {loading && !monitor && <div className="ec-empty">Loading persisted product observations…</div>}

        {monitor && pricePos && (
          <ServiceResultShell
            backTo="/client/ecommerce-monitors"
            backLabel="E-commerce Monitors"
            serviceTitle="E-commerce Product Intelligence"
            reportTitle={monitor.extractedTitle || monitor.productName}
            targetTitle={`Tracking ${pricePos.total || 1} seller${(pricePos.total || 1) === 1 ? '' : 's'} in ${monitor.targetRegion} · checked every ${monitor.intervalMinutes} min`}
            targetUrl={monitor.productUrl}
            statusLabel={monitor.status ? monitor.status.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Active'}
            statusTone={monitor.status === 'active' ? 'good' : monitor.status === 'budget_exhausted' ? 'warn' : 'neutral'}
            sourceSummary={`Tracking ${pricePos.total || 1} seller${(pricePos.total || 1) === 1 ? '' : 's'}, checked every ${formatInterval(monitor.intervalMinutes)}`}
            costSummary={`${summary?.completedObservations || 0} successful checks, ${monitor.spentCredits ?? 0} credits spent`}
            scheduleNotice={monitor.status === 'budget_exhausted' ? 'New checks are paused because the monitor credit budget has been exhausted.' : null}
            lastExecutedAt={monitor.lastObservedAt ? displayTimestamp(monitor.lastObservedAt) : 'Pending'}
            lastExecutedLabel="Last price"
            region={monitor.targetRegion}
            regionLabel="Checked from"
            tabs={TABS}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            footnote={[
              monitor.currencyPending ? 'The currency is set by the first successful check.' : `Only prices in ${monitor.currency} are compared.`,
              'If a page does not state its stock, NetShare shows "Not stated" and never assumes that it is out of stock.',
            ]}
            headerActions={
              <ServiceResultActionsBar
                compact
                serviceType="ECOMMERCE_MONITOR"
                targetId={id}
                title={`Product Intelligence: ${monitor.productName}`}
                objective={`Analyze price history, stock availability, discounts, and competitor pricing for ${monitor.productName} (${monitor.productUrl}).`}
                askAiPrompt={`Which competitor has better pricing for ${monitor.productName}, and what do the stored price trends show?`}
                onExport={() => downloadJson(`ecommerce-monitor-${monitor._id}.json`, data)}
                exportLabel="Export JSON"
                leadingActions={
                  <>
                    <button type="button" className="ps-btn-white" style={{ height: 32, fontSize: 12 }} onClick={exportObservationsCsv}>
                      <Download size={13} /> Observations CSV
                    </button>
                    {monitor.status === 'active' && enabled && (
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={checkNowBusy || monitor.inFlightRuns > 0} onClick={handleCheckNow}>
                        {checkNowBusy ? 'Queuing…' : monitor.inFlightRuns > 0 ? 'Running' : 'Check now'}
                      </button>
                    )}
                    {canPause && <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={stateBusy} onClick={() => togglePause('pause')}>{stateBusy ? 'Pausing…' : 'Pause'}</button>}
                    {canResume && <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} disabled={stateBusy} onClick={() => togglePause('resume')}>{stateBusy ? 'Resuming…' : 'Resume'}</button>}
                    {canCancel && <button type="button" className="ps-btn-danger" style={{ height: 32, fontSize: 12 }} onClick={() => setShowConfirm(true)}>Cancel</button>}
                  </>
                }
                moreExports={[
                  { id: 'pdf', label: 'Export PDF', onClick: () => handleExportReport('pdf') },
                  { id: 'html', label: 'Export HTML', onClick: () => handleExportReport('html') },
                ]}
              />
            }
          >
            {activeTab === 'overview' && (
              <div className="rp-ecom-stack">
                <ResultVerdict
                  tone={diagnostic ? 'bad' : pricePos.rank === 1 && pricePos.total > 1 ? 'good' : pricePos.total > 1 ? 'warn' : 'neutral'}
                  grade={pricePos.total > 1 ? `#${pricePos.rank}` : null}
                  headline={diagnostic?.headline || pricePos.headline}
                  explanation={diagnostic?.detail || pricePos.explanation}
                  chips={[
                    pricePos.total > 1 ? `Rank #${pricePos.rank} of ${pricePos.total}` : null,
                    monitor.lastObservedAt ? `Last checked ${displayTimestamp(monitor.lastObservedAt)}` : null,
                    `All prices in ${monitor.currency}`,
                    monitor.lastObservedAt ? (monitor.stockAvailable == null ? 'Stock not stated' : formatStock(monitor)) : null,
                  ]}
                />

                <KpiRow
                  label="Price summary"
                  items={[
                    {
                      label: 'Tracked price',
                      value: pricePos.trackedPriceMinor != null ? formatMinorUnits(pricePos.trackedPriceMinor, monitor.currency, monitor.currencyFractionDigits) : null,
                      hint: monitor.lastObservedAt ? (monitor.stockAvailable == null ? 'Stock not stated' : formatStock(monitor)) : undefined,
                    },
                    {
                      label: 'Cheapest',
                      value: pricePos.cheapestPriceMinor != null ? formatMinorUnits(pricePos.cheapestPriceMinor, monitor.currency, monitor.currencyFractionDigits) : null,
                      hint: pricePos.cheapest ? (pricePos.cheapest.seller || pricePos.cheapest.websiteDomain || 'Comparable seller') : undefined,
                      tone: 'good',
                    },
                    {
                      label: 'Competitor average',
                      value: pricePos.competitorAvgMinor != null ? formatMinorUnits(pricePos.competitorAvgMinor, monitor.currency, monitor.currencyFractionDigits) : null,
                      hint: pricePos.competitorCount > 0 ? `${pricePos.competitorCount} comparable competitor${pricePos.competitorCount === 1 ? '' : 's'}` : 'Needs 2+ sellers',
                    },
                    {
                      label: '30-day low',
                      value: low30d ? formatMinorUnits(low30d.priceMinorUnits, monitor.currency, monitor.currencyFractionDigits) : null,
                      hint: low30d?.at ? new Date(low30d.at).toLocaleDateString([], { month: 'short', day: 'numeric' }) : undefined,
                    },
                  ]}
                />

                <div className="rp-ecom-two">
                  <section className="ps-card rp-ecom-card">
                    <HBarList
                      title="Price position"
                      rows={pricePos.hbars}
                      formatValue={(v) => formatMinorUnits(v, monitor.currency, monitor.currencyFractionDigits)}
                    />
                    <p className="rp-ecom-formula">{pricePos.basisLabel}</p>
                    {pricePos.priceIndex != null && (
                      <p className="rp-ecom-formula">
                        Price index = average competitor price ÷ tracked price × 100 = <strong>{pricePos.priceIndex}</strong>.
                      </p>
                    )}
                  </section>

                  <section className="ps-card rp-ecom-card">
                    <Timeline
                      title="What changed"
                      items={changeTimeline.slice(0, 8)}
                      emptyText="No price, stock, promotion, or description changes recorded yet."
                    />
                  </section>
                </div>

                <section className="ps-card rp-ecom-card">{priceChart(180)}</section>
              </div>
            )}

            {activeTab === 'sellers' && (
              <div className="rp-ecom-stack">
                {biz && biz.rows.length > 0 && (
                  <section className="ps-card rp-ecom-card">
                    <div className="ec-panel-heading">
                      <div>
                        <h2>Sellers of {primaryGroup.productGroupName || monitor.productName}</h2>
                        <span style={{ fontSize: 12, color: 'var(--ps-text-muted)' }}>
                          {[primaryGroup.currency, primaryGroup.condition !== 'unknown' && `condition: ${primaryGroup.condition}`, primaryGroup.variant && primaryGroup.variant !== 'default' && `variant: ${primaryGroup.variant}`].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                    </div>
                    <div className="ec-table-wrap">
                      <table className="ec-table">
                        <thead>
                          <tr>
                            <th>Seller</th>
                            <th>Product title on the page</th>
                            <th>Price</th>
                            <th>Stock</th>
                            <th>Same product?</th>
                            <th>Last price</th>
                          </tr>
                        </thead>
                        <tbody>
                          {biz.rows.map((row) => (
                            <tr key={row.monitorId} style={row.monitorId === id ? { background: 'color-mix(in srgb, var(--ps-emerald) 8%, transparent)' } : undefined}>
                              <td><strong>{row.store}</strong>{row.domain && row.domain !== row.store ? <small>{row.domain}</small> : null}</td>
                              <td style={{ maxWidth: 260 }}>{row.productTitle}</td>
                              <td><strong>{row.priceFormatted}</strong></td>
                              <td>{row.availability.label === 'Unverified' ? 'Not stated' : <span className={`ps-badge ${row.availability.tone}`}>{row.stockText}</span>}</td>
                              <td>
                                <span title={row.matchReason || undefined} className={`ps-badge ${row.matchTone === 'good' ? 'completed' : row.matchTone === 'bad' ? 'failed' : 'pending'}`}>
                                  {row.matchLabel}
                                </span>
                                {row.excludedFromComparison && <small style={{ color: 'var(--ps-amber)' }}>Excluded</small>}
                              </td>
                              <td>{row.lastChecked}{row.isStale && <small style={{ color: 'var(--ps-accent-rose)' }}>Stale</small>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {biz.recommendedAction && (
                      <p className="rp-ecom-formula"><strong>Recommended next action:</strong> {biz.recommendedAction}</p>
                    )}
                    <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                      <button type="button" className="ps-btn-dark" style={{ height: 30, fontSize: 12 }} disabled={stateBusy} onClick={() => handleMatchReview('verified')}>This is the same product</button>
                      <button type="button" className="ps-btn-dark" style={{ height: 30, fontSize: 12 }} disabled={stateBusy} onClick={() => handleMatchReview('different')}>This is a different product</button>
                    </div>
                  </section>
                )}

                {comparisonGroups.length > 1 && (
                  <p className="rp-ecom-formula">
                    {comparisonGroups.length - 1} additional bucket(s) are kept separate by currency, variant, or condition and are not compared together.
                  </p>
                )}
              </div>
            )}

            {activeTab === 'history' && (
              <div className="rp-ecom-stack">
                <section className="ps-card rp-ecom-card">{priceChart(220)}</section>

                <section className="ps-card rp-ecom-card">
                  <Timeline
                    title="Full change log"
                    items={changeTimeline}
                    emptyText="No changes recorded yet."
                  />
                </section>

                {alertsForm && (
                  <section className="ps-card rp-ecom-card">
                    <div className="ec-panel-heading">
                      <div><h2>Alert rules</h2></div>
                      <span>Notifications without duplicate alerts</span>
                    </div>
                    <form onSubmit={handleSaveAlerts} className="ec-form-grid">
                      <label className="ec-field">
                        <span>Alert when price at or below ({monitor.currency})</span>
                        <input type="text" value={alertsForm.priceBelow} placeholder="e.g. 250.00" onChange={(e) => setAlertsForm((p) => ({ ...p, priceBelow: e.target.value }))} />
                      </label>
                      <label className="ec-field">
                        <span>Minimum drop % to trigger alert</span>
                        <input type="number" min="0.1" max="99" step="0.5" value={alertsForm.priceDropPercent} placeholder="Any drop" onChange={(e) => setAlertsForm((p) => ({ ...p, priceDropPercent: e.target.value }))} />
                      </label>
                      <label className="ec-field">
                        <span>Alert cooldown (minutes)</span>
                        <input type="number" min="0" max="10080" value={alertsForm.cooldownMinutes} onChange={(e) => setAlertsForm((p) => ({ ...p, cooldownMinutes: e.target.value }))} />
                      </label>
                      <div className="ec-field" style={{ justifyContent: 'center', gap: 6 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <input type="checkbox" checked={alertsForm.restockAlert} onChange={(e) => setAlertsForm((p) => ({ ...p, restockAlert: e.target.checked }))} /> Restock alerts
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <input type="checkbox" checked={alertsForm.outOfStockAlert} onChange={(e) => setAlertsForm((p) => ({ ...p, outOfStockAlert: e.target.checked }))} /> Out-of-stock alerts
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <input type="checkbox" checked={alertsForm.priceIncreaseEnabled} onChange={(e) => setAlertsForm((p) => ({ ...p, priceIncreaseEnabled: e.target.checked }))} /> Price increase alerts
                        </label>
                      </div>
                      <div style={{ gridColumn: '1 / -1' }}>
                        <button type="submit" className="ps-btn-white" disabled={alertsBusy}>{alertsBusy ? 'Saving…' : 'Save Alert Rules'}</button>
                      </div>
                    </form>
                  </section>
                )}
              </div>
            )}

            {activeTab === 'evidence' && (
              <div className="rp-ecom-stack">
                {failedObservations.length > 0 && (
                  <section className="ps-card rp-ecom-card">
                    <div className="ec-panel-heading">
                      <div><h2>Failed checks ({failedObservations.length})</h2></div>
                    </div>
                    <div className="ec-table-wrap">
                      <table className="ec-table">
                        <thead><tr><th>Check</th><th>Observed at</th><th>HTTP</th><th>Reason</th></tr></thead>
                        <tbody>
                          {failedObservations.map((row) => (
                            <tr key={`fail-${row.sequence}`} className="rp-ecom-fail-row">
                              <td>#{row.sequence}</td>
                              <td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td>
                              <td>{row.httpStatus ?? 'Not measured'}</td>
                              <td>{buildFailureExplanation(row.failureCategory, row.errorReason, row.failure)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                <section className="ps-card rp-ecom-card">
                  <div className="ec-panel-heading">
                    <div><h2>All checks ({observations.length})</h2></div>
                    <button type="button" className="ps-btn-dark" onClick={exportObservationsCsv}>Export CSV</button>
                  </div>
                  {observations.length ? (
                    <>
                      <div className="ec-table-wrap">
                        <table className="ec-table ec-observations">
                          <thead><tr><th>Check</th><th>Observed at</th><th>Checked from</th><th>Price</th><th>Change</th><th>Availability</th><th>HTTP</th><th>Latency</th><th>State</th></tr></thead>
                          <tbody>
                            {observations.slice((obsPage - 1) * 25, obsPage * 25).map((row) => (
                              <tr key={`${row.sequence}-${row.status}`} className={row.status === 'failed' ? 'rp-ecom-fail-row' : undefined}>
                                <td>#{row.sequence}</td>
                                <td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td>
                                <td>{row.sourceLabel || row.nodeRegion || monitor.targetRegion}</td>
                                <td>{observedPrice(row, monitor.currency, monitor.currencyFractionDigits)}</td>
                                <td>{row.status !== 'observed' ? '—' : row.direction === 'increase' ? `↑ ${row.priceChangePercent ?? '—'}%` : row.direction === 'decrease' ? `↓ ${String(row.priceChangePercent ?? '—').replace(/^-/, '')}%` : row.direction === 'initial' ? 'Initial' : row.direction === 'unchanged' ? 'Unchanged' : 'Unknown'}</td>
                                <td>{row.status === 'observed' ? formatStock(row) : '—'}</td>
                                <td>{row.httpStatus ?? 'Not measured'}</td>
                                <td>{Number.isFinite(row.responseLatencyMs) ? `${row.responseLatencyMs} ms` : 'Not measured'}</td>
                                <td><span className={`ec-status ${row.status}`}>{row.status}</span>{row.failure && <small className="ec-observation-error">{row.failure.message}</small>}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {observations.length > 25 && (
                        <div className="ev-pagination" style={{ marginTop: 12 }}>
                          <button type="button" className="ps-btn-dark" disabled={obsPage <= 1} onClick={() => setObsPage((p) => p - 1)}>Previous</button>
                          <span>Page {obsPage} of {Math.ceil(observations.length / 25)}</span>
                          <button type="button" className="ps-btn-dark" disabled={obsPage >= Math.ceil(observations.length / 25)} onClick={() => setObsPage((p) => p + 1)}>Next</button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="ec-empty">No observations recorded yet.</div>
                  )}
                </section>

                <details className="ps-card rp-ecom-card">
                  <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5 }}>Raw JSON response</summary>
                  <pre className="rp-ecom-raw-json">{JSON.stringify(data, null, 2)}</pre>
                </details>
              </div>
            )}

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
          </ServiceResultShell>
        )}
      </main>
    </ClientLayout>
  );
}
