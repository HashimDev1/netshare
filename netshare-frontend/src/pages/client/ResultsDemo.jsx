import { useSearchParams } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { demoResults, demoUptime, demoContent, demoFetch, demoPerformanceScenarios, demoAiSummary } from './resultsDemoFixtures';
import PerformanceTaskReport from './PerformanceTaskReport';
import { PERFORMANCE_TABS } from './performanceReport';
import ServiceResultShell from '../../components/client/ServiceResultShell';
import { ResultsHistory } from './TaskResults';
import { ResultEvidence, MonitorEvidence, Metric } from './ResultEvidence';
import { preparePublicFetchResult } from './publicDataFetchView';
import '../../styles/clientShared.css';

export default function ResultsDemo() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') || 'overview';
  const selected = demoResults.tasks.find(row => row.task._id === `demo-${view}`);
  const fetch = preparePublicFetchResult(demoFetch, {}, true);
const ecommerceRows = [
  { sequence: 1, at: '2026-10-16T08:00:00.000Z', priceMinorUnits: 24999, previousPriceMinorUnits: null, currency: 'USD', currencyFractionDigits: 2, direction: 'initial', stockAvailable: true, status: 'observed', httpStatus: 200 },
  { sequence: 2, at: '2026-10-16T09:00:00.000Z', priceMinorUnits: 22999, previousPriceMinorUnits: 24999, currency: 'USD', currencyFractionDigits: 2, direction: 'decrease', priceChangePercent: '-8.00', stockAvailable: true, status: 'observed', httpStatus: 200 },
  { sequence: 3, at: '2026-10-16T10:00:00.000Z', priceMinorUnits: null, currency: 'USD', currencyFractionDigits: 2, stockAvailable: null, status: 'failed', errorReason: 'Sample endpoint timeout', httpStatus: null },
];
  if (!import.meta.env.DEV) return null;
  return <main className="ev-demo"><div className="ev-demo-banner">DEMO DATA — Development presentation only<small>All values on this page are sample fixtures. No live requests, monitoring, transactions, or result storage are performed.</small></div>
    <header><p style={{ fontSize:11,letterSpacing:2,color:'#888' }}>NETSHARE / RESULTS &amp; EVIDENCE</p><h1>{view === 'overview' ? 'A clear record of every execution.' : `${view.charAt(0).toUpperCase()+view.slice(1)} results`}</h1><p style={{ color:'#999',fontSize:13 }}>Presentation preview using the same evidence components as the client portal. Service execution flags remain disabled.</p></header>
    <nav aria-label="Demo result views">{['overview','performance','accessibility','localization','fetch','uptime','content','ecommerce'].map(name=><button key={name} aria-pressed={view===name} onClick={()=>setParams({view:name})}>{name==='fetch'?'Public data fetch':name==='ecommerce'?'E-commerce':name.charAt(0).toUpperCase()+name.slice(1)}</button>)}</nav>
    {view==='overview' && <div className="ev-stack"><div className="ev-metrics">{[['Total tasks','4'],['Completed','3'],['Failed','1'],['Recorded runs','7']].map(([label,value])=><Metric key={label} label={label} value={value} note="DEMO DATA" />)}</div><ResultsHistory data={demoResults} demo onSelect={id=>setParams({view:id.replace('demo-','')})} /></div>}
    {view==='performance' && <PerformanceDemo params={params} setParams={setParams} />}
    {selected && view!=='performance' && <ResultEvidence task={selected.task} evidence={selected.evidence} />}
    {view==='fetch' && <section className="ev-panel ev-history"><h2>Sample response · JSON</h2><p>HTTP 200 · application/json · 32 bytes · TTFB 71 ms (sample)</p><pre aria-label="Sample formatted JSON">{fetch.content}</pre><p>HTML is displayed as inert source text in the production result viewer.</p></section>}
    {view==='uptime' && <div className="ev-stack"><div className="ev-metrics"><Metric label="Uptime" value="83.33%" note="5 of 6 sample checks" /><Metric label="p50 latency" value="196 ms" /><Metric label="p95 latency" value="234 ms" /><Metric label="Credit usage" value="36 credits" note="Sample, no transaction created" /></div><MonitorEvidence kind="uptime" data={demoUptime} demo /></div>}
    {view==='content' && <div className="ev-stack"><div className="ev-metrics"><Metric label="Changes detected" value="2" /><Metric label="Completed checks" value="4" /><Metric label="Failed checks" value="1" /><Metric label="Credit usage" value="24 credits" /></div><section className="ev-panel"><h2>Sample hash observations</h2><p>Baseline</p><code>{demoContent.monitor.baselineContentHash}</code><p>Latest observation</p><code>{demoContent.monitor.lastContentHash}</code></section><MonitorEvidence kind="content" data={demoContent} demo /></div>}
    {view==='ecommerce' && <div className="ev-stack"><div className="ev-metrics"><Metric label="Products monitored" value="1" note="DEMO DATA"/><Metric label="Valid observations" value="2"/><Metric label="Price decreases" value="1"/><Metric label="Failed checks" value="1"/></div><section className="ev-panel"><h2>Sample product · DEMO DATA</h2><p>Public endpoint: https://shop.example.test/api/products/keyboard · Region: USA</p><p>Latest valid price: $229.99 · Previous: $249.99 · Decrease: 8.00% · Stock: In stock</p><p>This fixture is for visual review only. It is not a live product price and has not been saved to the backend.</p><div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Sequence</th><th>Timestamp</th><th>Price</th><th>Change</th><th>Stock</th><th>HTTP</th><th>Status</th></tr></thead><tbody>{ecommerceRows.map(row=><tr key={row.sequence}><td>{row.sequence}</td><td>{row.at}</td><td>{row.priceMinorUnits == null?'Not recorded':`$${(row.priceMinorUnits/100).toFixed(2)}`}</td><td>{row.priceChangePercent ? `${row.priceChangePercent}%` : row.direction || '—'}</td><td>{row.stockAvailable == null?'Unknown':row.stockAvailable?'In stock':'Out of stock'}</td><td>{row.httpStatus ?? '—'}</td><td>{row.status}{row.errorReason ? ` · ${row.errorReason}` : ''}</td></tr>)}</tbody></table></div></section></div>}
  </main>;
}

// DEMO DATA: the performance report exactly as TaskDetails renders it (shell header +
// tabs + PerformanceTaskReport), with a static sample instead of the live AI summary.
const PERF_SCENARIOS = [['single-failed', 'Single request, failed'], ['multi-success', '5 requests, healthy'], ['multi-region', 'Multi-region']];
function DemoAiSummary({ scenario }) {
  const sample = demoAiSummary[scenario];
  return <section aria-label="AI summary" style={{ display: 'grid', gap: 10 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}><Sparkles size={14} color="var(--ps-emerald, #10b981)" /><h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--ps-text-primary)' }}>AI summary</h3></div>
    <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: 'var(--ps-text-primary)' }}>{sample.takeaway}</p>
    <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: 'var(--ps-text-secondary)' }}><strong style={{ color: 'var(--ps-text-primary)' }}>What to do next: </strong>{sample.nextStep}</p>
  </section>;
}
function PerformanceDemo({ params, setParams }) {
  const scenario = demoPerformanceScenarios[params.get('scenario')] ? params.get('scenario') : 'multi-region';
  const tab = PERFORMANCE_TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'report';
  const data = demoPerformanceScenarios[scenario];
  const go = (next) => setParams({ view: 'performance', scenario, tab, ...next });
  const btn = { height: 32, fontSize: 12 };
  return <div>
    <nav aria-label="Demo performance scenarios" style={{ marginBottom: 14 }}>{PERF_SCENARIOS.map(([id, label]) => <button key={id} aria-pressed={scenario===id} onClick={() => go({ scenario: id })}>{label}</button>)}</nav>
    <ServiceResultShell serviceTitle="Performance Testing" reportTitle="Performance report" targetTitle={data.task.targetUrl} targetUrl={data.task.targetUrl}
      activeTab={tab} onTabChange={(id) => go({ tab: id })} tabs={PERFORMANCE_TABS}
      headerActions={<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} title="DEMO: actions are disabled">
        <button type="button" className="ps-btn-white" style={btn} disabled>Download PDF</button>
        <button type="button" className="ps-btn-dark" style={btn} disabled>CSV</button>
        <button type="button" className="ps-btn-dark" style={btn} disabled><Sparkles size={13} /> Ask AI</button>
        <button type="button" className="ps-btn-dark" style={btn} disabled>Save to project</button>
      </div>}>
      <PerformanceTaskReport activeTab={tab} data={data} aiInsight={<DemoAiSummary scenario={scenario} />} />
    </ServiceResultShell>
  </div>;
}
