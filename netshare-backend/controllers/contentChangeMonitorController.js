import mongoose from 'mongoose';
import {
  createContentChangeMonitor,
  listContentChangeMonitors,
  getContentChangeMonitor,
  pauseContentChangeMonitor,
  resumeContentChangeMonitor,
  cancelContentChangeMonitor,
  triggerContentChangeCheckNow,
  updateContentChangeAlertPreferences,
  createContentChangeProject,
  listContentChangeProjects,
  getContentChangeProjectDetails,
  archiveContentChangeProject,
  buildContentChangeReportExport,
} from '../services/contentChangeMonitorService.js';
import { enqueueTask } from '../services/taskQueueService.js';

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
      projectId: req.query.projectId,
      q: req.query.q,
    });
    return res.json({ serviceType: 'CONTENT_CHANGE_MONITOR', monitors });
  } catch (error) { return sendError(res, error); }
};

export const checkNowMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await triggerContentChangeCheckNow({ monitorId: req.params.id, clientId: req.user._id });
    if (!result) return res.status(404).json({ message: 'Monitor not found' });
    if (result.task) await enqueueTask(result.task).catch(() => {});
    return res.status(202).json({ triggered: result.triggered, run: result.run });
  } catch (error) { return sendError(res, error); }
};

export const updateAlertsMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await updateContentChangeAlertPreferences({
      monitorId: req.params.id,
      clientId: req.user._id,
      alertPreferences: req.body?.alertPreferences || req.body,
      watchKeywords: req.body?.watchKeywords,
    });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const exportReportMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const data = await getContentChangeMonitor({ monitorId: req.params.id, clientId: req.user._id, historyLimit: 500 });
    if (!data) return res.status(404).json({ message: 'Monitor not found' });
    const exported = await buildContentChangeReportExport({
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
    const result = await createContentChangeProject({ clientId: req.user._id, input: req.body, idempotencyKey });
    return res.status(201).json(result);
  } catch (error) { return sendError(res, error); }
};

export const listProjects = async (req, res) => {
  try {
    const projects = await listContentChangeProjects({ clientId: req.user._id });
    return res.json({ projects });
  } catch (error) { return sendError(res, error); }
};

export const getProject = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await getContentChangeProjectDetails({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const deleteProject = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await archiveContentChangeProject({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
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
