import mongoose from 'mongoose';

const citationSchema = new mongoose.Schema(
  {
    _id: false,
    documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'CollectedDocument', default: null },
    url: { type: String, required: true, maxlength: 2048 },
    title: { type: String, default: '', maxlength: 512 },
    collectedAt: { type: String, default: '' },
    section: { type: String, default: '', maxlength: 300 },
    excerpt: { type: String, default: '', maxlength: 1000 },
  }
);

const messageToolCallSchema = new mongoose.Schema(
  {
    _id: false,
    toolName: { type: String, required: true },
    argsSummary: { type: String, default: '', maxlength: 500 },
    status: { type: String, enum: ['completed', 'awaiting_approval', 'blocked', 'failed'], default: 'completed' },
    durationMs: { type: Number, default: 0 },
    resultSummary: { type: String, default: '', maxlength: 800 },
  }
);

const activityPhaseSchema = new mongoose.Schema(
  {
    _id: false,
    phase: { type: String, required: true },
    label: { type: String, default: '' },
    detail: { type: String, default: '', maxlength: 600 },
    status: { type: String, enum: ['running', 'completed', 'awaiting_approval', 'failed', 'cancelled'], default: 'completed' },
    toolName: { type: String, default: '' },
    timestamp: { type: Date, default: Date.now },
  }
);

const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ['user', 'assistant', 'system'], required: true },
    content: { type: String, required: true, maxlength: 40000 },
    structuredEvidence: {
      _id: false,
      facts: {
        type: [
          {
            _id: false,
            statement: String,
            citationUrl: String,
            pageTitle: String,
            collectionDate: String,
            section: String,
            excerpt: String,
          },
        ],
        default: [],
      },
      interpretations: { type: [String], default: [] },
      recommendations: { type: [String], default: [] },
      disagreements: { type: [String], default: [] },
      missingEvidence: { type: [String], default: [] },
    },
    structuredAnalysis: {
      _id: false,
      executiveSummary: { type: String, default: '' },
      researchObjective: { type: mongoose.Schema.Types.Mixed, default: null },
      sourcesCollected: { type: [mongoose.Schema.Types.Mixed], default: [] },
      keyFindings: { type: [mongoose.Schema.Types.Mixed], default: [] },
      comparisonTable: { type: mongoose.Schema.Types.Mixed, default: null },
      disagreements: { type: [String], default: [] },
      numericMetrics: { type: mongoose.Schema.Types.Mixed, default: null },
      charts: { type: [mongoose.Schema.Types.Mixed], default: [] },
      crossServiceSignals: { type: mongoose.Schema.Types.Mixed, default: null },
      recommendations: { type: [String], default: [] },
      generatedExports: { type: [mongoose.Schema.Types.Mixed], default: [] },
      clarifyingQuestions: { type: [String], default: [] },
      coverageScore: { type: Number, default: null },
      limitations: { type: [String], default: [] },
      suggestedActions: { type: [mongoose.Schema.Types.Mixed], default: [] },
      intentAnalysis: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    toolCalls: { type: [messageToolCallSchema], default: [] },
    activityPhases: { type: [activityPhaseSchema], default: [] },
    citations: { type: [citationSchema], default: [] },
    providerMode: { type: String, default: 'local_deterministic' },
    modelUsed: { type: String, default: 'netshare-local-evidence-v1' },
    fallbackReason: { type: String, default: null },
    stoppedEarly: { type: Boolean, default: false },
    stopReason: { type: String, default: null },
    usage: {
      _id: false,
      requests: { type: Number, default: 0 },
      promptTokens: { type: Number, default: 0 },
      completionTokens: { type: Number, default: 0 },
      estimatedCostUsd: { type: Number, default: 0 },
    },
    approvalIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'CollectionApproval', default: [] },
    pendingApprovals: { type: [mongoose.Schema.Types.Mixed], default: [] },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const agentSessionSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ResearchProject',
      default: null,
      index: true,
    },
    scope: {
      type: String,
      enum: ['project', 'global'],
      default: 'project',
      index: true,
    },
    importedProjectIds: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: 'ResearchProject',
      default: [],
      index: true,
    },
    archivedAt: {
      type: Date,
      default: null,
      index: true,
    },
    clientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      default: 'Research Agent Session',
      maxlength: 200,
    },
    objective: {
      type: String,
      default: '',
      maxlength: 2500,
    },
    runStatus: {
      type: String,
      enum: ['idle', 'running', 'collecting', 'awaiting_approval', 'cancelled', 'completed', 'failed'],
      default: 'idle',
      index: true,
    },
    activeRunId: {
      type: String,
      default: '',
      maxlength: 100,
    },
    cancelRequested: {
      type: Boolean,
      default: false,
    },
    liveActivity: {
      type: [activityPhaseSchema],
      default: [],
    },
    attachedResult: {
      _id: false,
      serviceType: { type: String, default: '' },
      targetId: { type: String, default: '' },
      label: { type: String, default: '', maxlength: 200 },
    },
    preferredProvider: {
      type: String,
      default: 'auto',
      maxlength: 40,
    },
    preferredModel: {
      type: String,
      default: 'auto',
      maxlength: 120,
    },
    pendingResume: {
      _id: false,
      approvalId: { type: mongoose.Schema.Types.ObjectId, ref: 'CollectionApproval', default: null },
      approvalIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'CollectionApproval', default: [] },
      actionType: { type: String, default: '' },
      toolName: { type: String, default: '' },
      question: { type: String, default: '', maxlength: 2500 },
      status: { type: String, enum: ['none', 'waiting_collection', 'resuming', 'completed', 'cancelled_by_client'], default: 'none' },
      createdAt: { type: Date, default: null },
    },
    researchPlan: {
      type: [
        {
          _id: false,
          stepNumber: Number,
          title: String,
          action: String,
          service: { type: String, default: '' },
          toolName: String,
          status: { type: String, enum: ['pending', 'awaiting_approval', 'completed', 'skipped', 'unavailable'], default: 'pending' },
          requiresApproval: { type: Boolean, default: false },
          estimatedCredits: { type: Number, default: 0 },
          approvalId: { type: mongoose.Schema.Types.ObjectId, ref: 'CollectionApproval', default: null },
          notes: { type: String, default: '' },
        },
      ],
      default: [],
    },
    workflowConfig: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    toolInvocations: {
      type: [
        {
          _id: false,
          toolName: String,
          argsSummary: String,
          allowed: Boolean,
          reason: String,
          executedAt: { type: Date, default: Date.now },
          durationMs: { type: Number, default: 0 },
          resultSummary: String,
        },
      ],
      default: [],
    },
    messages: {
      type: [messageSchema],
      default: [],
    },
    usageSummary: {
      totalCalls: { type: Number, default: 0 },
      externalAiCalls: { type: Number, default: 0 },
      localFallbackCalls: { type: Number, default: 0 },
      totalTokens: { type: Number, default: 0 },
      estimatedCostUsd: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

agentSessionSchema.index({ projectId: 1, updatedAt: -1 });
agentSessionSchema.index({ clientId: 1, updatedAt: -1 });

const AgentSession = mongoose.model('AgentSession', agentSessionSchema);
export default AgentSession;
