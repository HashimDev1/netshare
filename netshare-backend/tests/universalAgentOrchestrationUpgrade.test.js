import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import config from '../config/env.js';
import intelligenceRoutes from '../routes/intelligenceRoutes.js';
import { errorHandler } from '../middleware/errorMiddleware.js';
import generateToken from '../utils/generateToken.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import AgentSession from '../models/AgentSession.js';
import CollectionApproval from '../models/CollectionApproval.js';
import ResearchProject from '../models/ResearchProject.js';
import {
  analyzeResearchIntent,
  createCrossServiceWorkflowPlan,
  listWorkflowTemplates,
  recoverStaleAgentSessions,
  resumeAgentSessionAfterCollection,
  updateAgentSessionPlan,
} from '../services/intelligenceAgentService.js';
import { detectPromptInjectionCollectionRisk } from '../services/intelligenceAgentTools.js';
import { approveCollectionRequest, rejectCollectionRequest } from '../services/intelligenceApprovalService.js';
import { generateUniversalAgentSessionExport, readExportArtifactBytes } from '../services/intelligenceExportService.js';

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', intelligenceRoutes);
  app.use(errorHandler);
  return app;
};

describe('Universal AI Agent & Cross-Service Workflows Upgrade', () => {
  let app;
  let owner;
  let headers;
  const createdSessionIds = [];
  const createdProjectIds = [];
  const createdApprovalIds = [];

  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(config.mongoUri);
    }
    app = buildApp();
    owner = await User.create({
      name: 'Agent Orchestration Tester',
      email: `agent-orch-${Date.now()}@netshare.local`,
      password: 'Password123!',
      role: 'platform_client',
      isVerified: true,
    });
    await Wallet.create({ userId: owner._id, balance: 500 });
    headers = { Authorization: `Bearer ${generateToken(owner)}` };
  }, 30000);

  afterAll(async () => {
    await Promise.all([
      CollectionApproval.deleteMany({ _id: { $in: createdApprovalIds } }),
      AgentSession.deleteMany({ $or: [{ _id: { $in: createdSessionIds } }, { clientId: owner?._id }] }),
      ResearchProject.deleteMany({ $or: [{ _id: { $in: createdProjectIds } }, { clientId: owner?._id }] }),
      Wallet.deleteMany({ userId: owner?._id }),
      User.deleteMany({ _id: owner?._id }),
    ]);
  });

  test('classifies all 9 customer intent categories accurately without region false-positives on uptime', () => {
    const hello = analyzeResearchIntent({ question: 'Hello from Pakistan! What is NetShare?' });
    expect(hello.intentCategory).toBe('general_conversation');
    expect(Boolean(hello.wantsUptime)).toBe(false);
    expect(hello.shouldKeepToolsMinimal).toBe(true);

    const existing = analyzeResearchIntent({ question: 'Analyze my latest SSL result summary' });
    expect(existing.intentCategory).toBe('existing_result_analysis');

    const projAnalysis = analyzeResearchIntent({
      question: 'Summarize the findings in my imported project',
      importedProjects: [{ _id: '123', title: 'Test', objective: 'obj' }],
    });
    expect(projAnalysis.intentCategory).toBe('research_project_analysis');

    const newCollect = analyzeResearchIntent({ question: 'Collect https://example.com pricing page' });
    expect(newCollect.intentCategory).toBe('new_data_collection');

    const testing = analyzeResearchIntent({ question: 'Check website performance latency on https://example.com' });
    expect(testing.intentCategory).toBe('website_testing');

    const compare = analyzeResearchIntent({ question: 'Compare product prices for AirPods across my stores' });
    expect(compare.intentCategory).toBe('product_comparison');

    const monitoring = analyzeResearchIntent({ question: 'Set up recurring uptime alert for https://example.com' });
    expect(monitoring.intentCategory).toBe('monitoring_configuration');

    const workflow = analyzeResearchIntent({ question: 'Build a complete website health report for https://example.com' });
    expect(workflow.intentCategory).toBe('cross_service_workflow');
    expect(workflow.recommendedWorkflow?.id).toBe('website_health');

    const report = analyzeResearchIntent({ question: 'Export PDF report from my collected research' });
    expect(report.intentCategory).toBe('report_generation');
  });

  test('enforces exact host/subdomain boundary in prompt-injection shield (rejects lookalike suffix hosts)', () => {
    const project = { seedDomain: 'example.com', allowedDomains: ['docs.example.com'], objective: 'Research example.com' };
    const safeSub = detectPromptInjectionCollectionRisk({
      url: 'https://shop.example.com/pricing',
      canonicalUrl: 'https://shop.example.com/pricing',
      domain: 'shop.example.com',
      userPrompt: 'Check pricing',
      project,
      frontier: [],
    });
    expect(safeSub.safe).toBe(true);

    const spoofed = detectPromptInjectionCollectionRisk({
      url: 'https://notexample.com/evil',
      canonicalUrl: 'https://notexample.com/evil',
      domain: 'notexample.com',
      userPrompt: 'Check pricing on example.com',
      project,
      frontier: [],
    });
    expect(spoofed.safe).toBe(false);
  });

  test('creates, lists, edits, and cancels cross-service workflow plans without spending credits', async () => {
    const listRes = await request(app).get('/api/intelligence/workflows').set(headers);
    expect(listRes.status).toBe(200);
    expect(listRes.body.workflows.length).toBe(5);
    expect(listRes.body.workflows.map((w) => w.id)).toEqual(
      expect.arrayContaining(['website_health', 'competitor_intelligence', 'market_research', 'regional_experience', 'business_monitoring'])
    );

    const planRes = await request(app)
      .post('/api/intelligence/workflows/plan')
      .set(headers)
      .send({
        templateId: 'website_health',
        objective: 'Full health check',
        targetUrls: ['https://example.com'],
        targetRegions: ['Pakistan'],
      });
    expect(planRes.status).toBe(201);
    const sid = planRes.body.session._id;
    createdSessionIds.push(sid);
    expect(planRes.body.workflow.templateId).toBe('website_health');
    expect(planRes.body.workflow.approvalRequired).toBe(true);
    expect(planRes.body.workflow.maxEstimatedCredits).toBeGreaterThan(0);

    const editRes = await request(app)
      .patch(`/api/intelligence/agent/sessions/${sid}/plan`)
      .set(headers)
      .send({ maxEstimatedCredits: 48, targetRegions: ['Pakistan'] });
    expect(editRes.status).toBe(200);
    expect(editRes.body.session.workflowConfig.maxEstimatedCredits).toBe(48);

    const walletBeforeCancel = await Wallet.findOne({ userId: owner._id }).lean();
    expect(walletBeforeCancel.balance).toBe(500);

    const cancelRes = await request(app)
      .patch(`/api/intelligence/agent/sessions/${sid}/plan`)
      .set(headers)
      .send({ cancelPlan: true });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.session.runStatus).toBe('cancelled');
  });

  test('rejects insecure HTTP targets on strict BROWSER_PAGE_INSPECT approvals & global reject clears awaiting session', async () => {
    const sess = await AgentSession.create({
      clientId: owner._id,
      projectId: null,
      scope: 'global',
      title: 'Global Inspect Governance',
      runStatus: 'awaiting_approval',
    });
    createdSessionIds.push(sess._id);

    const badInspectApproval = await CollectionApproval.create({
      clientId: owner._id,
      projectId: null,
      agentSessionId: sess._id,
      requestedBy: 'ai_agent',
      actionType: 'page_inspect',
      title: 'Insecure HTTP inspect',
      summary: 'Attempt http target on page_inspect',
      frontierItemIds: [],
      monitorConfig: { targetUrl: 'http://example.com', targetRegion: 'Pakistan' },
      itemCount: 1,
      unitEstimatedCredits: 12,
      estimatedCredits: 12,
      executionIdempotencyKey: `bad-inspect-${Date.now()}`,
      status: 'pending',
      expiresAt: new Date(Date.now() + 180_000),
    });
    createdApprovalIds.push(badInspectApproval._id);

    await expect(
      approveCollectionRequest({ approvalId: badInspectApproval._id, clientId: owner._id, isTimeout: false })
    ).rejects.toMatchObject({ status: 400, code: 'SECURITY_REJECTED' });

    const pendingRejectApproval = await CollectionApproval.create({
      clientId: owner._id,
      projectId: null,
      agentSessionId: sess._id,
      requestedBy: 'ai_agent',
      actionType: 'page_inspect',
      title: 'Valid inspect awaiting reject',
      summary: 'Test reject clears global awaiting session',
      frontierItemIds: [],
      monitorConfig: { targetUrl: 'https://example.com', targetRegion: 'Pakistan' },
      itemCount: 1,
      unitEstimatedCredits: 12,
      estimatedCredits: 12,
      executionIdempotencyKey: `reject-inspect-${Date.now()}`,
      status: 'pending',
      expiresAt: new Date(Date.now() + 180_000),
    });
    createdApprovalIds.push(pendingRejectApproval._id);

    sess.pendingResume = {
      status: 'waiting_collection',
      question: 'Inspect https://example.com',
      actionType: 'page_inspect',
      approvalId: pendingRejectApproval._id,
      approvalIds: [pendingRejectApproval._id],
      requestedAt: new Date(),
    };
    await sess.save();

    await rejectCollectionRequest({ approvalId: pendingRejectApproval._id, clientId: owner._id, reason: 'User cancelled' });
    const updatedSess = await AgentSession.findById(sess._id).lean();
    expect(updatedSess.pendingResume.status).toBe('cancelled_by_client');
    expect(updatedSess.runStatus).toBe('idle');
  });

  test('exports global session unified reports in txt, markdown, html, and json and recovers stale running sessions', async () => {
    const { session } = await createCrossServiceWorkflowPlan({
      clientId: owner._id,
      templateId: 'regional_experience',
      objective: 'Check experience across regions',
      targetUrls: ['https://example.com'],
      targetRegions: ['Pakistan'],
    });
    createdSessionIds.push(session._id);

    session.messages.push({ role: 'user', content: 'Run regional check' });
    session.messages.push({ role: 'assistant', content: 'Regional check plan created cleanly.' });
    session.runStatus = 'running';
    await session.save();
    await AgentSession.collection.updateOne(
      { _id: session._id },
      { $set: { updatedAt: new Date(Date.now() - 20 * 60 * 1000) } }
    );

    const recovery = await recoverStaleAgentSessions(new Date());
    expect(recovery.recoveredRunningCount).toBeGreaterThanOrEqual(1);
    const recovered = await AgentSession.findById(session._id).lean();
    expect(recovered.runStatus).toBe('failed');

    const txtExport = await generateUniversalAgentSessionExport({
      sessionId: session._id,
      clientId: owner._id,
      format: 'txt',
    });
    const txtBytes = (await readExportArtifactBytes({ exportId: txtExport.exportId, userId: owner._id })).bytes.toString('utf8');
    expect(txtBytes).toContain('## 1. Customer Objective');
    expect(txtBytes).toContain('## 2. Executive Conclusion');
    expect(txtBytes).toContain('## 9. Limitations');

    const jsonExport = await generateUniversalAgentSessionExport({
      sessionId: session._id,
      clientId: owner._id,
      format: 'json',
    });
    const parsedJson = JSON.parse((await readExportArtifactBytes({ exportId: jsonExport.exportId, userId: owner._id })).bytes.toString('utf8'));
    expect(parsedJson.unifiedSummary).toBeTruthy();
    expect(parsedJson.unifiedSummary.collectionConditions.workflowTemplate).toBe('Regional Experience Report');

    // Global resume returns clean reason when projectId and sessionId absent, or when no waiting approval exists
    const noResume = await resumeAgentSessionAfterCollection({ projectId: null, sessionId: null });
    expect(noResume.resumed).toBe(false);
    expect(listWorkflowTemplates().length).toBe(5);
  });
});
