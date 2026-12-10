import express from 'express';
import mongoose from 'mongoose';
import { getIsRedisAvailable } from '../services/taskQueueService.js';
import { getIO } from '../services/socketService.js';
import { getCircuitBreakerState } from '../lib/mlCircuitBreaker.js';
import { buildInfrastructureStatus } from '../services/infrastructureStatusService.js';
import config from '../config/env.js';

const router = express.Router();

/**
 * GET /health/live — Liveness probe.
 * Returns 200 if the process is running and the Node.js event loop is responding.
 */
router.get('/live', (req, res) => {
  res.json({
    status: 'alive',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /health/ready — Readiness probe.
 * Distinguishes critical required dependencies (MongoDB, Socket.IO, valid config)
 * from optional components (Redis task queue, ML ranking service).
 * An optional ML service outage or Redis fallback does NOT cause a platform outage.
 */
router.get('/ready', async (req, res) => {
  const io = getIO();
  const cbState = getCircuitBreakerState();

  const requiredChecks = {
    mongodb: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    socketIo: io ? 'ready' : 'initializing',
    config: config.isProduction ? (config.jwt.secret.length >= 32 ? 'valid' : 'weak_secret') : 'valid_dev',
  };

  const topology = mongoose.connection.client?.topology?.description?.type;
  const transactionsAvailable = ['ReplicaSetWithPrimary', 'Sharded'].includes(topology);
  requiredChecks.transactions = transactionsAvailable ? 'available' : 'unavailable';

  const infra = await buildInfrastructureStatus({ refresh: false, includeDetails: false });

  // Optional dependency status
  const optionalChecks = {
    redis: infra.summary?.redisSingleInstance
      ? 'single_instance_in_memory'
      : (getIsRedisAvailable() ? 'connected' : 'fallback_in_memory'),
    mlService: config.enableMlAllocation
      ? (cbState.state === 'OPEN' ? 'circuit_open' : infra.summary.ml)
      : (config.enableMlShadowEvaluation ? 'shadow_mode' : 'disabled_analytical_default'),
    turn: infra.summary.turn,
    email: infra.summary.email,
    smtp: infra.summary.smtp,
  };

  // Critical readiness: MongoDB must be connected and config must have valid secret.
  // In production, replica-set transactions are required for financial consistency.
  const isMongoReady = requiredChecks.mongodb === 'connected';
  const isConfigValid = requiredChecks.config !== 'weak_secret';
  const isProductionTransactionReady = !config.isProduction || transactionsAvailable;
  const isStrictRedisSatisfied = infra.summary.redis !== 'unavailable';

  const isReady = isMongoReady && isConfigValid && isProductionTransactionReady && isStrictRedisSatisfied;
  const isDegraded = isReady && (
    !transactionsAvailable ||
    optionalChecks.redis === 'fallback_in_memory' ||
    optionalChecks.mlService !== 'healthy'
  );

  const statusCode = isReady ? 200 : 503;

  const combinedChecks = {
    ...requiredChecks,
    ...optionalChecks,
  };

  res.status(statusCode).json({
    status: isReady ? (isDegraded ? 'degraded' : 'ready') : 'not_ready',
    required: requiredChecks,
    optional: optionalChecks,
    integrations: infra.summary,
    checks: combinedChecks,
    ...(!transactionsAvailable && {
      limitation: 'Transaction-dependent task, settlement, payment and recovery operations are unavailable until MongoDB uses a replica set.',
    }),
    timestamp: new Date().toISOString(),
  });
});

export default router;
