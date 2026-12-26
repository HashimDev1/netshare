import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { isCreditDeductionEnabled } from './services/walletService.js';
import config from './config/env.js';
import connectDB from './config/db.js';
import logger from './lib/logger.js';
import { registerShutdownHandlers } from './lib/shutdown.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { errorHandler, notFoundHandler } from './middleware/errorMiddleware.js';
import { rateLimiter, sanitizeInputs } from './middleware/securityMiddleware.js';
import { initSocketServer, getConnectedNodesList } from './services/socketService.js';
import { initTaskQueue } from './services/taskQueueService.js';
import { startTaskWorker } from './workers/taskWorker.js';

import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import nodeRoutes from './routes/nodeRoutes.js';
import walletRoutes from './routes/walletRoutes.js';
import taskRoutes from './routes/taskRoutes.js';
import regionalUptimeMonitorRoutes from './routes/regionalUptimeMonitorRoutes.js';
import contentChangeMonitorRoutes from './routes/contentChangeMonitorRoutes.js';
import ecommerceMonitorRoutes from './routes/ecommerceMonitorRoutes.js';
import websiteDataRoutes from './routes/websiteDataRoutes.js';
import linkRoutes from './routes/linkRoutes.js';
import sslCertificateMonitorRoutes from './routes/sslCertificateMonitorRoutes.js';
import monitorDecisionRoutes from './routes/monitorDecisionRoutes.js';
import sessionRoutes from './routes/sessionRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import marketplaceRoutes from './routes/marketplaceRoutes.js';
import paymentWebhookRoutes from './routes/paymentWebhookRoutes.js';
import healthRoutes from './routes/healthRoutes.js';
import intelligenceRoutes from './routes/intelligenceRoutes.js';
import { adminOperationsRoutes, disputeRoutes, notificationRoutes } from './routes/operationsRoutes.js';
import { startMonitoring } from './services/monitoringService.js';
import AnomalyAlert from './models/AnomalyAlert.js';
import Notification from './models/Notification.js';
import Dispute from './models/Dispute.js';
import TaskResult from './models/TaskResult.js';
import CreditTransaction from './models/CreditTransaction.js';
import TopUpRequest from './models/TopUpRequest.js';
import TopUpQuote from './models/TopUpQuote.js';
import WithdrawalRequest from './models/WithdrawalRequest.js';
import ScreenshotArtifact from './models/ScreenshotArtifact.js';
import RegionalUptimeMonitor from './models/RegionalUptimeMonitor.js';
import RegionalUptimeRun from './models/RegionalUptimeRun.js';
import ContentChangeMonitor from './models/ContentChangeMonitor.js';
import ContentChangeRun from './models/ContentChangeRun.js';
import EcommerceMonitor from './models/EcommerceMonitor.js';
import EcommerceObservation from './models/EcommerceObservation.js';
import SslCertificateMonitor from './models/SslCertificateMonitor.js';
import SslCertificateRun from './models/SslCertificateRun.js';
import RevokedToken from './models/RevokedToken.js';
import Cart from './models/Cart.js';
import MarketplaceOrder from './models/MarketplaceOrder.js';
import PaymentEvent from './models/PaymentEvent.js';
import ResearchProject from './models/ResearchProject.js';
import CrawlFrontierItem from './models/CrawlFrontierItem.js';
import MonitorDecision from './models/MonitorDecision.js';
import CollectedDocument from './models/CollectedDocument.js';
import DocumentArtifact from './models/DocumentArtifact.js';
import CollectionApproval from './models/CollectionApproval.js';
import AgentSession from './models/AgentSession.js';
import ExportArtifact from './models/ExportArtifact.js';
import { startTaskRecovery } from './services/taskRecoveryService.js';
import { startScreenshotArtifactCleanup } from './services/screenshotArtifactService.js';
import { startRegionalUptimeScheduler } from './services/regionalUptimeScheduler.js';
import { startContentChangeScheduler } from './services/contentChangeMonitorScheduler.js';
import { startEcommerceMonitorScheduler } from './services/ecommerceMonitorScheduler.js';
import { startSslCertificateScheduler } from './services/sslCertificateScheduler.js';
import { startIntelligenceScheduler } from './services/intelligenceScheduler.js';
import { ensureIdentityIndexes } from './services/identityService.js';
import { ensureFinancialIndexes, ensureScreenshotArtifactIndexes } from './services/indexMigrationService.js';

// Connect to MongoDB
await connectDB();
await ensureIdentityIndexes();
await ensureFinancialIndexes();
await ensureScreenshotArtifactIndexes();
// Do not serve writes before the deduplication/ownership indexes are ready.
await Promise.all([AnomalyAlert.init(), Notification.init(), Dispute.init(), TaskResult.init(),
  CreditTransaction.init(), TopUpRequest.init(), TopUpQuote.init(), WithdrawalRequest.init()]);
await Promise.all([RegionalUptimeMonitor.init(), RegionalUptimeRun.init()]);
await Promise.all([ContentChangeMonitor.init(), ContentChangeRun.init()]);
await Promise.all([EcommerceMonitor.init(), EcommerceObservation.init(), MonitorDecision.init()]);
await Promise.all([SslCertificateMonitor.init(), SslCertificateRun.init()]);
await Promise.all([ScreenshotArtifact.init(), RevokedToken.init(), Cart.init(), MarketplaceOrder.init(), PaymentEvent.init()]);
await Promise.all([
  ResearchProject.init(),
  CrawlFrontierItem.init(),
  CollectedDocument.syncIndexes(),
  DocumentArtifact.init(),
  CollectionApproval.init(),
  AgentSession.init(),
  ExportArtifact.init(),
]);

const app = express();
app.set('trust proxy', config.expressTrustProxy);
const httpServer = http.createServer(app);

// ─── Security & Parsing Middleware ─────────────────────────────────────────────

// Request correlation ID (first, so all middleware can use it)
app.use(requestIdMiddleware);

// Helmet security headers
app.use(helmet({
  contentSecurityPolicy: false, // Disabled for API-only server; frontend served separately
  crossOriginEmbedderPolicy: false,
  // Enforce same-origin in production; permit cross-origin in development only for local preview/testing
  crossOriginResourcePolicy: config.isProduction ? { policy: 'same-origin' } : { policy: 'cross-origin' },
}));

// CORS — configured origins, not wildcard
const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, server-to-server)
    if (!origin) return callback(null, true);
    if (config.corsOrigins.includes(origin)) {
      return callback(null, true);
    }
    // Allow any localhost/127.0.0.1 development port (e.g. Flutter Web, React dev, etc.) in non-production
    if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return callback(null, true);
    }
    logger.warn({ origin }, 'CORS: rejected request from unknown origin');
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'X-NetShare-Artifact-Grant', 'Idempotency-Key'],
};
app.use(cors(corsOptions));

// Mount Safepay webhook route with express.raw() BEFORE express.json() and sanitizeInputs
// so cryptographic HMAC-SHA512 verification receives the exact untouched raw request Buffer.
app.use('/api/payments', express.raw({ type: 'application/json', limit: '2mb' }), rateLimiter, paymentWebhookRoutes);

app.use(express.json({ limit: '10mb' }));
app.use(rateLimiter);
app.use(sanitizeInputs);

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (req.originalUrl.startsWith('/health/')) return; // Don't log health checks
    logger.info({
      requestId: req.requestId,
      method: req.method,
      url: req.originalUrl,
      status: res.statusCode,
      duration,
      userId: req.user?._id?.toString(),
    }, `${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms`);
  });
  next();
});

// ─── Health / System Endpoints ─────────────────────────────────────────────────

app.use('/health', healthRoutes);

// Legacy health endpoint (backward compatibility)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    executionPlane: {
      socketServer: 'active',
      connectedNodesCount: getConnectedNodesList().length,
    },
  });
});

app.get('/', (req, res) => {
  res.json({
    message: 'NetShare Distributed Real-Time Backend API is running',
    status: 'OK',
    plane: 'Hybrid Control & Real-Time Execution Plane',
  });
});

// ─── API Routes ────────────────────────────────────────────────────────────────

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/node', nodeRoutes);
app.use('/api/nodes', nodeRoutes); // Legacy compatibility alias
app.use('/api/wallet', walletRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/uptime-monitors', regionalUptimeMonitorRoutes);
app.use('/api/content-change-monitors', contentChangeMonitorRoutes);
app.use('/api/ecommerce-monitors', ecommerceMonitorRoutes);
app.use('/api/website-data', websiteDataRoutes);
app.use('/api/links', linkRoutes);
app.use('/api/ssl-monitors', sslCertificateMonitorRoutes);
app.use('/api/monitor-decisions', monitorDecisionRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/marketplace', marketplaceRoutes);
app.use('/api/admin', adminOperationsRoutes);
app.use('/api/disputes', disputeRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/intelligence', intelligenceRoutes);

// ─── Error Handling ────────────────────────────────────────────────────────────

app.use(notFoundHandler);
app.use(errorHandler);

// ─── Socket.IO ─────────────────────────────────────────────────────────────────

const io = await initSocketServer(httpServer);

// ─── Task Queue & Worker ───────────────────────────────────────────────────────

(async () => {
  await initTaskQueue();
  startTaskWorker();
  startRegionalUptimeScheduler();
  startContentChangeScheduler();
  startEcommerceMonitorScheduler();
  startSslCertificateScheduler();
  if (config.intelligenceEnabled) {
    startIntelligenceScheduler(config.intelligenceSchedulerIntervalMs);
  }
  if (config.nodeEnv !== 'test') {
    startTaskRecovery();
    startScreenshotArtifactCleanup();
  }
})();

// ─── Start Server ──────────────────────────────────────────────────────────────

if (config.nodeEnv !== 'test') {
  httpServer.listen(config.port, '0.0.0.0', () => {
    logger.info({
      port: config.port,
      host: '0.0.0.0',
      env: config.nodeEnv,
      mongo: config.mongoUri.replace(/\/\/.*@/, '//***@'),
    }, `[NetShare] Server running on http://0.0.0.0:${config.port}`);
    if (!isCreditDeductionEnabled()) {
      logger.warn('Credit deduction is off: services are free. Set CREDIT_DEDUCTION_ENABLED=true to charge.');
    }
  });
}

// ─── Graceful Shutdown ─────────────────────────────────────────────────────────

registerShutdownHandlers(httpServer, io);
if (config.nodeEnv !== 'test') startMonitoring();

export { app, httpServer, io };
