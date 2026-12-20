/**
 * EvidenceChart: line chart of one numeric field across recorded execution rows.
 * Moved unchanged from ResultEvidence.jsx (still re-exported there) so the
 * performance report can use it without a circular import.
 *
 * Props: rows (execution records), valueKey (default 'latencyMs'), label, unit, demo.
 * Non-numeric samples are left as gaps; nothing is interpolated.
 */
import './ResultEvidence.css';
import { displayDate } from './resultFormatting';

export default function EvidenceChart({ rows = [], valueKey = 'latencyMs', label = 'Response latency', unit = 'ms', demo = false }) {
  const valid = rows.filter(row => typeof row[valueKey] === 'number' && Number.isFinite(row[valueKey]) && row[valueKey] >= 0);
  if (!valid.length) return <div className="ev-chart-empty">No recorded {label.toLowerCase()} samples. A chart will appear after measurements are stored.</div>;
  const max = Math.max(...valid.map(row => row[valueKey]), 1);
  const points = rows.map((row, index) => typeof row[valueKey] === 'number' && Number.isFinite(row[valueKey]) && row[valueKey] >= 0
    ? { x: 48 + index * 710 / Math.max(rows.length - 1, 1), y: 145 - row[valueKey] / max * 115, row } : null);
  const segments = []; let segment = [];
  for (const point of points) { if (point) segment.push(point); else if (segment.length) { segments.push(segment); segment = []; } }
  if (segment.length) segments.push(segment);
  return <figure className="ev-chart"><figcaption><strong>{label}</strong><span>{valid.length} {demo ? 'sample' : 'recorded'} {valid.length === 1 ? 'observation' : 'observations'} / {unit}</span></figcaption>
    <svg viewBox="0 0 800 180" role="img" aria-label={`${label}, ${valid.length} stored samples, maximum ${max} ${unit}`}>
      {[0, 0.5, 1].map(ratio => <g key={ratio}><line x1="48" x2="770" y1={145 - ratio * 115} y2={145 - ratio * 115} className="ev-gridline" /><text x="37" y={149 - ratio * 115} textAnchor="end">{Math.round(ratio * max)}</text></g>)}
      {segments.map((group, index) => <polyline key={index} points={group.map(point => `${point.x},${point.y}`).join(' ')} className="ev-chart-line" />)}
      {points.filter(Boolean).map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="4" className="ev-chart-point"><title>{`Run ${point.row.execution ?? point.row.sequence ?? index + 1}: ${point.row[valueKey]} ${unit} · ${displayDate(point.row.completedAt)}`}</title></circle>)}
      <text x="48" y="172">First recorded run</text><text x="770" y="172" textAnchor="end">Latest recorded run</text>
    </svg><p>Missing samples are left as gaps. The line follows recorded run order.</p>
  </figure>;
}
