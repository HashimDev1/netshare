import mongoose from 'mongoose';

/**
 * What a client decided about one result on the "Needs you" page.
 *
 * There is one record per topic, e.g. "uptime:<monitorId>:down". `sequence` is the check the decision
 * was about, so a newer result for the same topic asks again.
 */
const monitorDecisionSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  topic: { type: String, required: true, maxlength: 120 },
  sequence: { type: Number, required: true, min: 0 },
  // The item it belongs to. Two monitors of one address share an item, and so an itemId.
  itemId: { type: String, required: true, maxlength: 120 },
  state: { type: String, enum: ['done', 'later'], required: true },
  until: { type: Date, default: null },
  decidedAt: { type: Date, required: true },
  // The item as the client saw it, for the "Done" list.
  item: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });

monitorDecisionSchema.index({ clientId: 1, topic: 1 }, { unique: true });
monitorDecisionSchema.index({ clientId: 1, decidedAt: -1 });

export default mongoose.model('MonitorDecision', monitorDecisionSchema);
