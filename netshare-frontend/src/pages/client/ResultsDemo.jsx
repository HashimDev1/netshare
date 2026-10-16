import { useSearchParams } from 'react-router-dom';
import { demoResults, demoUptime, demoContent, demoFetch } from './resultsDemoFixtures';
import { ResultsHistory } from './TaskResults';
import { ResultEvidence, MonitorEvidence, Metric } from './ResultEvidence';
import { preparePublicFetchResult } from './publicDataFetchView';
import '../../styles/clientShared.css';

export default function ResultsDemo() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') || 'overview';
  const selected = demoResults.tasks.find(row => row.task._id === `demo-${view}`);
  const fetch = preparePublicFetchResult(demoFetch, {}, true);
  if (!import.meta.env.DEV) return null;
  return <main className="ev-demo"><div className="ev-demo-banner">DEMO DATA — Development presentation only<small>All values on this page are sample fixtures. No live requests, monitoring, transactions, or result storage are performed.</small></div>
    <header><p style={{ fontSize:11,letterSpacing:2,color:'#888' }}>NETSHARE / RESULTS &amp; EVIDENCE</p><h1>{view === 'overview' ? 'A clear record of every execution.' : `${view.charAt(0).toUpperCase()+view.slice(1)} results`}</h1><p style={{ color:'#999',fontSize:13 }}>Presentation preview using the same evidence components as the client portal. Service execution flags remain disabled.</p></header>
    <nav aria-label="Demo result views">{['overview','performance','accessibility','localization','fetch','uptime','content'].map(name=><button key={name} aria-pressed={view===name} onClick={()=>setParams({view:name})}>{name==='fetch'?'Public data fetch':name.charAt(0).toUpperCase()+name.slice(1)}</button>)}</nav>
    {view==='overview' && <div className="ev-stack"><div className="ev-metrics">{[['Total tasks','4'],['Completed','3'],['Failed','1'],['Recorded runs','7']].map(([label,value])=><Metric key={label} label={label} value={value} note="DEMO DATA" />)}</div><ResultsHistory data={demoResults} demo onSelect={id=>setParams({view:id.replace('demo-','')})} /></div>}
    {selected && <ResultEvidence task={selected.task} evidence={selected.evidence} />}
    {view==='fetch' && <section className="ev-panel ev-history"><h2>Sample response · JSON</h2><p>HTTP 200 · application/json · 32 bytes · TTFB 71 ms (sample)</p><pre aria-label="Sample formatted JSON">{fetch.content}</pre><p>HTML is displayed as inert source text in the production result viewer.</p></section>}
    {view==='uptime' && <div className="ev-stack"><div className="ev-metrics"><Metric label="Uptime" value="83.33%" note="5 of 6 sample checks" /><Metric label="p50 latency" value="196 ms" /><Metric label="p95 latency" value="234 ms" /><Metric label="Credit usage" value="36 cr" note="Sample, no transaction created" /></div><MonitorEvidence kind="uptime" data={demoUptime} demo /></div>}
    {view==='content' && <div className="ev-stack"><div className="ev-metrics"><Metric label="Changes detected" value="2" /><Metric label="Completed checks" value="4" /><Metric label="Failed checks" value="1" /><Metric label="Credit usage" value="24 cr" /></div><section className="ev-panel"><h2>Sample hash observations</h2><p>Baseline</p><code>{demoContent.monitor.baselineContentHash}</code><p>Latest observation</p><code>{demoContent.monitor.lastContentHash}</code></section><MonitorEvidence kind="content" data={demoContent} demo /></div>}
  </main>;
}
