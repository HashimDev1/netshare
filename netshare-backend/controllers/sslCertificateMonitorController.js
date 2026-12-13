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
  triggerSslCheckNow,
  updateSslAlertPreferences,
  createSslProject,
  listSslProjects,
  getSslProjectDetails,
  archiveSslProject,
  buildSslReportExport,
} from '../services/sslCertificateMonitorService.js';
import { enqueueTask } from '../services/taskQueueService.js';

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
    const monitors = await listSslCertificateMonitors({
      clientId: req.user._id,
      limit: req.query.limit,
      projectId: req.query.projectId || null,
    });
    return res.json({ serviceType: SSL_CERTIFICATE_MONITOR, monitors });
  } catch (error) { return sendError(res, error); }
};

export const checkNowMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await triggerSslCheckNow({ monitorId: req.params.id, clientId: req.user._id });
    if (!result) return res.status(404).json({ message: 'Monitor not found' });
    if (result.task) await enqueueTask(result.task).catch(() => {});
    return res.json({ triggered: result.triggered, run: result.run });
  } catch (error) { return sendError(res, error); }
};

export const updateAlertsMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await updateSslAlertPreferences({
      monitorId: req.params.id,
      clientId: req.user._id,
      alertPreferences: req.body?.alertPreferences || req.body,
    });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const exportReportMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const data = await getSslCertificateMonitor({ monitorId: req.params.id, clientId: req.user._id, historyLimit: 500 });
    if (!data) return res.status(404).json({ message: 'Monitor not found' });
    const exported = await buildSslReportExport({
      monitor: data.monitor,
      summary: data.summary,
      runs: data.runs,
      format: req.query.format || 'csv',
    });
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    return res.status(200).send(exported.body);
  } catch (error) { return sendError(res, error); }
};

export const createProject = async (req, res) => {
  try {
    const idempotencyKey = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'] || null;
    const result = await createSslProject({ clientId: req.user._id, input: req.body, idempotencyKey });
    return res.status(201).json(result);
  } catch (error) { return sendError(res, error); }
};

export const listProjects = async (req, res) => {
  try {
    const projects = await listSslProjects({ clientId: req.user._id });
    return res.json({ projects });
  } catch (error) { return sendError(res, error); }
};

export const getProject = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await getSslProjectDetails({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const deleteProject = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await archiveSslProject({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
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
