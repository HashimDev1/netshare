/** Performance evidence block (Track A): the per-run table and technical evidence. */
import { PerformanceDetails } from '../../PerformanceDetails';

export default function PerformanceEvidence({ task, evidence, demo = false }) {
  return <PerformanceDetails task={task} evidence={evidence} demo={demo} />;
}
