import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  eventKey: { type: String, required: true },
  type: { type: String, required: true },
  title: { type: String, maxlength: 160 },
  message: { type: String, required: true },
  link: { type: String, maxlength: 512 },
  relatedType: String,
  relatedId: mongoose.Schema.Types.ObjectId,
  status: { type: String, enum: ['unread', 'read'], default: 'unread' },
  readAt: Date,
  emailStatus: { type: String, enum: ['pending', 'accepted', 'failed', 'skipped'], default: null },
  emailMessageId: { type: String, default: null },
  emailSentAt: { type: Date, default: null },
  emailError: { type: String, default: null },
}, { timestamps: true });
schema.index({ userId: 1, eventKey: 1 }, { unique: true });
schema.index({ userId: 1, status: 1, createdAt: -1 });
export default mongoose.model('Notification', schema);
