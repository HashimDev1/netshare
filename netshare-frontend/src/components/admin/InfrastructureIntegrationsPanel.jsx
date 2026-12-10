import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import "./InfrastructureIntegrationsPanel.css";

const formatTimestamp = (value) => {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleTimeString();
};

const buildMetricsForItem = (item) => {
  const d = item.diagnostics || {};
  switch (item.id) {
    case "webrtc_turn":
      return [
        {
          label: "Provider",
          value: d.credentialMode && d.credentialMode !== "none"
            ? `${d.provider || "none"} (${d.credentialMode === "retrieved_api" ? "existing credential API" : (d.isTemporaryCredential ? `${d.credentialMode} · temporary` : d.credentialMode)})`
            : (d.provider || "none"),
        },
        { label: "Status", value: d.status || item.health || "—" },
        {
          label: "API Retrieval",
          value: !d.configured
            ? "Not configured"
            : (d.apiRetrievalVerified
              ? `Success (${d.retrievedRelayUrlsCount ?? 0} URLs · ${d.udpTurnUrls ?? 0} UDP / ${d.tcpTlsTurnUrls ?? 0} TCP+TLS)`
              : (d.lastApiRetrievalError ? "Failed" : "Pending")),
        },
        {
          label: "Relay Alloc / WebRTC",
          value: !d.configured
            ? "STUN / Direct P2P"
            : `${d.relayAllocationVerified ? "Allocated" : "Unverified"} · ${d.relayConnectivityVerified ? "DataChannel OK" : "Not verified"}`,
        },
        {
          label: "Observed paths",
          value: Array.isArray(d.observedConnectionTypes) && d.observedConnectionTypes.length > 0
            ? d.observedConnectionTypes.join(", ")
            : "None observed yet",
        },
        { label: "Last relay verified", value: formatTimestamp(d.lastRelayVerifiedAt || d.latestVerification?.checkedAt) },
      ];
    case "task_queue":
      return [
        {
          label: "Provider",
          value: d.singleInstanceMode
            ? "in-memory (single-instance)"
            : (d.connected && d.freeTierMode ? "redis-bullmq (free-tier)" : (d.provider || (d.connected ? "redis-bullmq" : "in-memory-queue"))),
        },
        {
          label: "Worker",
          value: d.workerRunning
            ? "Running"
            : (d.workerStandby ? "Standby (On-Demand)" : "Stopped"),
        },
        {
          label: "Jobs (P / A / F)",
          value: `${d.counts?.pending ?? 0} / ${d.counts?.active ?? 0} / ${d.counts?.failed ?? 0}`,
        },
        { label: "Last healthy check", value: formatTimestamp(d.lastHealthyCheckAt) },
      ];
    case "ml_allocation":
      return [
        { label: "Engine", value: d.lastRankingEngine || "analytical_js_fallback" },
        {
          label: "Model",
          value: d.probe?.modelLoaded
            ? `${d.probe.modelType || "Model"} (${d.probe.modelVersion || "loaded"})`
            : "Not loaded",
        },
        {
          label: "Latency / CB",
          value: `${d.probe?.latencyMs ?? d.lastInferenceLatencyMs ?? "—"} ms · ${d.breaker?.state || "CLOSED"}`,
        },
        { label: "Fallback reason", value: d.lastFallbackReason || "None (live ready)" },
      ];
    case "email_smtp":
      return [
        {
          label: "Provider",
          value: d.mode === "https_api"
            ? (d.provider === "brevo" ? "Brevo HTTPS API" : (d.provider === "resend" ? "Resend HTTPS API" : "HTTPS Email API"))
            : d.mode === "development_capture"
              ? "Dev Capture (Mailpit)"
              : (d.provider === "gmail"
                ? "Gmail SMTP (STARTTLS)"
                : (d.mode === "smtp_provider" ? "Authenticated SMTP" : "Disabled")),
        },
        {
          label: "Config / Availability",
          value: d.configured
            ? (d.available === false ? "Configured (Unavailable)" : "Configured (Available)")
            : (d.enabled ? "Incomplete Config" : "Disabled"),
        },
        {
          label: "Sender",
          value: d.from ? `${d.from} (${d.host || "smtp"}:${d.port || (d.mode === "https_api" ? 443 : 587)})` : "Not configured",
        },
        {
          label: "Provider Acceptance",
          value: d.providerAccepted
            ? `Provider accepted (${d.acceptedCount} submitted; inbox delivery unconfirmed)`
            : (d.lastVerificationOk === true ? "Credentials verified (No submissions yet)" : (d.lastVerificationOk === false ? "Verification failed" : "Unverified")),
        },
        { label: "Accepted / Failed", value: `${d.acceptedCount ?? 0} / ${d.failedCount ?? 0}` },
        { label: "Last test", value: formatTimestamp(d.lastVerifiedAt || d.lastAcceptedAt) },
      ];
    default:
      return [];
  }
};

const TEST_ACTIONS = {
  webrtc_turn: { endpoint: "/admin/infrastructure/test-turn", label: "Test TURN" },
  task_queue: { endpoint: "/admin/infrastructure/test-redis", label: "Test Redis" },
  ml_allocation: { endpoint: "/admin/infrastructure/test-ml", label: "Test ML" },
  email_smtp: { endpoint: "/admin/infrastructure/test-email", label: "Send Test Email" },
};

export default function InfrastructureIntegrationsPanel({
  isAdmin = false,
  items: externalItems = null,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(isAdmin && !externalItems);
  const [busyId, setBusyId] = useState("");
  const [feedback, setFeedback] = useState(null);

  const loadStatus = useCallback(async () => {
    if (!isAdmin) return;
    try {
      setLoading(true);
      const res = await axiosInstance.get("/admin/infrastructure");
      setData(res.data);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err.response?.data?.message || "Failed to load infrastructure status.",
      });
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || externalItems) return undefined;
    const timer = setTimeout(() => {
      void loadStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [isAdmin, externalItems, loadStatus]);

  const runTest = async (itemId) => {
    const action = TEST_ACTIONS[itemId];
    if (!action) return;
    setBusyId(itemId);
    setFeedback(null);
    try {
      const res = await axiosInstance.post(action.endpoint);
      setData(res.data);
      const v = res.data?.verification || {};
      const ok = v.ok === true || v.status === "relay_verified" || v.acceptedBySmtp === true;
      setFeedback({
        ok,
        text: ok
          ? `${action.label} succeeded.`
          : `${action.label} reported: ${v.error || v.status || "unavailable"}`,
      });
    } catch (err) {
      if (err.response?.data?.infrastructure) {
        setData(err.response.data);
      }
      setFeedback({
        ok: false,
        text: err.response?.data?.message || `${action.label} request failed.`,
      });
    } finally {
      setBusyId("");
    }
  };

  const items = externalItems || data?.infrastructure || [];

  return (
    <section className="infra-section" aria-label="Infrastructure and integrations">
      <div className="infra-header">
        <div>
          <h3>Infrastructure &amp; Integrations</h3>
          <p>
            Live health, readiness, and verification state across WebRTC TURN, Redis queue, ML ranking, and SMTP delivery.
          </p>
        </div>
        {isAdmin && (
          <div className="infra-toolbar">
            <button
              type="button"
              className="infra-action-btn"
              disabled={loading || Boolean(busyId)}
              onClick={() => void loadStatus()}
            >
              <RefreshCw size={14} />
              {loading ? "Refreshing..." : "Refresh status"}
            </button>
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`infra-feedback ${feedback.ok ? "ok" : "err"}`}
          role={feedback.ok ? "status" : "alert"}
        >
          {feedback.text}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="infra-feedback">Checking live infrastructure integrations...</div>
      ) : (
        <div className="infra-grid">
          {items.map((item) => {
            const metrics = buildMetricsForItem(item);
            const testAction = isAdmin ? TEST_ACTIONS[item.id] : null;
            const badgeTone = item.health || (item.status === "available" ? "healthy" : "degraded");

            return (
              <article className="infra-card" key={item.id}>
                <div>
                  <div className="infra-card-top">
                    <h4 className="infra-card-title">{item.name}</h4>
                    <span className={`infra-badge ${badgeTone}`}>{item.statusLabel}</span>
                  </div>
                  <p className="infra-detail" style={{ marginTop: 8 }}>{item.detail}</p>
                </div>

                {metrics.length > 0 && (
                  <div className="infra-kv-grid">
                    {metrics.map((m) => (
                      <div className="infra-kv" key={m.label}>
                        <span>{m.label}</span>
                        <strong>{m.value}</strong>
                      </div>
                    ))}
                  </div>
                )}

                {testAction && (
                  <div className="infra-card-actions">
                    <button
                      type="button"
                      className="infra-action-btn"
                      disabled={busyId === item.id || loading}
                      onClick={() => void runTest(item.id)}
                    >
                      {busyId === item.id ? "Testing..." : testAction.label}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
