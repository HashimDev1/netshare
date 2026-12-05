import ReviewDataBanner from "./ReviewDataBanner";
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import { Metric } from './ResultEvidence';
import { displayDate, displayMetric, serviceLabel, validateResultsPage } from './resultFormatting';
import { getPublicFetchLibrary } from '../../api/intelligenceApi';

export function ResultsHistory({ data, demo = false, onSelect, onDownloadCsv }) {
  return <section className="ev-panel"><div className="ev-panel-heading"><h2>Execution history</h2><span>{data.total} tasks{demo ? ' · sample fixtures' : ' · stored in your account'}</span></div>
    {!data.tasks?.length ? <div className="ev-empty">No tasks match these filters. No result measurements are available.</div> : <div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Target / task</th><th>Service</th><th>Requested</th><th>Executed in</th><th>Status</th><th>Latency</th><th>Submitted</th><th>Completed</th><th>Evidence</th>{!demo && <th>Report</th>}</tr></thead><tbody>{data.tasks.map(({ task, evidence }) => {
      const actualRegion = evidence.observedExitCountry && evidence.observedExitCountry !== 'Unknown'
        ? `${evidence.observedExitCountry}${evidence.observedExitCountryCode && evidence.observedExitCountryCode !== 'UNKNOWN' ? ` (${evidence.observedExitCountryCode})` : ''}`
        : task.assignedNodeId?.egressCountryName && task.assignedNodeId.egressCountryName !== 'Unknown'
          ? task.assignedNodeId.egressCountryName
          : 'Not executed';
      return <tr key={task._id}>
      <td className="ev-target" title={task.targetUrl}>{demo ? <button className="ps-btn-dark" onClick={() => onSelect(task._id)}>{task.targetUrl}</button> : <Link to={`/client/tasks/${task._id}`}>{task.targetUrl}</Link>}<small style={{ display: 'block', color: '#737373', marginTop: 7 }}>{task._id}</small></td>
      <td>{serviceLabel(task.displayServiceType || task.serviceType)}</td><td>{task.targetRegion}</td><td>{actualRegion}</td><td><span className={`ps-badge ${task.status}`}>{task.status}</span></td><td>{displayMetric(evidence.metrics?.averageLatencyMs, 'ms')}</td><td>{displayDate(task.createdAt)}</td><td>{evidence.recordedAt ? displayDate(evidence.recordedAt) : 'Not recorded'}</td><td>{demo ? 'DEMO DATA' : evidence.hasResult ? evidence.origin?.kind === 'recorded_physical' ? 'Recorded physical' : 'Recorded result' : 'No result payload'}</td>
      {!demo && <td>{['completed', 'settled', 'failed'].includes(task.status) && onDownloadCsv ? <button type="button" className="ps-btn-dark" style={{ height: 28, padding: '0 10px', fontSize: 12 }} onClick={() => onDownloadCsv(task._id)}>CSV</button> : '—'}</td>}
    </tr>;
    })}</tbody></table></div>}
  </section>;
}

export default function TaskResults() {
  const { socket } = useSocket();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [capabilities, setCapabilities] = useState(null);
  const [capError, setCapError] = useState('');
  const [filters, setFilters] = useState({ service: 'all', region: 'all', status: 'all', q: '', from: '', to: '', page: 1, limit: 25 });
  const [revision, setRevision] = useState(0);
  const [library, setLibrary] = useState(null);
  const [libLoading, setLibLoading] = useState(true);
  const [libQuery, setLibQuery] = useState('');
  const [libDomain, setLibDomain] = useState('all');
  const [libPage, setLibPage] = useState(1);

  const [libError, setLibError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) setLibLoading(true); });
    getPublicFetchLibrary({ q: libQuery, domain: libDomain, limit: 100 }, { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) { setLibrary(res); setLibError(''); setLibPage(1); } })
      .catch(err => {
        if (!controller.signal.aborted && err?.code !== 'ERR_CANCELED') {
          setLibError(err?.response?.data?.message || 'Could not load Public Data Fetch library.');
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLibLoading(false); });
    return () => controller.abort();
  }, [libQuery, libDomain, revision]);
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
    const params = {
      service: filters.service,
      region: filters.region,
      status: filters.status,
      page: filters.page,
      limit: filters.limit,
    };
    if (filters.q.trim()) params.q = filters.q.trim();
    if (filters.from) params.from = filters.from;
    if (filters.to) params.to = filters.to;
    axiosInstance.get('/tasks/results', { params, signal: controller.signal }).then(response => {
      setData(validateResultsPage(response.data)); setError('');
    }).catch(error => {
      if (error.code !== 'ERR_CANCELED') setError(error.response?.data?.message || 'Could not load stored results.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, revision]);
  useEffect(() => {
    if (!socket) return undefined;
    const onTaskStatus = () => setRevision(value => value + 1);
    socket.on('task:status', onTaskStatus);
    return () => socket.off('task:status', onTaskStatus);
  }, [socket]);
  const change = (key, value) => setFilters(previous => ({ ...previous, [key]: value, page: 1 }));
  const downloadCsv = async (taskId) => {
    try {
      setDownloadError('');
      const res = await axiosInstance.get(`/tasks/${taskId}/report.csv`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `netshare-task-${taskId}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(err.response?.data?.message || 'Could not download CSV report.');
    }
  };
  return <ClientLayout pageTitle="Task Results" pageSubtitle=""><div className="ev-page"><ReviewDataBanner />
    <div className="ps-page-header"><div><h1 className="ps-page-title">Results &amp; evidence</h1><p className="ps-page-subtitle">Stored measurements from your tasks. Historical records are separate from current execution status.</p></div><button className="ps-btn-dark" disabled={loading} onClick={() => setRevision(value => value + 1)}>{loading ? 'Loading...' : 'Refresh'}</button></div>
    {error && <div className="ps-alert error" role="alert">{error}{data && ' The last loaded records are shown; they may be out of date.'}</div>}
    {downloadError && <div className="ps-alert error" role="alert">{downloadError}</div>}
    {capError && <div className="ps-alert error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>{capError}<button type="button" className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>Retry</button></div>}
    {libError && <div className="ps-alert error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>{libError}<button type="button" className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>Retry</button></div>}
    {capabilities && <div className="ev-disabled-services">{[['publicDataFetchEnabled', 'Public data fetch'], ['regionalUptimeMonitorEnabled', 'Uptime monitoring'], ['contentChangeMonitorEnabled', 'Content monitoring'], ['ecommerceMonitorEnabled', 'E-commerce monitoring'], ['browserPageInspectEnabled', 'Browser inspection'], ['sslCertificateMonitorEnabled', 'SSL monitoring']].filter(([key]) => capabilities[key] !== true).map(([key, label]) => <span key={key}>{label}: disabled for new execution</span>)}</div>}
    <section className="ev-metrics" aria-label="Task counts">{[['total', 'Total tasks'], ['completed', 'Completed / settled'], ['failed', 'Failed tasks'], ['pending', 'Pending / running']].map(([key, label]) => <Metric key={key} label={label} value={data ? displayMetric(data.summary[key]) : loading ? 'Loading...' : 'Unavailable'} note="Across your account" />)}</section>
    <div className="ev-panel"><div className="ev-toolbar">
      <label>Search URL / ID<input type="search" placeholder="https:// or task ID" value={filters.q} onChange={event => change('q', event.target.value)} /></label>
      <label>Service<select value={filters.service} onChange={event => change('service', event.target.value)}><option value="all">All services</option>{data?.services.map(value => <option key={value} value={value}>{serviceLabel(value)}</option>)}</select></label>
      <label>Region<select value={filters.region} onChange={event => change('region', event.target.value)}><option value="all">All regions</option>{data?.regions.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Status<select value={filters.status} onChange={event => change('status', event.target.value)}><option value="all">All statuses</option>{['pending', 'assigned', 'running', 'completed', 'settled', 'failed', 'cancelled'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label>From<input type="date" value={filters.from} onChange={event => change('from', event.target.value)} /></label>
      <label>To<input type="date" value={filters.to} onChange={event => change('to', event.target.value)} /></label>
      <label>Rows<select value={filters.limit} onChange={event => change('limit', Number(event.target.value))}>{[20, 25, 50, 100].map(value => <option key={value}>{value}</option>)}</select></label>
      <div className="ev-pagination"><button className="ps-btn-dark" disabled={loading || filters.page === 1} onClick={() => setFilters(previous => ({ ...previous, page: previous.page - 1 }))}>Previous</button><span>Page {data?.page || 1} of {Math.max(data?.pages || 1, 1)}</span><button className="ps-btn-dark" disabled={loading || !data || filters.page >= data.pages} onClick={() => setFilters(previous => ({ ...previous, page: previous.page + 1 }))}>Next</button></div>
    </div><p style={{ fontSize: 12, color: '#777', margin: 0 }}>Newest tasks first. Counts reflect task states; measurements appear only when result evidence exists.</p></div>
    {loading && !data && <div className="ps-loading-state">Loading stored execution history...</div>}
    {data && <ResultsHistory data={data} onDownloadCsv={downloadCsv} />}
    <section className="ev-panel" aria-label="Collected Public Document Library">
      <div className="ev-panel-heading" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2>Collected Document Library</h2>
          <span>Search &amp; browse stored public pages and research documents ({library?.totalCount ?? 0} stored)</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            type="search"
            placeholder="Search library titles or URLs..."
            value={libQuery}
            onChange={e => setLibQuery(e.target.value)}
            style={{ background: 'rgba(2,6,23,0.65)', border: '1px solid rgba(148,163,184,0.25)', borderRadius: 8, padding: '6px 10px', color: '#f8fafc', fontSize: 13 }}
          />
          <select value={libDomain} onChange={e => setLibDomain(e.target.value)} style={{ background: 'rgba(2,6,23,0.65)', border: '1px solid rgba(148,163,184,0.25)', borderRadius: 8, padding: '6px 10px', color: '#f8fafc', fontSize: 13 }}>
            <option value="all">All domains</option>
            {(library?.domains || []).map(d => <option key={d.domain} value={d.domain}>{d.domain} ({d.count})</option>)}
          </select>
        </div>
      </div>
      {libLoading && !library ? (
        <div className="ps-loading-state">Loading stored public document library...</div>
      ) : !library?.items?.length ? (
        <div className="ev-empty">No stored public documents match the current library filter yet.</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12, marginTop: 12 }}>
            {library.items.slice((libPage - 1) * 12, libPage * 12).map(item => (
              <article key={`${item.sourceKind}-${item.id}`} style={{ background: 'rgba(15, 23, 42, 0.55)', border: '1px solid rgba(148,163,184,0.18)', borderRadius: 12, padding: 12, display: 'grid', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span className="ps-badge completed">{item.domain || 'page'}</span>
                  <small style={{ color: '#94a3b8' }}>{item.contentType}</small>
                </div>
                <Link to={item.openPath} style={{ color: '#f8fafc', fontWeight: 600, fontSize: 13.5, wordBreak: 'break-word' }}>{item.title}</Link>
                <small style={{ color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.url}</small>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: '#64748b' }}>
                  <span>HTTP {item.httpStatus ?? '—'} · {item.region}</span>
                  <span>{displayDate(item.capturedAt)}</span>
                </div>
              </article>
            ))}
          </div>
          {library.items.length > 12 && (
            <div className="ev-pagination" style={{ marginTop: 12 }}>
              <button type="button" className="ps-btn-dark" disabled={libPage <= 1} onClick={() => setLibPage(p => p - 1)}>Previous</button>
              <span>Page {libPage} of {Math.ceil(library.items.length / 12)} ({library.items.length} loaded)</span>
              <button type="button" className="ps-btn-dark" disabled={libPage >= Math.ceil(library.items.length / 12)} onClick={() => setLibPage(p => p + 1)}>Next</button>
            </div>
          )}
        </>
      )}
    </section>
    <div className="ev-toolbar"><Link to="/client/uptime-monitors" className="ps-btn-dark">Uptime results</Link><Link to="/client/content-monitors" className="ps-btn-dark">Content change results</Link><Link to="/client/ecommerce-monitors" className="ps-btn-dark">E-commerce monitoring</Link></div>
  </div></ClientLayout>;
}
