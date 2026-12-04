import { useEffect, useState } from 'react';
import axiosInstance from '../../api/axiosInstance';
import { Metric } from '../client/ResultEvidence';
import { displayDate, displayMetric } from '../client/resultFormatting';

export default function NodeEvidencePanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    axiosInstance.get('/node/evidence', { signal: controller.signal }).then(response => { setData(response.data); setError(''); }).catch(error => { if (error.code !== 'ERR_CANCELED') setError(error.response?.data?.message || 'Could not load stored node evidence.'); });
    return () => controller.abort();
  }, [revision]);
  return <section className="ev-panel ev-node-table"><div className="ev-panel-heading"><h2>Participation evidence</h2><button className="ps-btn-dark" onClick={() => setRevision(value => value + 1)}>Refresh records</button></div><p>Persisted task results, participation sessions, and completed task-reward ledger entries.</p>
    {error && <p role="alert">{error}</p>}{!data && !error && <p>Loading stored evidence...</p>}
    {data && <><div className="ev-metrics"><Metric label="Completed tasks" value={displayMetric(data.completedTasks)} /><Metric label="Participation sessions" value={displayMetric(data.participationSessions)} /><Metric label="Earned task credits" value={displayMetric(data.earnedCredits, 'credits')} /><Metric label="Stored result history" value={displayMetric(data.results.length)} note="Latest 100 records" /></div>
      <div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Task</th><th>Recorded</th><th>TUN bytes in / out</th><th>TUN packets in / out</th></tr></thead><tbody>{data.results.map(row => <tr key={row.taskId}><td>{row.taskId}</td><td>{displayDate(row.evidence.recordedAt)}</td><td>{displayMetric(row.evidence.tun.bytesInDelta)} / {displayMetric(row.evidence.tun.bytesOutDelta)}</td><td>{displayMetric(row.evidence.tun.packetsInDelta)} / {displayMetric(row.evidence.tun.packetsOutDelta)}</td></tr>)}</tbody></table>{!data.results.length && <p>No stored task evidence.</p>}</div><p>{data.tunNote}</p>
      <details><summary>Participation sessions · latest 25</summary><div className="ev-table-scroll"><table className="ev-table"><thead><tr><th>Session</th><th>Status</th><th>Started</th><th>Ended</th><th>Credits</th></tr></thead><tbody>{data.sessions.map(row=><tr key={row.sessionId}><td>{row.sessionId}</td><td>{row.status}</td><td>{displayDate(row.startTime)}</td><td>{displayDate(row.endTime)}</td><td>{displayMetric(row.creditsEarned,'credits')}</td></tr>)}</tbody></table></div></details></>}
  </section>;
}
