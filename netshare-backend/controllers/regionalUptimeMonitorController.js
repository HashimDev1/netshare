import mongoose from 'mongoose';
import {
  createRegionalUptimeMonitor, listRegionalUptimeMonitors,
  getRegionalUptimeMonitor, pauseRegionalUptimeMonitor, resumeRegionalUptimeMonitor, cancelRegionalUptimeMonitor,
  triggerRegionalUptimeCheckNow, updateRegionalUptimeAlertPreferences,
  createUptimeProject, listUptimeProjects, getUptimeProjectDetails, archiveUptimeProject,
  buildUptimeReportExport,
} from '../services/regionalUptimeMonitorService.js';
import { listUptimeAlarms, setConfirmFirst } from '../services/uptimeAlarmService.js';
import { getUptimeIncident } from '../services/uptimeIncidentService.js';
import { enqueueTask } from '../services/taskQueueService.js';

const sendError = (res, error) => res.status(error.status || 500).json({
  message: error.status ? error.message : 'Regional uptime monitor request failed',
});
const validId = value => mongoose.isValidObjectId(value);

export const createMonitor = async (req, res) => {
  try {
    const idempotencyKey = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'];
    const result = await createRegionalUptimeMonitor({ clientId: req.user._id, input: req.body, idempotencyKey });
    return res.status(201).json({ serviceType: 'REGIONAL_UPTIME_MONITOR', ...result });
  } catch (error) { return sendError(res, error); }
};

export const listMonitors = async (req, res) => {
  try {
    const monitors = await listRegionalUptimeMonitors({
      clientId: req.user._id,
      limit: req.query.limit,
      page: req.query.page,
      status: req.query.status,
      region: req.query.region,
      projectId: req.query.projectId,
      q: req.query.q,
    });
    return res.json({ serviceType: 'REGIONAL_UPTIME_MONITOR', monitors });
  } catch (error) { return sendError(res, error); }
};

export const getMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await getRegionalUptimeMonitor({
      monitorId: req.params.id,
      clientId: req.user._id,
      historyLimit: req.query.limit,
      status: req.query.status,
      page: req.query.page,
    });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const getIncident = async (req, res) => {
  const sequence = req.params.sequence === 'latest' ? null : Number(req.params.sequence);
  if (!validId(req.params.id) || (sequence !== null && !(Number.isInteger(sequence) && sequence > 0))) return res.status(404).json({ message: 'Outage not found' });
  try {
    const result = await getUptimeIncident({ monitorId: req.params.id, clientId: req.user._id, sequence });
    return result ? res.json(result) : res.status(404).json({ message: 'Outage not found' });
  } catch (error) { return sendError(res, error); }
};

export const checkNowMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await triggerRegionalUptimeCheckNow({ monitorId: req.params.id, clientId: req.user._id });
    if (!result) return res.status(404).json({ message: 'Monitor not found' });
    if (result.task) {
      await enqueueTask(result.task).catch(() => {});
    }
    return res.status(202).json({ triggered: result.triggered, run: result.run });
  } catch (error) { return sendError(res, error); }
};

export const updateAlertPreferences = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await updateRegionalUptimeAlertPreferences({
      monitorId: req.params.id,
      clientId: req.user._id,
      alertPreferences: req.body?.alertPreferences || req.body,
    });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const exportMonitorReport = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const data = await getRegionalUptimeMonitor({ monitorId: req.params.id, clientId: req.user._id, historyLimit: 500 });
    if (!data) return res.status(404).json({ message: 'Monitor not found' });
    const exported = await buildUptimeReportExport({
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
    const result = await createUptimeProject({ clientId: req.user._id, input: req.body, idempotencyKey });
    return res.status(201).json(result);
  } catch (error) { return sendError(res, error); }
};

export const listProjects = async (req, res) => {
  try {
    const projects = await listUptimeProjects({ clientId: req.user._id });
    return res.json({ projects });
  } catch (error) { return sendError(res, error); }
};

export const getProject = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const details = await getUptimeProjectDetails({ projectId: req.params.projectId, clientId: req.user._id });
    return details ? res.json(details) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const deleteProject = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await archiveUptimeProject({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const pauseMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await pauseRegionalUptimeMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const resumeMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await resumeRegionalUptimeMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const cancelMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await cancelRegionalUptimeMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const listAlarms = async (req, res) => {
  try { return res.json(await listUptimeAlarms({ clientId: req.user._id })); } catch (error) { return sendError(res, error); }
};

export const updateAlarmChoice = async (req, res) => {
  try { return res.json(await setConfirmFirst({ clientId: req.user._id, confirmFirst: req.body?.confirmFirst })); } catch (error) { return sendError(res, error); }
};
