import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import ParticipationSession from '../models/ParticipationSession.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { summarizeResult, taskResultService } from '../services/resultEvidenceService.js';

export const getClientResults = async (req, res) => {
  try {
    const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 25));
    const owned = { clientId: req.user._id };
    const filter = { ...owned };
    for (const [key, field] of [['service', 'serviceType'], ['region', 'targetRegion'], ['status', 'status']]) {
      if (req.query[key] && req.query[key] !== 'all') {
        if (typeof req.query[key] !== 'string' || req.query[key].length > 100) return res.status(400).json({ message: 'Invalid result filter' });
        if (key === 'service') {
          if (req.query[key] === 'REGIONAL_UPTIME_MONITOR') filter.regionalUptimeMonitorId = { $ne: null };
          else if (req.query[key] === 'CONTENT_CHANGE_MONITOR') filter.contentChangeMonitorId = { $ne: null };
          else Object.assign(filter, { serviceType: req.query[key], regionalUptimeMonitorId: null, contentChangeMonitorId: null });
        } else filter[field] = req.query[key];
      }
    }
    const [tasks, total, counts, services, regions] = await Promise.all([
      TestingTask.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      TestingTask.countDocuments(filter),
      TestingTask.aggregate([{ $match: owned }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      TestingTask.aggregate([{ $match: owned }, { $group: { _id: { $cond: [
        { $ne: [{ $ifNull: ['$regionalUptimeMonitorId', null] }, null] }, 'REGIONAL_UPTIME_MONITOR',
        { $cond: [{ $ne: [{ $ifNull: ['$contentChangeMonitorId', null] }, null] }, 'CONTENT_CHANGE_MONITOR', '$serviceType'] },
      ] } } }]), TestingTask.distinct('targetRegion', owned),
    ]);
    const results = await TaskResult.find({ clientId: req.user._id, taskId: { $in: tasks.map(task => task._id) } })
      .select('-publicFetch.content -browserPageInspect.textContent').lean();
    const byTask = new Map(results.map(result => [String(result.taskId), result]));
    const summary = { total: 0, completed: 0, failed: 0, pending: 0, cancelled: 0 };
    for (const row of counts) {
      summary.total += row.count;
      if (['completed', 'settled'].includes(row._id)) summary.completed += row.count;
      else if (row._id === 'failed') summary.failed += row.count;
      else if (row._id === 'cancelled') summary.cancelled += row.count;
      else summary.pending += row.count;
    }
    return res.json({ source: 'persisted', summary, total, page, limit, pages: Math.ceil(total / limit), services: services.map(row => row._id), regions,
      tasks: tasks.map(task => ({ task: { ...task, displayServiceType: taskResultService(task) }, evidence: summarizeResult(task, byTask.get(String(task._id))) })) });
  } catch {
    return res.status(500).json({ message: 'Could not load stored task results' });
  }
};

export const getNodeEvidence = async (req, res) => {
  try {
    const [results, sessions, rewards, resultCount, sessionCount] = await Promise.all([
      TaskResult.find({ nodeUserId: req.user._id }).sort({ completedAt: -1 }).limit(100).lean(),
      ParticipationSession.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(25).lean(),
      CreditTransaction.aggregate([{ $match: { userId: req.user._id, type: 'credit', status: 'completed', idempotencyKey: /^task-reward:/ } },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }]),
      TaskResult.countDocuments({ nodeUserId: req.user._id, success: true }),
      ParticipationSession.countDocuments({ userId: req.user._id }),
    ]);
    return res.json({ source: 'persisted', completedTasks: resultCount, participationSessions: sessionCount,
      earnedCredits: rewards[0]?.total ?? 0, rewardTransactions: rewards[0]?.count ?? 0,
      sessions: sessions.map(({ sessionId, status, startTime, endTime, creditsEarned, bandwidthUsedMB }) => ({ sessionId, status, startTime, endTime, creditsEarned, bandwidthUsedMB })),
      results: results.map(result => ({ taskId: result.taskId, serviceType: result.serviceType, targetUrl: result.targetUrl,
        evidence: summarizeResult({ _id: result.taskId }, result) })),
      historyLimit: 100, tunNote: 'Only stored TUN deltas are shown. Older records may not contain counters. No loss or throughput is inferred.' });
  } catch {
    return res.status(500).json({ message: 'Could not load stored node evidence' });
  }
};
