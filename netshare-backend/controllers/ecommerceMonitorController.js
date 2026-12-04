import mongoose from 'mongoose';
import {
  createEcommerceMonitor, listEcommerceMonitors, getEcommerceMonitor,
  getEcommerceHistory, pauseEcommerceMonitor, resumeEcommerceMonitor, cancelEcommerceMonitor,
} from '../services/ecommerceMonitorService.js';

const sendError = (res, error) => res.status(error.status || 500).json({
  message: error.status ? error.message : 'E-commerce monitor request failed',
  ...(error.code ? { code: error.code } : {}),
});
const validId = value => mongoose.isValidObjectId(value);

export const createMonitor = async (req, res) => {
  try {
    const idempotencyKey = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'];
    const result = await createEcommerceMonitor({ clientId: req.user._id, input: req.body, idempotencyKey });
    return res.status(201).json({ serviceType: 'ECOMMERCE_MONITOR', ...result });
  } catch (error) { return sendError(res, error); }
};

export const listMonitors = async (req, res) => {
  try {
    const monitors = await listEcommerceMonitors({ clientId: req.user._id, limit: req.query.limit });
    return res.json({ serviceType: 'ECOMMERCE_MONITOR', monitors });
  } catch (error) { return sendError(res, error); }
};

export const getMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await getEcommerceMonitor({ monitorId: req.params.id, clientId: req.user._id, historyLimit: req.query.limit });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const getHistory = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await getEcommerceHistory({ monitorId: req.params.id, clientId: req.user._id,
      limit: req.query.limit, beforeSequence: req.query.beforeSequence });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const pauseMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await pauseEcommerceMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const resumeMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await resumeEcommerceMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const cancelMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await cancelEcommerceMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};
