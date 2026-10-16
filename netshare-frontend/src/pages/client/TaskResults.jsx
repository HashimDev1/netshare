import ReviewDataBanner from "./ReviewDataBanner";
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { Metric } from './ResultEvidence';
import { displayDate, displayMetric, serviceLabel, validateResultsPage } from './resultFormatting';

export function ResultsHistory({ data, demo = false, onSelect }) {
  return <section className="ev-panel"><div className="ev-panel-heading"><h2>Execution history</h2><span>{data.total} tasks{demo ? ' · sample fixtures' : ' · stored in your account'}</span></div>
    {!data.tasks?.length ? <div className="ev-empty">No tasks match these filters. No result measurements are available.</div> : <div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Target / task</th><th>Service</th><th>Region</th><th>Status</th><th>Latency</th><th>Timestamp</th><th>Evidence</th></tr></thead><tbody>{data.tasks.map(({ task, evidence }) => <tr key={task._id}>
      <td className="ev-target" title={task.targetUrl}>{demo ? <button className="ps-btn-dark" onClick={() => onSelect(task._id)}>{task.targetUrl}</button> : <Link to={`/client/tasks/${task._id}`}>{task.targetUrl}</Link>}<small style={{ display: 'block', color: '#737373', marginTop: 7 }}>{task._id}</small></td>
      <td>{serviceLabel(task.displayServiceType || task.serviceType)}</td><td>{task.targetRegion}</td><td><span className={`ps-badge ${task.status}`}>{task.status}</span></td><td>{displayMetric(evidence.metrics?.averageLatencyMs, 'ms')}</td><td>{displayDate(evidence.recordedAt || task.createdAt)}</td><td>{demo ? 'DEMO DATA' : evidence.hasResult ? evidence.origin?.kind === 'recorded_physical' ? 'Recorded physical' : 'Recorded result' : 'No result payload'}</td>
    </tr>)}</tbody></table></div>}
  </section>;
}

export default function TaskResults() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [capabilities, setCapabilities] = useState(null);
  const [capError, setCapError] = useState('');
  const [filters, setFilters] = useState({ service: 'all', region: 'all', status: 'all', page: 1, limit: 25 });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    axiosInstance.get('/tasks/capabilities', { signal: controller.signal }).then(response => setCapabilities(response.data)).catch(error => {
      if (error.code !== 'ERR_CANCELED') setCapError('Service availability could not be checked.');
    });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) setLoading(true); });
    axiosInstance.get('/tasks/results', { params: filters, signal: controller.signal }).then(response => {
      setData(validateResultsPage(response.data)); setError('');
    }).catch(error => {
      if (error.code !== 'ERR_CANCELED') setError(error.response?.data?.message || 'Could not load stored results.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, revision]);
  const change = (key, value) => setFilters(previous => ({ ...previous, [key]: value, page: 1 }));
  return <ClientLayout pageTitle="Task Results" pageSubtitle=""><div className="ev-page"><ReviewDataBanner />
    <div className="ps-page-header"><div><h1 className="ps-page-title">Results &amp; evidence</h1><p className="ps-page-subtitle">Stored measurements from your tasks. Historical records are separate from current execution status.</p></div><button className="ps-btn-dark" disabled={loading} onClick={() => setRevision(value => value + 1)}>{loading ? 'Loading...' : 'Refresh'}</button></div>
    {error && <div className="ps-alert error" role="alert">{error}{data && ' The last loaded records are shown; they may be out of date.'}</div>}
    {capError && <div className="ev-notice">{capError}</div>}
    {capabilities && <div className="ev-disabled-services">{[['publicDataFetchEnabled', 'Public data fetch'], ['regionalUptimeMonitorEnabled', 'Uptime monitoring'], ['contentChangeMonitorEnabled', 'Content monitoring'], ['browserPageInspectEnabled', 'Browser inspection']].filter(([key]) => capabilities[key] !== true).map(([key, label]) => <span key={key}>{label}: disabled for new execution</span>)}</div>}
    <section className="ev-metrics" aria-label="Task counts">{[['total', 'Total tasks'], ['completed', 'Completed / settled'], ['failed', 'Failed tasks'], ['pending', 'Pending / running']].map(([key, label]) => <Metric key={key} label={label} value={data ? displayMetric(data.summary[key]) : loading ? 'Loading...' : 'Unavailable'} note="Across your account" />)}</section>
    <div className="ev-panel"><div className="ev-toolbar">
      <label>Service<select value={filters.service} onChange={event => change('service', event.target.value)}><option value="all">All services</option>{data?.services.map(value => <option key={value} value={value}>{serviceLabel(value)}</option>)}</select></label>
      <label>Region<select value={filters.region} onChange={event => change('region', event.target.value)}><option value="all">All regions</option>{data?.regions.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Status<select value={filters.status} onChange={event => change('status', event.target.value)}><option value="all">All statuses</option>{['pending', 'assigned', 'running', 'completed', 'settled', 'failed', 'cancelled'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Rows<select value={filters.limit} onChange={event => change('limit', Number(event.target.value))}>{[20, 25, 50, 100].map(value => <option key={value}>{value}</option>)}</select></label>
      <div className="ev-pagination"><button className="ps-btn-dark" disabled={loading || filters.page === 1} onClick={() => setFilters(previous => ({ ...previous, page: previous.page - 1 }))}>Previous</button><span>Page {data?.page || 1} of {Math.max(data?.pages || 1, 1)}</span><button className="ps-btn-dark" disabled={loading || !data || filters.page >= data.pages} onClick={() => setFilters(previous => ({ ...previous, page: previous.page + 1 }))}>Next</button></div>
    </div><p style={{ fontSize: 12, color: '#777', margin: 0 }}>Newest tasks first. Counts reflect task states; measurements appear only when result evidence exists.</p></div>
    {loading && !data && <div className="ps-loading-state">Loading stored execution history...</div>}
    {data && <ResultsHistory data={data} />}
    <div className="ev-toolbar"><Link to="/client/uptime-monitors" className="ps-btn-dark">Uptime results</Link><Link to="/client/content-monitors" className="ps-btn-dark">Content change results</Link></div>
  </div></ClientLayout>;
}
