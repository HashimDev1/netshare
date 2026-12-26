import mongoose from 'mongoose';

/** What one other phone, or the cloud, saw when it was asked to look at a page that had just failed. */
const answerSchema = new mongoose.Schema({
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'TestingTask', required: true },
  place: { type: String, required: true, maxlength: 80 },
  source: { type: String, enum: ['node', 'cloud'], required: true },
  // The same place that saw the failure. Its answer decides whether the alarm is real.
  isHome: { type: Boolean, default: false },
  state: { type: String, enum: ['asking', 'up', 'down', 'no_answer'], default: 'asking' },
  nodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice', default: null },
  network: { type: String, maxlength: 40, default: null },
  httpStatus: { type: Number, default: null },
  failureCategory: { type: String, maxlength: 64, default: null },
  contentMatched: { type: Boolean, default: null },
  latencyMs: { type: Number, default: null },
  at: { type: Date, default: null },
}, { _id: false });

/**
 * One alarm about a website that stopped working. It is written together with the failed check, then other
 * places look at the page, and only then it is sent or held back.
 */
const uptimeAlarmSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  monitorId: { type: mongoose.Schema.Types.ObjectId, ref: 'RegionalUptimeMonitor', required: true, index: true },
  runId: { type: mongoose.Schema.Types.ObjectId, ref: 'RegionalUptimeRun', required: true, unique: true },
  sequence: { type: Number, required: true, min: 1 },
  failedChecks: { type: Number, default: 1, min: 1 },
  place: { type: String, required: true, maxlength: 80 },
  source: { type: String, enum: ['node', 'cloud'], required: true },
  nodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'NodeDevice', default: null },
  reason: { type: String, maxlength: 1000, default: null },
  failedAt: { type: Date, required: true },
  status: { type: String, enum: ['asking', 'sent', 'held'], default: 'asking' },
  askedAt: { type: Date, default: null },
  decidedAt: { type: Date, default: null },
  answers: { type: [answerSchema], default: [] },
  // sent: here_only | some | everywhere | unknown. held: worked_again | other_phone
  verdict: { type: String, enum: ['here_only', 'some', 'everywhere', 'unknown', 'worked_again', 'other_phone', null], default: null },
}, { timestamps: true });

uptimeAlarmSchema.index({ status: 1, failedAt: 1 });
uptimeAlarmSchema.index({ clientId: 1, failedAt: -1 });

export default mongoose.model('UptimeAlarm', uptimeAlarmSchema);
