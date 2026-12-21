import { beforeEach, describe, expect, it, vi } from 'vitest';

const emitUserEvent = vi.hoisted(() => vi.fn(() => true));
vi.mock('../services/notificationService.js', () => ({ emitUserEvent }));

import { emitMonitorActivity, emitMonitorUpdated, monitorOfTask } from '../services/monitorLiveEvents.js';

describe('monitor live events', () => {
  beforeEach(() => emitUserEvent.mockClear());

  it.each([
    ['uptime', 'regionalUptimeMonitorId'],
    ['content_change', 'contentChangeMonitorId'],
    ['ecommerce', 'ecommerceMonitorId'],
    ['ssl', 'sslCertificateMonitorId'],
  ])('sends %s activity and results to the owner only', (kind, field) => {
    const task = { clientId: 'client-1', [field]: 'mon-1', executionSource: 'cloud' };
    emitMonitorActivity(task, 'running');
    emitMonitorUpdated(task);
    expect(emitUserEvent.mock.calls).toEqual([
      ['client-1', 'monitor:activity', { kind, monitorId: 'mon-1', phase: 'running', source: 'cloud' }],
      ['client-1', 'monitor:updated', { kind, monitorId: 'mon-1' }],
    ]);
  });

  it('stays silent for a task that belongs to no monitor', () => {
    expect(monitorOfTask({ clientId: 'client-1' })).toBeNull();
    expect(emitMonitorActivity({ clientId: 'client-1' }, 'running')).toBe(false);
    expect(emitMonitorUpdated({ clientId: 'client-1' })).toBe(false);
    expect(emitUserEvent).not.toHaveBeenCalled();
  });
});
