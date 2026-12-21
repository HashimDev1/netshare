/**
 * Live events for the monitor pages.
 *
 *   monitor:activity  { kind, monitorId, phase: 'queued' | 'running', source }  a check moved forward
 *   monitor:updated   { kind, monitorId }                                       a result was stored
 *
 * Both go to the owner's own socket room only. Emitting never throws, so it can't affect a check.
 */
import { emitUserEvent } from './notificationService.js';

const MONITOR_FIELDS = Object.freeze([
  ['uptime', 'regionalUptimeMonitorId'],
  ['content_change', 'contentChangeMonitorId'],
  ['ecommerce', 'ecommerceMonitorId'],
  ['ssl', 'sslCertificateMonitorId'],
]);

/** The monitor a task belongs to, or null for a one-off task. */
export const monitorOfTask = (task) => {
  for (const [kind, field] of MONITOR_FIELDS) {
    if (task?.[field]) return { kind, monitorId: String(task[field]) };
  }
  return null;
};

export const emitMonitorActivity = (task, phase) => {
  const monitor = monitorOfTask(task);
  if (!monitor || !task.clientId) return false;
  return emitUserEvent(task.clientId, 'monitor:activity', { ...monitor, phase, source: task.executionSource || 'node' });
};

export const emitMonitorUpdated = (task) => {
  const monitor = monitorOfTask(task);
  if (!monitor || !task.clientId) return false;
  return emitUserEvent(task.clientId, 'monitor:updated', monitor);
};
