import mongoose from 'mongoose';
import {
  archiveEcommerceProject,
  buildEcommerceExport,
  cancelEcommerceMonitor,
  createEcommerceMonitor,
  createEcommerceProject,
  discoverProductListings,
  getEcommerceHistory,
  getEcommerceMonitor,
  getEcommerceProjectDetails,
  listEcommerceMonitors,
  listEcommerceProjects,
  pauseEcommerceMonitor,
  resumeEcommerceMonitor,
  softDeleteEcommerceMonitor,
  triggerEcommerceMonitorCheckNow,
  triggerProjectCheckNow,
  updateEcommerceProject,
  updateMonitorAlertRules,
  updateMonitorMatchReview,
} from '../services/ecommerceMonitorService.js';
import { listSitePages, monitorCatalogProducts, scanCatalogs } from '../services/catalogScanService.js';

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

export const scanCatalogHandler = async (req, res) => {
  try {
    return res.json(await scanCatalogs({ clientId: req.user._id, urls: req.body?.urls, maxPages: req.body?.maxPages }));
  } catch (error) { return sendError(res, error); }
};

export const monitorCatalogHandler = async (req, res) => {
  try {
    return res.status(201).json(await monitorCatalogProducts({ clientId: req.user._id, input: req.body, requestKey: req.get('Idempotency-Key') }));
  } catch (error) { return sendError(res, error); }
};

export const sitePagesHandler = async (req, res) => {
  try {
    return res.json(await listSitePages({ url: req.body?.url, maxPages: req.body?.maxPages }));
  } catch (error) { return sendError(res, error); }
};

export const listMonitors = async (req, res) => {
  try {
    const projectId = req.query.projectId && validId(req.query.projectId) ? req.query.projectId : null;
    const monitors = await listEcommerceMonitors({ clientId: req.user._id, projectId, limit: req.query.limit });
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
    const result = await getEcommerceHistory({
      monitorId: req.params.id, clientId: req.user._id,
      limit: req.query.limit, beforeSequence: req.query.beforeSequence,
    });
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
    if (String(req.query.softDelete || '') === 'true') {
      const removed = await softDeleteEcommerceMonitor({ monitorId: req.params.id, clientId: req.user._id });
      return removed ? res.json(removed) : res.status(404).json({ message: 'Monitor not found' });
    }
    const result = await cancelEcommerceMonitor({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const checkNowMonitor = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const result = await triggerEcommerceMonitorCheckNow({ monitorId: req.params.id, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const updateAlertRulesHandler = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const monitor = await updateMonitorAlertRules({ monitorId: req.params.id, clientId: req.user._id, alertRules: req.body });
    return monitor ? res.json({ monitor }) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const reviewMatchHandler = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const monitor = await updateMonitorMatchReview({
      monitorId: req.params.id,
      clientId: req.user._id,
      matchStatus: req.body?.matchStatus,
      productGroupName: req.body?.productGroupName,
      condition: req.body?.condition,
      variant: req.body?.variant,
    });
    return monitor ? res.json({ monitor }) : res.status(404).json({ message: 'Monitor not found' });
  } catch (error) { return sendError(res, error); }
};

export const exportMonitorHandler = async (req, res) => {
  if (!validId(req.params.id)) return res.status(404).json({ message: 'Monitor not found' });
  try {
    const file = await buildEcommerceExport({ clientId: req.user._id, monitorId: req.params.id, format: req.query.format || 'json' });
    if (!file) return res.status(404).json({ message: 'Monitor not found' });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.send(file.buffer);
  } catch (error) { return sendError(res, error); }
};

export const createProjectHandler = async (req, res) => {
  try {
    const project = await createEcommerceProject({ clientId: req.user._id, input: req.body });
    return res.status(201).json({ project });
  } catch (error) { return sendError(res, error); }
};

export const listProjectsHandler = async (req, res) => {
  try {
    const projects = await listEcommerceProjects({ clientId: req.user._id, limit: req.query.limit });
    return res.json({ projects });
  } catch (error) { return sendError(res, error); }
};

export const getProjectHandler = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const excludeStale = String(req.query.includeStale || '') !== 'true';
    const result = await getEcommerceProjectDetails({ projectId: req.params.projectId, clientId: req.user._id, excludeStale });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const updateProjectHandler = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const project = await updateEcommerceProject({ projectId: req.params.projectId, clientId: req.user._id, patch: req.body });
    return project ? res.json({ project }) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const archiveProjectHandler = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await archiveEcommerceProject({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const checkNowProjectHandler = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const result = await triggerProjectCheckNow({ projectId: req.params.projectId, clientId: req.user._id });
    return result ? res.json(result) : res.status(404).json({ message: 'Project not found' });
  } catch (error) { return sendError(res, error); }
};

export const exportProjectHandler = async (req, res) => {
  if (!validId(req.params.projectId)) return res.status(404).json({ message: 'Project not found' });
  try {
    const file = await buildEcommerceExport({ clientId: req.user._id, projectId: req.params.projectId, format: req.query.format || 'json' });
    if (!file) return res.status(404).json({ message: 'Project not found' });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.send(file.buffer);
  } catch (error) { return sendError(res, error); }
};

export const discoverListingsHandler = async (req, res) => {
  try {
    const researchProjectId = req.body?.researchProjectId && validId(req.body.researchProjectId)
      ? req.body.researchProjectId
      : null;
    const result = await discoverProductListings({
      clientId: req.user._id,
      productName: req.body?.productName || '',
      brand: req.body?.brand || null,
      model: req.body?.model || null,
      researchProjectId,
      limit: Number(req.body?.limit) || 12,
    });
    return res.json(result);
  } catch (error) { return sendError(res, error); }
};
