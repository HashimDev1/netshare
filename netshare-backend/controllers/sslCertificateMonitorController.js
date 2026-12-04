import mongoose from 'mongoose';
import {
  SSL_CERTIFICATE_MONITOR,
  createSslCertificateMonitor,
  listSslCertificateMonitors,
  getSslCertificateMonitor,
  getSslCertificateHistory,
  pauseSslCertificateMonitor,
  resumeSslCertificateMonitor,
  cancelSslCertificateMonitor,
} from '../services/sslCertificateMonitorService.js';

const sendError = (res, error) => res.status(error.status || 500).json({
  message: error.status ? error.message : 'SSL certificate monitor request failed',
  ...(error.code ? { code: error.code } : {}),
});
const validId = value => mongoose.isValidObjectId(value);

export const createMonitor = async (req, res) => {
  try {
    const idempotencyKey = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'];
    const result = await createSslCertificateMonitor({ clientId: req.user._id, input: req.body, idempotencyKey });
    return res.status(201).json({ serviceType: SSL_CERTIFICATE_MONITOR, ...result });
  } catch (error) { return sendError(res, error); }
};

export const listMonitors = async (req, res) => {
  try {
    const monitors = await listSslCertificateMonitors({ clientId: req.user._id, limit: req.query.limit });
    return res.json({ serviceType: SSL_CERTIFICATE_MONITOR, monitors });
  } catch (error) { return sendError(res, error); }
};

export const getMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await getSslCertificateMonitor({ monitorId: req.params.id, clientId: req.user._id, historyLimit: req.query.limit });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const getHistory = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await getSslCertificateHistory({
      monitorId: req.params.id,
      clientId: req.user._id,
      limit: req.query.limit,
      beforeSequence: req.query.beforeSequence,
    });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const pauseMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await pauseSslCertificateMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const resumeMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await resumeSslCertificateMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const cancelMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await cancelSslCertificateMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};
