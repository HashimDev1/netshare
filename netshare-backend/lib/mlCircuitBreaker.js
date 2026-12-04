import config from "../config/env.js";

/**
 * Minimal Circuit Breaker for ML Service invocations with failure-state tracking.
 *
 * States:
 *   - CLOSED: Normal operation. Requests flow to ML service.
 *   - OPEN: Tripped after failureThreshold consecutive failures. Requests fail fast (0ms bypass).
 *   - HALF_OPEN: Cooldown period elapsed. Allows 1 probe request to test service recovery.
 */
class MlCircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold || 3;
    this.cooldownPeriodMs = options.cooldownPeriodMs || 15000; // 15 seconds
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.lastFailureTime = null;
    this.lastSuccessTime = null;
    this.totalTrips = 0;
  }

  canAttempt() {
    if (this.state === "CLOSED") {
      return true;
    }
    if (this.state === "OPEN") {
      const now = Date.now();
      if (now - this.lastFailureTime >= this.cooldownPeriodMs) {
        this.state = "HALF_OPEN";
        return true;
      }
      return false;
    }
    // HALF_OPEN allows 1 probe attempt
    return true;
  }

  recordSuccess() {
    this.consecutiveFailures = 0;
    this.state = "CLOSED";
    this.lastSuccessTime = Date.now();
  }

  recordFailure(error) {
    this.consecutiveFailures += 1;
    this.lastFailureTime = Date.now();
    if (this.state === "CLOSED" && this.consecutiveFailures >= this.failureThreshold) {
      this.state = "OPEN";
      this.totalTrips += 1;
    } else if (this.state === "HALF_OPEN") {
      this.state = "OPEN";
      this.totalTrips += 1;
    }
  }

  reset() {
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.lastFailureTime = null;
    this.lastSuccessTime = null;
    this.totalTrips = 0;
  }

  getStatus() {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      lastFailureTime: this.lastFailureTime,
      lastSuccessTime: this.lastSuccessTime,
      totalTrips: this.totalTrips,
      failureThreshold: this.failureThreshold,
      cooldownPeriodMs: this.cooldownPeriodMs,
    };
  }
}

export const mlCircuitBreaker = new MlCircuitBreaker({
  failureThreshold: config.mlCircuitBreakerFailureThreshold,
  cooldownPeriodMs: config.mlCircuitBreakerCooldownMs,
});
export const getCircuitBreakerState = () => mlCircuitBreaker.getStatus();
export { MlCircuitBreaker };
export default mlCircuitBreaker;
