import mongoose from 'mongoose';
import { getPriceDecision, recordOwnPrice, savePricePlan, saveTargetPrice } from '../services/priceDecisionService.js';

const answer = (work) => async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await work({ monitorId: req.params.id, clientId: req.user._id }, req.body || {});
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'The prices could not be loaded' });
  }
};

export const getDecision = answer((owner) => getPriceDecision(owner));
export const putPlan = answer((owner, input) => savePricePlan({ ...owner, input }));
export const postPrice = answer((owner, { priceMinorUnits }) => recordOwnPrice({ ...owner, priceMinorUnits }));
export const putTarget = answer((owner, { priceMinorUnits }) => saveTargetPrice({ ...owner, priceMinorUnits }));
