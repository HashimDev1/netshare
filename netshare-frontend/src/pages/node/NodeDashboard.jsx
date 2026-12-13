import NodeEvidencePanel from "./NodeEvidencePanel";
import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  Play,
  Square,
  Copy,
  Check,
  RefreshCw,
  Download,
} from "lucide-react";
import NodeLayout from "../../layouts/NodeLayout";
import AndroidDownloadModal from "../../components/common/AndroidDownloadModal";
import StatsCard from "../../components/common/StatsCard";
import StatusBadge from "../../components/common/StatusBadge";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import ErrorMessage from "../../components/common/ErrorMessage";
import {
  getNodeDashboard,
  startParticipation,
  stopParticipation,
  registerNode,
  getNodeApiKey,
  regenerateNodeApiKey,
  getNodeTelemetry,
} from "../../api/nodeApi";
import { useSocket } from "../../context/socketState";
import "./NodeDashboard.css";

function NodeDashboard() {
  const { socket, isConnected: isSocketConnected, liveTelemetry } = useSocket();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState("");
  const [needsRegistration, setNeedsRegistration] = useState(false);
  const [androidModalOpen, setAndroidModalOpen] = useState(false);

  // API Key state
  const [apiKey, setApiKey] = useState("");
  const [copiedKey, setCopiedKey] = useState(false);
  const [keyLoading, setKeyLoading] = useState(false);

  // Live Telemetry history for sparklines
  const [, setTelemetryHistory] = useState([]);

  const [registerForm, setRegisterForm] = useState({
    deviceName: "Primary Desktop Node",
    region: "US-East",
    bandwidthLimitMB: 4096,
    uploadSpeedCapMbps: 10,
    downloadSpeedCapMbps: 20,
  });

  const fetchData = async () => {
    try {
      setError("");
      const res = await getNodeDashboard();
      setData(res);
      setNeedsRegistration(false);
    } catch (err) {
      if (err.response?.status === 404) {
        setNeedsRegistration(true);
      } else {
        setError(err.response?.data?.message || "Failed to load dashboard data");
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchApiKey = async () => {
    try {
      setKeyLoading(true);
      const res = await getNodeApiKey();
      setApiKey(res.apiKey || "");
    } catch {
      // Non-blocking
    } finally {
      setKeyLoading(false);
    }
  };

  const fetchTelemetryHistory = async () => {
    try {
      const res = await getNodeTelemetry(20);
      if (res.telemetry) {
        setTelemetryHistory(res.telemetry);
      }
    } catch { /* Historical telemetry is optional. */ }
  };

  useEffect(() => {
    void Promise.resolve().then(() => { fetchData(); fetchApiKey(); fetchTelemetryHistory(); });
    const interval = setInterval(() => {
      fetchData();
      fetchTelemetryHistory();
    }, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const handleLiveUpdate = () => {
      void fetchData();
    };
    socket.on("node_status_change", handleLiveUpdate);
    socket.on("global_node_status", handleLiveUpdate);
    return () => {
      socket.off("node_status_change", handleLiveUpdate);
      socket.off("global_node_status", handleLiveUpdate);
    };
  }, [socket]);

  const handleToggleParticipation = async () => {
    if (!data) return;
    try {
      setActionLoading(true);
      if (data.status === "active") {
        await stopParticipation();
      } else {
        await startParticipation();
      }
      await fetchData();
    } catch (err) {
      setError(err.response?.data?.message || "Action failed");
    } finally {
      setActionLoading(false);
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    try {
      setActionLoading(true);
      setError("");
      await registerNode(registerForm);
      setNeedsRegistration(false);
      await fetchData();
      await fetchApiKey();
    } catch (err) {
      setError(err.response?.data?.message || "Registration failed");
    } finally {
      setActionLoading(false);
    }
  };

  const handleCopyApiKey = () => {
    if (!apiKey) return;
    navigator.clipboard.writeText(apiKey);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 2000);
  };

  const handleRegenerateKey = async () => {
    if (!window.confirm("Regenerating this API Key will disconnect any active node daemons. Continue?")) return;
    try {
      setKeyLoading(true);
      const res = await regenerateNodeApiKey();
      setApiKey(res.apiKey);
    } catch {
      setError("Failed to regenerate API Key");
    } finally {
      setKeyLoading(false);
    }
  };

  if (loading) {
    return (
      <NodeLayout>
        <LoadingSpinner text="Connecting to real-time node telemetry..." size="lg" />
      </NodeLayout>
    );
  }

  // If node is not yet registered for this user
  if (needsRegistration) {
    return (
      <NodeLayout>
        <div className="node-onboarding-card">
          <h2>Register Your Device Node</h2>
          <p>
            Connect your computer to the NetShare distributed network to start
            sharing bandwidth and earning reward credits.
          </p>

          {error && <ErrorMessage message={error} />}

          <form onSubmit={handleRegister} className="node-register-form">
            <div className="form-group">
              <label>Device Name</label>
              <input
                type="text"
                value={registerForm.deviceName}
                onChange={(e) =>
                  setRegisterForm({ ...registerForm, deviceName: e.target.value })
                }
                required
              />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>Operating Region</label>
                <select
                  value={registerForm.region}
                  onChange={(e) =>
                    setRegisterForm({ ...registerForm, region: e.target.value })
                  }
                >
                  <option value="US-East">US-East (North America)</option>
                  <option value="US-West">US-West (North America)</option>
                  <option value="EU-Central">EU-Central (Europe)</option>
                  <option value="AP-South">AP-South (Asia Pacific)</option>
                  <option value="Global">Global / Anywhere</option>
                </select>
              </div>

              <div className="form-group">
                <label>Daily Bandwidth Cap (MB)</label>
                <input
                  type="number"
                  min="500"
                  max="50000"
                  value={registerForm.bandwidthLimitMB}
                  onChange={(e) =>
                    setRegisterForm({
                      ...registerForm,
                      bandwidthLimitMB: Number(e.target.value),
                    })
                  }
                  required
                />
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>Upload Speed Cap (Mbps)</label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={registerForm.uploadSpeedCapMbps}
                  onChange={(e) =>
                    setRegisterForm({
                      ...registerForm,
                      uploadSpeedCapMbps: Number(e.target.value),
                    })
                  }
                  required
                />
              </div>

              <div className="form-group">
                <label>Download Speed Cap (Mbps)</label>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={registerForm.downloadSpeedCapMbps}
                  onChange={(e) =>
                    setRegisterForm({
                      ...registerForm,
                      downloadSpeedCapMbps: Number(e.target.value),
                    })
                  }
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              className="register-node-submit"
              disabled={actionLoading}
            >
              {actionLoading ? "Registering Device..." : "Register Device & Continue"}
            </button>
          </form>

          <div style={{ marginTop: "1.25rem", paddingTop: "1rem", borderTop: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "0.86rem", color: "#a1a1aa" }}>
              Participating from an Android phone? Install the mobile node app instead.
            </span>
            <button
              type="button"
              onClick={() => setAndroidModalOpen(true)}
              className="settings-link-btn"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", background: "transparent" }}
            >
              <Download size={14} /> Download Android App
            </button>
          </div>
        </div>
        <AndroidDownloadModal
          open={androidModalOpen}
          onClose={() => setAndroidModalOpen(false)}
        />
      </NodeLayout>
    );
  }

  if (!data) return <NodeLayout><ErrorMessage message={error || 'Stored node data is unavailable.'} onRetry={fetchData} /></NodeLayout>;

  const bandwidthUsed = data?.bandwidthUsed || 0;
  const bandwidthLimit = data?.bandwidthLimit || 2048;
  const bandwidthPercent = Math.min(
    100,
    Math.round((bandwidthUsed / bandwidthLimit) * 100)
  );

  const isActive = data?.status === "active";
  const myNodeId = data?.device?.id;
  const liveNodeMetrics = myNodeId && liveTelemetry[myNodeId] ? liveTelemetry[myNodeId] : null;

  return (
    <NodeLayout>
      <div className="node-dashboard-container">
        <NodeEvidencePanel />
        {error && <ErrorMessage message={error} onRetry={fetchData} />}

        {/* Real-time Execution Plane Indicator */}
        <div className="realtime-status-pill">
          <div className="status-pill-indicator">
            <span className={`pill-dot ${isSocketConnected ? "live" : "offline"}`} />
            <span className="pill-text">
              Real-Time Execution Plane: <strong>{isSocketConnected ? "CONNECTED" : "CONNECTING..."}</strong>
            </span>
          </div>
          <span className="pill-subtext">
            Node ID: <code className="code-font">{myNodeId?.substring(0, 10)}...</code>
          </span>
        </div>

        {/* Hero Control Banner */}
        <div className={`node-hero-banner ${isActive ? "active-glow" : ""}`}>
          <div className="hero-banner-info">
            <div className="hero-status-row">
              <StatusBadge status={data?.status || "inactive"} />
              <span className="hero-region-badge">
                {data?.device?.egressVerified && data?.device?.countryName && data.device.countryName !== "Unknown"
                  ? `${data.device.flag ? `${data.device.flag} ` : ""}${data.device.countryName} · Verified (${data.device.externalVpnDetected ? "VPN" : "Direct"})`
                  : data?.device?.verificationStatus === "verifying"
                    ? "Verifying region..."
                    : "Region Unverified"}
              </span>
              <span className={`live-heartbeat-badge ${isActive && isSocketConnected ? "live" : ""}`}>
                {isActive && isSocketConnected
                  ? "10s Heartbeat Live"
                  : isActive
                    ? "Heartbeat Connecting..."
                    : "Heartbeat Paused"}
              </span>
            </div>
            <h2>
              Node is {isActive ? "Active & Sharing" : "Idle & Inactive"}
            </h2>
            <p>
              {isActive
                ? "Your node is connected to the execution plane and ready to receive real distributed tasks."
                : "Start participation to contribute spare bandwidth and earn credits automatically."}
            </p>
          </div>

          <div className="hero-banner-actions">
            <button
              className={`participation-btn ${
                isActive ? "btn-stop" : "btn-start"
              }`}
              onClick={handleToggleParticipation}
              disabled={actionLoading}
            >
              {actionLoading ? (
                "Processing..."
              ) : isActive ? (
                <>
                  <Square size={16} /> Stop Sharing
                </>
              ) : (
                <>
                  <Play size={16} /> Start Sharing
                </>
              )}
            </button>

            <Link to="/node/participation" className="settings-link-btn">
              Configure Limits
            </Link>
            <button
              type="button"
              onClick={() => setAndroidModalOpen(true)}
              className="settings-link-btn"
              style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", background: "transparent" }}
            >
              <Download size={14} /> Download Android App
            </button>
          </div>
        </div>

        {/* Top Metric Cards */}
        <div className="node-metrics-grid">
          <StatsCard
            title="Participation Status"
            value={(data?.status || "inactive").toUpperCase()}
            subtitle={isActive ? "Ready for tasks" : "Sharing paused"}
            badge={isSocketConnected ? "Socket Live" : "Offline"}
            badgeType={isActive ? "success" : "neutral"}
            color={isActive ? "green" : "blue"}
          />

          <StatsCard
            title="Credits Earned Today"
            value={`${data?.creditsEarned || 0} Credits`}
            subtitle={`Balance: ${data?.walletBalance || 0} Credits`}
            badge="Dynamic Yield"
            badgeType="success"
            color="green"
          />

          <StatsCard
            title="Active Tasks"
            value={data?.activeTasks || 0}
            subtitle={`Max Capacity: ${data?.device?.maxConcurrentTasks || 1}`}
            badge="Live"
            badgeType={data?.activeTasks > 0 ? "warning" : "neutral"}
            color="amber"
          />

          <StatsCard
            title="Recorded task success"
            value={data.reliabilityScore == null ? 'Not measured' : `${data.reliabilityScore}%`}
            subtitle={(liveNodeMetrics?.latency ?? data.latencyMs) == null ? 'Latency: Not measured' : `Latency: ${liveNodeMetrics?.latency ?? data.latencyMs} ms`}
            badge={data.reliabilityScore == null ? 'Awaiting samples' : `${data.reliabilitySampleCount} task outcomes`}
            badgeType="neutral"
            color="purple"
          />
        </div>

        {/* Node Agent API Key & Daemon Integration Card */}
        <div className="node-card" style={{ marginBottom: "1.5rem" }}>
          <div className="node-card-header">
            <div className="header-title">
              <h3>Headless Node Agent Authentication</h3>
            </div>
            <button
              onClick={handleRegenerateKey}
              disabled={keyLoading}
              className="quota-tag"
              style={{ cursor: "pointer", background: "rgba(255,255,255,0.08)" }}
              title="Roll fresh API Key"
            >
              <RefreshCw size={12} className={keyLoading ? "animate-spin" : ""} /> Roll Key
            </button>
          </div>

          <p style={{ fontSize: "0.88rem", color: "#a2a6ab", marginBottom: "0.75rem" }}>
            Run the <code>netshare-agent</code> execution daemon on your PC, server, or Docker instance to execute real distributed bandwidth tasks.
          </p>

          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
            <input
              type="password"
              readOnly
              value={apiKey || "Generating node API key..."}
              style={{
                flex: 1,
                padding: "0.5rem 0.75rem",
                borderRadius: "6px",
                background: "rgba(0,0,0,0.3)",
                border: "1px solid rgba(255,255,255,0.1)",
                color: "#e2e8f0",
                fontFamily: "monospace",
                fontSize: "0.9rem",
              }}
            />
            <button
              onClick={handleCopyApiKey}
              className="participation-btn btn-start"
              style={{ padding: "0.5rem 1rem", fontSize: "0.85rem" }}
            >
              {copiedKey ? <Check size={14} /> : <Copy size={14} />} {copiedKey ? "Copied!" : "Copy Key"}
            </button>
          </div>

          <div style={{ marginTop: "0.75rem", fontSize: "0.8rem", color: "#777d84" }}>
            CLI: <code>node agent.js --key {apiKey ? `${apiKey.substring(0, 12)}...` : "YOUR_KEY"}</code>
          </div>
        </div>

        {/* Detailed Hardware & Bandwidth Tracking */}
        <div className="node-details-grid">
          {/* Bandwidth Usage Card */}
          <div className="node-card">
            <div className="node-card-header">
              <div className="header-title">
                <h3>Daily Bandwidth Quota</h3>
              </div>
              <span className="quota-tag">
                {bandwidthUsed} / {bandwidthLimit} MB
              </span>
            </div>

            <div className="bandwidth-progress-wrapper">
              <div className="progress-bar-track">
                <div
                  className="progress-bar-fill"
                  style={{ width: `${bandwidthPercent}%` }}
                ></div>
              </div>
              <div className="progress-labels">
                <span>{bandwidthPercent}% Consumed</span>
                <span>{Math.max(0, bandwidthLimit - bandwidthUsed)} MB Remaining</span>
              </div>
            </div>

            <div className="node-speed-row">
              <div className="speed-col">
                <div>
                  <span className="speed-label">Upload Cap</span>
                  <span className="speed-val">
                    {data?.uploadSpeedCap || 5} Mbps
                  </span>
                </div>
              </div>

              <div className="speed-col">
                <div>
                  <span className="speed-label">Download Cap</span>
                  <span className="speed-val">
                    {data?.downloadSpeedCap || 10} Mbps
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Active Session & Quick Actions */}
          <div className="node-card">
            <div className="node-card-header">
              <div className="header-title">
                <h3>Session Telemetry</h3>
              </div>
              <Link to="/node/session" className="card-link">
                View Live Session
              </Link>
            </div>

            {data?.currentSession ? (
              <div className="active-session-summary">
                <div className="session-data-row">
                  <span className="label">Session ID:</span>
                  <span className="val code-font">
                    {data.currentSession.sessionId}
                  </span>
                </div>
                <div className="session-data-row">
                  <span className="label">Data Consumed:</span>
                  <span className="val">
                    {data.currentSession.bandwidthUsed} MB
                  </span>
                </div>
                <div className="session-data-row">
                  <span className="label">Credits Generated:</span>
                  <span className="val text-green">
                    +{data.currentSession.creditsEarned} Credits
                  </span>
                </div>
                <div className="session-data-row">
                  <span className="label">Hardware Device:</span>
                  <span className="val">{data?.device?.deviceName}</span>
                </div>
              </div>
            ) : (
              <div className="no-session-placeholder">
                <p>No active participation session is running.</p>
                <button
                  className="quick-start-btn"
                  onClick={handleToggleParticipation}
                >
                  <Play size={14} /> Start Participation Session
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      <AndroidDownloadModal
        open={androidModalOpen}
        onClose={() => setAndroidModalOpen(false)}
      />
    </NodeLayout>
  );
}

export default NodeDashboard;
