import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import taskRoutes from '../routes/taskRoutes.js';
import nodeRoutes from '../routes/nodeRoutes.js';
import User from '../models/User.js';
import TestingTask from '../models/TestingTask.js';
import TaskResult from '../models/TaskResult.js';
import NodeDevice from '../models/NodeDevice.js';
import ParticipationSession from '../models/ParticipationSession.js';
import CreditTransaction from '../models/CreditTransaction.js';
import generateToken from '../utils/generateToken.js';
import { summarizeResult, percentile } from '../services/resultEvidenceService.js';
import { ensureRegionalUptimeMonitorEnabled } from '../services/regionalUptimeMonitorService.js';
import { ensureContentChangeMonitorEnabled } from '../services/contentChangeMonitorService.js';
import { ensureEcommerceMonitorEnabled } from '../services/ecommerceMonitorService.js';
import { ensureSslCertificateMonitorEnabled } from '../services/sslCertificateMonitorService.js';
import config from '../config/env.js';
import { storedTunEvidence } from '../services/taskSettlementService.js';

const app = express(); app.use(express.json()); app.use('/tasks', taskRoutes); app.use('/node', nodeRoutes);
let owner, other, node, task, result, token, otherToken, nodeToken;
beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const suffix = new mongoose.Types.ObjectId();
  [owner, other, node] = await User.create(['owner','other','node'].map(kind => ({ name: `Results ${kind}`, email: `p15_${kind}_${suffix}@test.io`, password: 'fixture', isVerified: true, status: 'active', role: kind === 'node' ? 'node_participant' : 'platform_client' })));
  token = generateToken(owner._id); otherToken = generateToken(other._id); nodeToken = generateToken(node._id);
  task = await TestingTask.create({ clientId: owner._id, targetUrl: 'https://example.com', targetRegion: 'Pakistan', serviceType: 'performance_testing', executionLimit: 3, estimatedCost: 12, status: 'settled' });
  result = await TaskResult.create({ taskId: task._id, clientId: owner._id, nodeId: new mongoose.Types.ObjectId(), nodeUserId: node._id, serviceType: task.serviceType, targetUrl: task.targetUrl,
    resultData: { schemaVersion: 2, executions: [122,89,110].map((latencyMs,index)=>({ execution:index+1,success:true,statusCode:200,latencyMs,responseSizeBytes:577,completedAt:'2026-10-12T08:00:00Z',tunForwarding:index===0?{bytesInDelta:1246,bytesOutDelta:5629,packetsInDelta:15,packetsOutDelta:11}:null })) } });
});
afterAll(async () => {
  if (owner) { await TaskResult.deleteMany({ taskId: task._id }); await TestingTask.deleteOne({_id:task._id}); await ParticipationSession.deleteMany({userId:node._id}); await CreditTransaction.deleteMany({userId:node._id}); await User.deleteMany({_id:{$in:[owner._id,other._id,node._id]}}); }
  await mongoose.disconnect();
});
describe('Phase 15A persisted results', () => {
  it('calculates mean/min/max and transferred bytes from actual execution rows',()=>{
    const evidence=summarizeResult(task,result);
    expect(evidence.metrics.averageLatencyMs).toBe(107);
    expect(evidence.metrics.minLatencyMs).toBe(89); expect(evidence.metrics.maxLatencyMs).toBe(122);
    expect(evidence.metrics.transferredBytes).toBe(1731); expect(evidence.metrics.averageTtfbMs).toBeNull();
    expect(evidence.tun.bytesInDelta).toBe(1246); expect(evidence.tun.samples).toBe(1);
  });
  it('does not turn model defaults or absent metrics into successful measurements',()=>{
    const evidence=summarizeResult(task,{success:true,statusCode:200,latencyMs:0,bandwidthUsedMB:0,resultData:{}});
    expect(evidence.quality).toBe('legacy_limited'); expect(evidence.httpStatus).toBeNull(); expect(evidence.metrics.averageLatencyMs).toBeNull(); expect(evidence.metrics.transferredBytes).toBeNull();
    expect(summarizeResult(task,null).hasResult).toBe(false);
  });
  it('does not treat successful task messages or failed-fetch placeholder zeros as measurements',()=>{
    expect(summarizeResult({status:'settled',resultSummary:{message:'Completed'}},result).error).toBeNull();
    const evidence=summarizeResult({status:'failed'},{success:false,publicFetch:{contractVersion:1,ttfbMs:0,totalTimeMs:0,responseSizeBytes:0},resultData:{error:'Failed'}});
    expect(evidence.metrics.averageLatencyMs).toBeNull(); expect(evidence.metrics.averageTtfbMs).toBeNull(); expect(evidence.metrics.transferredBytes).toBeNull();
  });
  it('preserves bounded real TUN deltas and rejects malformed counters',()=>{
    expect(storedTunEvidence(null)).toBeNull(); expect(storedTunEvidence({bytesInDelta:1246,packetsInDelta:15}).bytesOutDelta).toBeNull();
    expect(()=>storedTunEvidence({bytesInDelta:-1})).toThrow('Invalid TUN counter'); expect(()=>storedTunEvidence({packetsInDelta:1.5})).toThrow('Invalid TUN counter');
  });
  it('only labels documented physical tasks as historical, never live',()=>{
    expect(summarizeResult({_id:'6acbf47a2312fc6b5e37a2a5'},result).origin).toMatchObject({kind:'recorded_physical',live:false});
    expect(summarizeResult(task,result).origin.kind).toBe('persisted');
  });
  it('uses nearest rank p50/p95 and preserves missing measurements',()=>{
    expect(percentile([89,110,122],.95)).toBe(122); expect(percentile([89,110,122],.5)).toBe(110); expect(percentile([null,'',NaN],.95)).toBeNull();
  });
  it('requires authentication and a client role for the results hub',async()=>{
    expect((await request(app).get('/tasks/results')).status).toBe(401);
    expect((await request(app).get('/tasks/results').auth(nodeToken,{type:'bearer'})).status).toBe(403);
  });
  it('scopes counts, rows, filters and details to authorized records',async()=>{
    const response=await request(app).get('/tasks/results?service=performance_testing&region=Pakistan&limit=25').auth(token,{type:'bearer'});
    expect(response.status).toBe(200); expect(response.body.summary.total).toBe(1); expect(response.body.tasks[0].evidence.metrics.averageLatencyMs).toBe(107);
    expect((await request(app).get('/tasks/results').auth(otherToken,{type:'bearer'})).body.total).toBe(0);
    expect((await request(app).get(`/tasks/${task._id}`).auth(otherToken,{type:'bearer'})).status).toBe(403);
    expect((await request(app).get(`/tasks/${task._id}`).auth(token,{type:'bearer'})).body.evidence.metrics.transferredBytes).toBe(1731);
    expect((await request(app).get('/tasks/results?region=USA').auth(token,{type:'bearer'})).body.total).toBe(0);
  });
  it('distinguishes monitor probes from ordinary executor service types in filters',async()=>{
    const probe=await TestingTask.create({clientId:owner._id,targetUrl:'https://example.com/health',targetRegion:'Pakistan',serviceType:'performance_testing',executionLimit:1,estimatedCost:4,status:'failed',regionalUptimeMonitorId:new mongoose.Types.ObjectId()});
    try {
      const response=await request(app).get('/tasks/results?service=REGIONAL_UPTIME_MONITOR').auth(token,{type:'bearer'});
      expect(response.body.total).toBe(1);expect(response.body.tasks[0].task.displayServiceType).toBe('REGIONAL_UPTIME_MONITOR');
      expect(response.body.services).toContain('REGIONAL_UPTIME_MONITOR');
      expect((await request(app).get('/tasks/results?service=performance_testing').auth(token,{type:'bearer'})).body.total).toBe(1);
    } finally { await TestingTask.deleteOne({_id:probe._id}); }
  });
  it('exposes owned node history and actual reward ledger entries, without assuming missing TUN counters',async()=>{
    await CreditTransaction.create({userId:node._id,taskId:task._id,type:'credit',amount:2,status:'completed',description:'Task reward',idempotencyKey:`task-reward:${task._id}`});
    const response=await request(app).get('/node/evidence').auth(nodeToken,{type:'bearer'});
    expect(response.status).toBe(200); expect(response.body.earnedCredits).toBe(2); expect(response.body.completedTasks).toBe(1);
    expect(response.body.results[0].evidence.tun.packetsOutDelta).toBe(11);
    expect((await request(app).get('/node/evidence').auth(token,{type:'bearer'})).status).toBe(403);
  });
  it('keeps gated execution feature flags disabled by default and isolated from developer .env', async () => {
    expect(process.env.NODE_ENV).toBe('test');
    expect(config.nodeEnv).toBe('test');
    expect(config.publicDataFetchEnabled).toBe(false);
    expect(config.regionalUptimeMonitorEnabled).toBe(false);
    expect(config.contentChangeMonitorEnabled).toBe(false);
    expect(config.browserPageInspectEnabled).toBe(false);
    expect(config.ecommerceMonitorEnabled).toBe(false);
    expect(config.sslCertificateMonitorEnabled).toBe(false);
    expect(config.enableMlAllocation).toBe(false);
    expect(config.enableMlShadowEvaluation).toBe(false);
    expect(() => ensureRegionalUptimeMonitorEnabled()).toThrow();
    expect(() => ensureContentChangeMonitorEnabled()).toThrow();
    expect(() => ensureEcommerceMonitorEnabled()).toThrow();
    expect(() => ensureSslCertificateMonitorEnabled()).toThrow();

    vi.resetModules();
    const { default: reloadedConfig } = await import('../config/env.js');
    expect(reloadedConfig.publicDataFetchEnabled).toBe(false);
    expect(process.env.DEV_SKIP_OTP_VERIFICATION).toBe('false');

    // Individual tests can still explicitly opt-in to a feature flag via vi.stubEnv + module reload
    try {
      vi.stubEnv('PUBLIC_DATA_FETCH_ENABLED', 'true');
      vi.resetModules();
      const { default: enabledConfig } = await import('../config/env.js');
      expect(enabledConfig.publicDataFetchEnabled).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('does not present a default node score as measured reliability',async()=>{
    const device=await NodeDevice.create({userId:node._id,deviceName:'Evidence regression fixture',region:'Pakistan'});
    try {
      expect(device.reliabilityScore).toBe(100);
      const response=await request(app).get('/node/dashboard').auth(nodeToken,{type:'bearer'});
      expect(response.status).toBe(200);expect(response.body.reliabilityScore).toBeNull();expect(response.body.reliabilitySampleCount).toBe(0);
    } finally { await NodeDevice.deleteOne({_id:device._id}); }
  });
});
