import {
  QUALITY_DEFINITIONS,
  buildClientResearchDataset,
  maskNodeRef,
} from './clientResearchDataService.js';

export { QUALITY_DEFINITIONS, maskNodeRef };

const resolveSettlementFromStatus = (status) => {
  if (status === 'completed' || status === 'settled') return 'settled';
  if (['failed', 'cancelled', 'expired'].includes(status)) return 'released_or_refunded';
  return 'reserved';
};

export const buildProjectEvidence = async ({
  projectId,
  clientId,
  includeClientMonitors = true,
  limit = 200,
}) => {
  const dataset = await buildClientResearchDataset({
    projectId,
    clientId,
    includeClientMonitors,
    limit,
  });

  const formattedTasks = (dataset.projectTasks || []).map(t => ({
    taskId: String(t._id),
    service: t.serviceType,
    status: t.status,
    nodeRef: maskNodeRef(t.assignedNodeId),
    region: t.targetRegion || null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    estimatedCost: t.estimatedCost ?? 0,
    settlement: resolveSettlementFromStatus(t.status),
  }));

  return {
    clientId: dataset.clientId,
    projectId: dataset.projectId,
    generatedAt: dataset.generatedAt,
    evidence: dataset.evidence,
    products: dataset.products,
    uptimeSummaries: dataset.uptimeSummaries,
    performanceSummaries: dataset.performanceSummaries || [],
    accessibilityAudits: dataset.accessibilityAudits || [],
    localizationAudits: dataset.localizationAudits || [],
    tasks: formattedTasks,
    qualityDefinitions: QUALITY_DEFINITIONS,
    counts: dataset.counts,
  };
};

export const deriveResearchRunState = ({ project, session, approvals = [], tasks = [], docs = [] } = {}) => {
  if (project?.status === 'cancelled' || session?.runStatus === 'cancelled') {
    return {
      state: 'cancelled',
      label: 'Cancelled',
      detail: 'Research project or agent run was cancelled.',
    };
  }
  if (session?.runStatus === 'running') {
    return {
      state: 'analyzing',
      label: 'Analyzing findings',
      detail: 'AI Research Agent is analyzing stored client data without dispatching Android nodes.',
    };
  }
  if (Array.isArray(approvals) && approvals.some(a => a?.status === 'pending')) {
    return {
      state: 'awaiting_approval',
      label: 'Waiting for authorization',
      detail: 'Paid Android node action requires client decision within the 3-minute gate.',
    };
  }
  if (Array.isArray(tasks) && tasks.some(t => t?.status === 'pending')) {
    return {
      state: 'queued',
      label: 'Waiting for eligible nodes',
      detail: 'Approved tasks are queued for eligible residential Android node allocation.',
    };
  }
  if (Array.isArray(tasks) && tasks.some(t => t?.status === 'assigned' || t?.status === 'running')) {
    return {
      state: 'running',
      label: 'Executing service',
      detail: 'Residential Android nodes are actively executing approved collection tasks.',
    };
  }
  if (project?.status === 'collecting' || session?.runStatus === 'collecting') {
    return {
      state: 'collecting',
      label: 'Collecting evidence',
      detail: 'Distributed evidence collection is underway.',
    };
  }
  if (project?.status === 'failed') {
    const partial = Array.isArray(docs) && docs.length > 0;
    return partial
      ? {
          state: 'partially_completed',
          label: 'Partially Completed',
          detail: `${docs.length} document(s) collected before failure occurred.`,
        }
      : {
          state: 'failed',
          label: 'Failed',
          detail: 'Research collection failed with no collected evidence.',
        };
  }

  const sortedApprovals = Array.isArray(approvals)
    ? [...approvals].sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime())
    : [];
  if (sortedApprovals[0]?.status === 'expired' && (!Array.isArray(docs) || docs.length === 0)) {
    return {
      state: 'expired',
      label: 'Approval Expired',
      detail: 'Collection approval expired after 3 minutes with no collected documents.',
    };
  }

  const assistantMsgs = Array.isArray(session?.messages)
    ? [...session.messages].reverse().filter(m => m?.role === 'assistant')
    : [];
  const newestAssistant = assistantMsgs[0] || null;
  if (newestAssistant?.structuredAnalysis?.executiveSummary) {
    const hasFailedTask = Array.isArray(tasks) && tasks.some(t => t?.status === 'failed');
    return hasFailedTask
      ? {
          state: 'partially_completed',
          label: 'Partially Completed',
          detail: 'Research report generated, though one or more node tasks failed.',
        }
      : {
          state: 'completed',
          label: 'Completed',
          detail: 'Evidence collected and structured research report generated.',
        };
  }

  if (Array.isArray(docs) && docs.length > 0) {
    return {
      state: 'collecting',
      label: 'Collecting evidence',
      detail: 'Evidence collected — ask the agent to analyze or generate a report.',
    };
  }

  if (Array.isArray(session?.researchPlan) && session.researchPlan.length > 0) {
    return {
      state: 'planning',
      label: 'Research plan created',
      detail: 'Plan ready — awaiting approval to collect.',
    };
  }

  return {
    state: 'created',
    label: 'Created',
    detail: 'Research workspace initialized.',
  };
};
