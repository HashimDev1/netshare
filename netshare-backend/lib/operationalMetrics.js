import { getCircuitBreakerState } from './mlCircuitBreaker.js';

class OperationalMetrics {
  constructor() {
    this.startedAt = new Date();
    this.reset();
  }

  reset() {
    this.socket = {
      connections: 0,
      disconnections: 0,
      disconnectionReasons: {},
      heartbeatsReceived: 0,
      heartbeatEvictions: 0,
      telemetryReceived: 0,
      telemetrySanitizedOrRejected: 0,
      monotonicCounterResets: 0,
    };
    this.webrtc = {
      offersReceived: 0,
      answersAccepted: 0,
      iceCandidatesAccepted: 0,
      signalingErrors: 0,
      signalingErrorsByCode: {},
    };
    this.tasks = {
      dispatched: 0,
      completed: 0,
      failed: 0,
      timeouts: 0,
      abandoned: 0,
    };
    this.api = {
      totalRequests: 0,
      statusCodes: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
      recentErrors: [], // bounded ring buffer (max 25)
    };
    this.transactions = {
      attempts: 0,
      retries: 0,
      conflicts: 0,
    };
  }

  // Socket
  recordConnection() {
    this.socket.connections += 1;
  }

  recordDisconnection(reason = 'unknown') {
    this.socket.disconnections += 1;
    this.socket.disconnectionReasons[reason] = (this.socket.disconnectionReasons[reason] || 0) + 1;
  }

  recordHeartbeat() {
    this.socket.heartbeatsReceived += 1;
  }

  recordHeartbeatEviction() {
    this.socket.heartbeatEvictions += 1;
  }

  recordTelemetry(isValid = true, sanitized = false) {
    this.socket.telemetryReceived += 1;
    if (!isValid || sanitized) {
      this.socket.telemetrySanitizedOrRejected += 1;
    }
  }

  recordMonotonicCounterReset() {
    this.socket.monotonicCounterResets += 1;
  }

  // WebRTC Signaling
  recordSignalingOffer() {
    this.webrtc.offersReceived += 1;
  }

  recordSignalingAnswer() {
    this.webrtc.answersAccepted += 1;
  }

  recordSignalingIceCandidate() {
    this.webrtc.iceCandidatesAccepted += 1;
  }

  recordSignalingError(code = 'UNKNOWN') {
    this.webrtc.signalingErrors += 1;
    this.webrtc.signalingErrorsByCode[code] = (this.webrtc.signalingErrorsByCode[code] || 0) + 1;
  }

  // Tasks
  recordTaskDispatched() {
    this.tasks.dispatched += 1;
  }

  recordTaskCompleted(success = true) {
    if (success) {
      this.tasks.completed += 1;
    } else {
      this.tasks.failed += 1;
    }
  }

  recordTaskTimeout() {
    this.tasks.timeouts += 1;
  }

  recordTaskAbandoned() {
    this.tasks.abandoned += 1;
  }

  // API
  recordApiResponse(statusCode, method, path, errorMessage = null) {
    this.api.totalRequests += 1;
    const bucket = `${Math.floor(statusCode / 100)}xx`;
    if (this.api.statusCodes[bucket] !== undefined) {
      this.api.statusCodes[bucket] += 1;
    }

    if (statusCode >= 400 && errorMessage) {
      this.api.recentErrors.unshift({
        timestamp: new Date().toISOString(),
        statusCode,
        method,
        path,
        message: String(errorMessage).slice(0, 300),
      });
      if (this.api.recentErrors.length > 25) {
        this.api.recentErrors.pop();
      }
    }
  }

  // Transactions
  recordTransactionAttempt() {
    this.transactions.attempts += 1;
  }

  recordTransactionRetry() {
    this.transactions.retries += 1;
  }

  recordTransactionConflict() {
    this.transactions.conflicts += 1;
  }

  // Snapshot
  getMetricsSummary(options = {}) {
    const uptimeSeconds = Math.floor((Date.now() - this.startedAt.getTime()) / 1000);
    const cbState = getCircuitBreakerState();
    const dbReadyState = options.dbReadyState !== undefined ? options.dbReadyState : 1;
    const isDbConnected = dbReadyState === 1;

    let operationalStatus = 'HEALTHY';
    if (!isDbConnected) {
      operationalStatus = 'UNHEALTHY';
    } else if (cbState.state === 'OPEN') {
      operationalStatus = 'DEGRADED';
    }

    return {
      service: 'NetShare Control & Execution Plane',
      timestamp: new Date().toISOString(),
      uptimeSeconds,
      operationalStatus,
      database: {
        status: isDbConnected ? 'connected' : 'disconnected',
        readyState: dbReadyState,
      },
      circuitBreaker: {
        state: cbState.state,
        failureCount: cbState.consecutiveFailures ?? 0,
        consecutiveFailures: cbState.consecutiveFailures ?? 0,
        cooldownRemainingMs: cbState.lastFailureTime
          ? Math.max(0, (cbState.cooldownPeriodMs || 15000) - (Date.now() - cbState.lastFailureTime))
          : 0,
        failureThreshold: cbState.failureThreshold,
        cooldownPeriodMs: cbState.cooldownPeriodMs,
        totalTrips: cbState.totalTrips ?? 0,
        lastFailureTime: cbState.lastFailureTime,
        lastSuccessTime: cbState.lastSuccessTime,
      },
      socket: { ...this.socket },
      webrtc: { ...this.webrtc },
      tasks: { ...this.tasks },
      transactions: { ...this.transactions },
      api: {
        totalRequests: this.api.totalRequests,
        statusCodes: { ...this.api.statusCodes },
        recentErrorCount: this.api.recentErrors.length,
        recentErrors: [...this.api.recentErrors],
      },
    };
  }
}

export const operationalMetrics = new OperationalMetrics();
export default operationalMetrics;
