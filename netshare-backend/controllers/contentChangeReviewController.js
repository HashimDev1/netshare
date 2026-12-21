import mongoose from 'mongoose';
import { getContentReview, reviewContentChange, setMutedSection } from '../services/contentChangeReviewService.js';

const answer = (work) => async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await work({ monitorId: req.params.id, clientId: req.user._id }, req.body || {});
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'The changes could not be loaded' });
  }
};

export const getReview = answer((owner) => getContentReview(owner));
export const markReviewed = answer((owner, { sequence, reviewed, older }) => reviewContentChange({ ...owner, sequence, reviewed, older }));
export const muteSection = answer((owner, { section, muted }) => setMutedSection({ ...owner, section, muted }));
