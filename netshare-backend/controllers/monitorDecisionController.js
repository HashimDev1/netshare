import { countMonitorDecisions, decideMonitorItem, listMonitorDecisions } from '../services/monitorDecisionService.js';

const sendError = (res, error) => res.status(error.status || 500).json({
  message: error.status ? error.message : 'Your list could not be loaded',
});

export const listDecisions = async (req, res) => {
  try {
    return res.json(await listMonitorDecisions({ clientId: req.user._id }));
  } catch (error) { return sendError(res, error); }
};

export const countDecisions = async (req, res) => {
  try {
    return res.json({ open: await countMonitorDecisions({ clientId: req.user._id }) });
  } catch (error) { return sendError(res, error); }
};

export const decide = async (req, res) => {
  try {
    const result = await decideMonitorItem({ clientId: req.user._id, itemId: req.body?.itemId, action: req.body?.action, until: req.body?.until });
    return res.json(result);
  } catch (error) { return sendError(res, error); }
};
