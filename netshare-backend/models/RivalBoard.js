import mongoose from 'mongoose';

/** The shops a client compares side by side. The answers are read from the watched pages each time. */
const rivalBoardSchema = new mongoose.Schema({
  clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  ownSite: { type: String, maxlength: 255, default: null },
  sites: { type: [String], default: [] },
  questions: { type: [{ _id: false, id: { type: String, maxlength: 40 }, words: { type: String, maxlength: 60 } }], default: [] },
}, { timestamps: true });

export default mongoose.model('RivalBoard', rivalBoardSchema);
