import ReviewDataBanner from './ReviewDataBanner';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, ExternalLink, Eye, Search } from 'lucide-react';
import axiosInstance from '../../api/axiosInstance';
import ClientLayout from '../../layouts/ClientLayout';
import { useSocket } from '../../context/socketState';
import {
  CompactMetricsRow,
  MonitorPageHeader,
  MonitorToolbar,
} from '../../components/client/MonitorPagePrimitives';
import {
  displayDate,
  displayMetric,
  resolveExecutionRegion,
  serviceLabel,
  validateResultsPage,
} from './resultFormatting';
import { getPublicFetchLibrary } from '../../api/intelligenceApi';
import './TaskResults.css';

const DEFAULT_FILTERS = {
  service: 'all',
  region: 'all',
  status: 'all',
  q: '',
  from: '',
  to: '',
  page: 1,
  limit: 25,
};

const SUMMARY_CARDS = [
  ['total', 'Total tasks'],
  ['completed', 'Completed'],
  ['failed', 'Failed'],
  ['pending', 'Pending / running'],
];

const RESULTS_HELP_SECTIONS = [
  {
    heading: 'Stored execution evidence',
    body: 'Shows recorded task outputs, execution regions, response metrics, and downloadable CSV reports separated by status.',
  },
  {
    heading: 'Collected Document Library',
    body: 'Browse public web pages and documents captured during Public Data Intelligence and browser inspection runs.',
  },
];

const STATUS_OPTIONS = ['pending', 'assigned', 'running', 'completed', 'settled', 'failed', 'cancelled'];

export function ResultsHistory({ data, demo = false, onSelect, onDownloadCsv }) {
  return (
    <section className="ps-card ps-reports-history-card" aria-label="Execution history">
      <div className="ps-panel-header-row">
        <h2 className="ps-card-title">Execution history</h2>
        <span className="ps-reports-panel-meta">
          {data.total} tasks{demo ? ' · sample fixtures' : ' · stored in your account'}
        </span>
      </div>

      {!data.tasks?.length ? (
        <div className="ps-empty-state">
          No tasks match these filters. No result measurements are available.
        </div>
      ) : (
        <div className="ps-table-wrapper">
          <table className="ps-data-table ps-reports-table">
            <thead>
              <tr>
                <th>Target &amp; service</th>
                <th>Region</th>
                <th>Status</th>
                <th>Latency</th>
                <th>Execution date</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.tasks.map(({ task, evidence }) => {
                const executionRegion = resolveExecutionRegion(task, evidence);
                const serviceName = serviceLabel(task.displayServiceType || task.serviceType);
                const relevantDate = evidence.recordedAt
                  ? displayDate(evidence.recordedAt)
                  : displayDate(task.createdAt);
                const evidenceKind = demo
                  ? 'DEMO DATA'
                  : evidence.hasResult
                    ? evidence.origin?.kind === 'recorded_physical'
                      ? 'Recorded physical'
                      : 'Recorded result'
                    : 'No result payload';
                const canDownloadCsv = !demo && ['completed', 'settled', 'failed'].includes(task.status) && onDownloadCsv;

                return (
                  <tr key={task._id}>
                    <td className="ps-reports-col-target" data-label="Target & service">
                      {demo ? (
                        <button
                          type="button"
                          className="ps-reports-target-btn"
                          title={task.targetUrl}
                          onClick={() => onSelect?.(task._id)}
                        >
                          {task.targetUrl}
                        </button>
                      ) : (
                        <Link
                          to={`/client/tasks/${task._id}`}
                          className="ps-reports-target-link"
                          title={task.targetUrl}
                        >
                          {task.targetUrl}
                        </Link>
                      )}
                      <span className="ps-reports-service-sub">{serviceName}</span>
                    </td>

                    <td className="ps-reports-col-region" data-label="Region">
                      <span className="ps-reports-region-primary">
                        {task.targetRegion || 'Not specified'}
                      </span>
                      <span
                        className={`ps-reports-exec-region ps-reports-exec-region--${executionRegion.state}`}
                      >
                        Executed in: {executionRegion.label}
                      </span>
                    </td>

                    <td className="ps-reports-col-status" data-label="Status">
                      <span className={`ps-badge ${task.status}`}>{task.status}</span>
                    </td>

                    <td className="ps-reports-col-latency" data-label="Latency">
                      {displayMetric(evidence.metrics?.averageLatencyMs, 'ms')}
                    </td>

                    <td className="ps-reports-col-date" data-label="Execution date">
                      <span className="ps-reports-date-primary">{relevantDate}</span>
                      <details className="ps-reports-row-details">
                        <summary>Details</summary>
                        <dl className="ps-reports-row-details-list">
                          <div className="ps-reports-row-details-item">
                            <dt>Submitted</dt>
                            <dd>{displayDate(task.createdAt)}</dd>
                          </div>
                          <div className="ps-reports-row-details-item">
                            <dt>Recorded</dt>
                            <dd>{evidence.recordedAt ? displayDate(evidence.recordedAt) : 'Not recorded'}</dd>
                          </div>
                          <div className="ps-reports-row-details-item">
                            <dt>Evidence</dt>
                            <dd>{evidenceKind}</dd>
                          </div>
                          {evidence.httpStatus != null && (
                            <div className="ps-reports-row-details-item">
                              <dt>HTTP</dt>
                              <dd>{evidence.httpStatus === 0 ? 'No response' : `HTTP ${evidence.httpStatus}`}</dd>
                            </div>
                          )}
                          <div className="ps-reports-row-details-item">
                            <dt>Task ID</dt>
                            <dd><code>{task._id}</code></dd>
                          </div>
                        </dl>
                      </details>
                    </td>

                    <td className="ps-reports-col-actions" data-label="Actions">
                      <div className="ps-reports-actions-wrap">
                        {demo ? (
                          <button
                            type="button"
                            className="ps-btn-dark ps-reports-action-btn"
                            onClick={() => onSelect?.(task._id)}
                          >
                            <Eye size={14} aria-hidden="true" />
                            <span>View details</span>
                          </button>
                        ) : (
                          <Link
                            to={`/client/tasks/${task._id}`}
                            className="ps-btn-dark ps-reports-action-btn"
                          >
                            <ExternalLink size={14} aria-hidden="true" />
                            <span>View details</span>
                          </Link>
                        )}
                        {canDownloadCsv && (
                          <button
                            type="button"
                            className="ps-btn-dark ps-reports-action-btn"
                            onClick={() => onDownloadCsv(task._id)}
                            aria-label={`Download CSV report for ${task.targetUrl}`}
                          >
                            <Download size={14} aria-hidden="true" />
                            <span>CSV</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function TaskResults() {
  const { socket } = useSocket();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [capabilities, setCapabilities] = useState(null);
  const [capError, setCapError] = useState('');
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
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
    axiosInstance.get('/tasks/capabilities', { signal: controller.signal })
      .then(response => {
        setCapabilities(response.data);
        setCapError('');
      })
      .catch(err => {
        if (err.code !== 'ERR_CANCELED') setCapError('Service availability could not be checked.');
      });
    return () => controller.abort();
  }, [revision]);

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
    axiosInstance.get('/tasks/results', { params, signal: controller.signal })
      .then(response => {
        setData(validateResultsPage(response.data));
        setError('');
      })
      .catch(err => {
        if (err.code !== 'ERR_CANCELED') {
          setError(err.response?.data?.message || 'Could not load stored results.');
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, revision]);

  useEffect(() => {
    if (!socket) return undefined;
    const onTaskStatus = () => setRevision(value => value + 1);
    socket.on('task:status', onTaskStatus);
    return () => socket.off('task:status', onTaskStatus);
  }, [socket]);

  const change = (key, value) => setFilters(previous => ({ ...previous, [key]: value, page: 1 }));

  const resetFilters = () => setFilters(DEFAULT_FILTERS);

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

  const advancedActiveCount =
    (filters.from ? 1 : 0) +
    (filters.to ? 1 : 0) +
    (filters.limit !== DEFAULT_FILTERS.limit ? 1 : 0);

  const hasAnyFilter =
    filters.service !== 'all' ||
    filters.region !== 'all' ||
    filters.status !== 'all' ||
    Boolean(filters.q.trim()) ||
    advancedActiveCount > 0;

  return (
    <ClientLayout pageTitle="Task Results" pageSubtitle="">
      <div className="ps-monitor-page">
        <ReviewDataBanner />

        <MonitorPageHeader
          title="Results & evidence"
          subtitle="Stored task measurements and collected public documents."
          createTo="/client/submit-task"
          createLabel="Submit Task"
          onRefresh={() => setRevision(value => value + 1)}
          refreshing={loading}
          helpTitle="About Results & Evidence"
          helpSections={RESULTS_HELP_SECTIONS}
        />

        {error && (
          <div className="ps-alert error" role="alert">
            <span>
              {error}
              {data && ' Showing last loaded records.'}
            </span>
          </div>
        )}
        {downloadError && (
          <div className="ps-alert error" role="alert">
            <span>{downloadError}</span>
          </div>
        )}
        {(capError || libError) && (
          <div className="ps-alert error" role="alert">
            <span>{capError || libError}</span>
            <button type="button" className="ps-btn-dark" onClick={() => setRevision(v => v + 1)}>
              Retry
            </button>
          </div>
        )}

        <CompactMetricsRow
          loading={loading && !data}
          metrics={SUMMARY_CARDS.map(([key, label]) => ({
            label,
            value: data ? displayMetric(data.summary[key]) : loading ? '…' : 'Unavailable',
            tone: key === 'completed' ? 'good' : key === 'failed' ? 'bad' : key === 'pending' ? 'warn' : 'default',
          }))}
        />

        <section className="ps-monitor-panel">
          <MonitorToolbar
            search={filters.q}
            onSearchChange={value => change('q', value)}
            searchPlaceholder="Search URL or task ID..."
            filters={[
              {
                ariaLabel: 'Filter by service',
                value: filters.service,
                onChange: value => change('service', value),
                options: [
                  { value: 'all', label: 'All services' },
                  ...(data?.services || []).map(value => ({ value, label: serviceLabel(value) })),
                ],
              },
              {
                ariaLabel: 'Filter by region',
                value: filters.region,
                onChange: value => change('region', value),
                options: [
                  { value: 'all', label: 'All regions' },
                  ...(data?.regions || []).map(value => ({ value, label: value })),
                ],
              },
              {
                ariaLabel: 'Filter by status',
                value: filters.status,
                onChange: value => change('status', value),
                options: [
                  { value: 'all', label: 'All statuses' },
                  ...STATUS_OPTIONS.map(value => ({ value, label: value })),
                ],
              },
            ]}
          />

          <div className="ps-reports-filters-footer" style={{ padding: '0 16px 14px' }}>
            <details className="ps-reports-advanced-filters">
              <summary className="ps-reports-advanced-summary">
                <span>Date range &amp; page size</span>
                {advancedActiveCount > 0 && (
                  <span className="ps-reports-advanced-count">{advancedActiveCount}</span>
                )}
              </summary>
              <div className="ps-reports-advanced-grid">
                <div className="ps-reports-filter-field">
                  <label htmlFor="ps-reports-from" className="ps-reports-filter-label">
                    From date
                  </label>
                  <input
                    id="ps-reports-from"
                    type="date"
                    className="ps-input"
                    value={filters.from}
                    onChange={event => change('from', event.target.value)}
                  />
                </div>
                <div className="ps-reports-filter-field">
                  <label htmlFor="ps-reports-to" className="ps-reports-filter-label">
                    To date
                  </label>
                  <input
                    id="ps-reports-to"
                    type="date"
                    className="ps-input"
                    value={filters.to}
                    onChange={event => change('to', event.target.value)}
                  />
                </div>
                <div className="ps-reports-filter-field">
                  <label htmlFor="ps-reports-limit" className="ps-reports-filter-label">
                    Rows per page
                  </label>
                  <select
                    id="ps-reports-limit"
                    className="ps-select"
                    value={filters.limit}
                    onChange={event => change('limit', Number(event.target.value))}
                  >
                    {[20, 25, 50, 100].map(value => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </div>
                {hasAnyFilter && (
                  <button
                    type="button"
                    className="ps-btn-dark ps-reports-reset-btn"
                    onClick={resetFilters}
                  >
                    Reset filters
                  </button>
                )}
              </div>
            </details>

            <div className="ps-reports-pagination">
              <button
                type="button"
                className="ps-btn-dark ps-reports-page-btn"
                disabled={loading || filters.page === 1}
                onClick={() => setFilters(previous => ({ ...previous, page: previous.page - 1 }))}
              >
                Previous
              </button>
              <span>
                Page {data?.page || 1} of {Math.max(data?.pages || 1, 1)}
              </span>
              <button
                type="button"
                className="ps-btn-dark ps-reports-page-btn"
                disabled={loading || !data || filters.page >= data.pages}
                onClick={() => setFilters(previous => ({ ...previous, page: previous.page + 1 }))}
              >
                Next
              </button>
            </div>
          </div>
        </section>

        {capabilities && Object.values(capabilities).every(v => v === false) && (
          <div className="ps-alert error" role="status">
            <span>New task submissions are currently disabled by platform policy.</span>
          </div>
        )}

        {loading && !data && (
          <div className="ps-loading-state">Loading stored execution history...</div>
        )}
        {data && <ResultsHistory data={data} onDownloadCsv={downloadCsv} />}

        <section className="ps-card ps-reports-library-card" aria-label="Collected Public Document Library">
          <div className="ps-reports-library-header">
            <div>
              <h2 className="ps-card-title">Collected Document Library</h2>
              <span className="ps-reports-panel-meta">
                Search &amp; browse stored public pages and research documents ({library?.totalCount ?? 0} stored)
              </span>
            </div>
            <div className="ps-reports-library-controls">
              <div className="ps-search-input-wrap">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  className="ps-search-field"
                  aria-label="Search collected document library"
                  placeholder="Search library titles or URLs..."
                  value={libQuery}
                  onChange={e => setLibQuery(e.target.value)}
                />
              </div>
              <select
                className="ps-select ps-reports-library-domain-select"
                aria-label="Filter library by domain"
                value={libDomain}
                onChange={e => setLibDomain(e.target.value)}
              >
                <option value="all">All domains</option>
                {(library?.domains || []).map(d => (
                  <option key={d.domain} value={d.domain}>
                    {d.domain} ({d.count})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {libLoading && !library ? (
            <div className="ps-loading-state">Loading stored public document library...</div>
          ) : !library?.items?.length ? (
            <div className="ps-empty-state">
              No stored public documents match the current library filter yet.
            </div>
          ) : (
            <>
              <div className="ps-reports-library-grid">
                {library.items.slice((libPage - 1) * 12, libPage * 12).map(item => (
                  <article key={`${item.sourceKind}-${item.id}`} className="ps-reports-library-item">
                    <div className="ps-reports-library-item-top">
                      <span className="ps-badge completed">{item.domain || 'page'}</span>
                      <span className="ps-reports-library-type">{item.contentType}</span>
                    </div>
                    <Link to={item.openPath} className="ps-reports-library-title">
                      {item.title}
                    </Link>
                    <span className="ps-reports-library-url" title={item.url}>
                      {item.url}
                    </span>
                    <div className="ps-reports-library-meta">
                      <span>HTTP {item.httpStatus ?? '—'} · {item.region}</span>
                      <span>{displayDate(item.capturedAt)}</span>
                    </div>
                  </article>
                ))}
              </div>
              {library.items.length > 12 && (
                <div className="ps-reports-pagination">
                  <button
                    type="button"
                    className="ps-btn-dark ps-reports-page-btn"
                    disabled={libPage <= 1}
                    onClick={() => setLibPage(p => p - 1)}
                  >
                    Previous
                  </button>
                  <span>
                    Page {libPage} of {Math.ceil(library.items.length / 12)} ({library.items.length} loaded)
                  </span>
                  <button
                    type="button"
                    className="ps-btn-dark ps-reports-page-btn"
                    disabled={libPage >= Math.ceil(library.items.length / 12)}
                    onClick={() => setLibPage(p => p + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        <div className="ps-reports-monitor-links">
          <Link to="/client/uptime-monitors" className="ps-btn-dark">Uptime results</Link>
          <Link to="/client/content-monitors" className="ps-btn-dark">Content change results</Link>
          <Link to="/client/ecommerce-monitors" className="ps-btn-dark">E-commerce monitoring</Link>
        </div>
      </div>
    </ClientLayout>
  );
}
