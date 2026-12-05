import mongoose from 'mongoose';
import {
  createContentChangeMonitor,
  listContentChangeMonitors,
  getContentChangeMonitor,
  pauseContentChangeMonitor,
  resumeContentChangeMonitor,
  cancelContentChangeMonitor,
} from '../services/contentChangeMonitorService.js';

const sendError = (res, error) =>
  res.status(error.status || 500).json({
    message: error.status ? error.message : 'Content change monitor request failed',
  });

const validId = value => mongoose.isValidObjectId(value);

export const createMonitor = async (req, res) => {
  try {
    const idempotencyKey = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'];
    const result = await createContentChangeMonitor({
      clientId: req.user._id, input: req.body, idempotencyKey,
    });
    return res.status(201).json({ serviceType: 'CONTENT_CHANGE_MONITOR', ...result });
  } catch (error) { return sendError(res, error); }
};

export const listMonitors = async (req, res) => {
  try {
    const monitors = await listContentChangeMonitors({
      clientId: req.user._id,
      limit: req.query.limit,
      page: req.query.page,
      status: req.query.status,
      region: req.query.region,
      q: req.query.q,
    });
    return res.json({ serviceType: 'CONTENT_CHANGE_MONITOR', monitors });
  } catch (error) { return sendError(res, error); }
};

export const getMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await getContentChangeMonitor({
      monitorId: req.params.id,
      clientId: req.user._id,
      historyLimit: req.query.limit,
      status: req.query.status,
      page: req.query.page,
    });
    return result
      ? res.json(result)
      : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const pauseMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await pauseContentChangeMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const resumeMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await resumeContentChangeMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const cancelMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await cancelContentChangeMonitor({
      monitorId: req.params.id, clientId: req.user._id,
    });
    return result
      ? res.json(result)
      : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};
