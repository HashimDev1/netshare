/** "Advanced execution details" disclosure (frozen shared; moved unchanged from TaskDetails.jsx). */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy, ExternalLink } from "lucide-react";

export default function AdvancedExecutionDetails({ task, id, ctx }) {
  const [copiedId, setCopiedId] = useState(false);
  const { requestedRegion, verifiedExitRegion, assignedNodeRegion, executionSource, executionSourceLabel, isTerminal } = ctx;
  const handleCopyId = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    }
  };
  return (
    <details className="ns-report-advanced">
      <summary>
        Advanced execution details · {task.estimatedCost ?? 0} credits · {executionSourceLabel}
      </summary>
      <div className="ns-report-kv-grid">
        <div>
          <span className="ns-report-kv-label">Target URL</span>
          <span className="ns-report-kv-val">
            <a href={task.targetUrl} target="_blank" rel="noreferrer" style={{ color: "var(--ps-cyan, #06b6d4)" }}>
              {task.targetUrl} <ExternalLink size={11} style={{ verticalAlign: "middle" }} />
            </a>
          </span>
        </div>
        <div>
          <span className="ns-report-kv-label">Requested Region</span>
          <span className="ns-report-kv-val">{requestedRegion || "Automatic"}</span>
        </div>
        <div>
          <span className="ns-report-kv-label">Verified Exit Region</span>
          <span className="ns-report-kv-val">
            {verifiedExitRegion || (executionSource === "cloud" ? "NetShare Cloud" : !isTerminal ? "Pending verification" : "Not measured")}
          </span>
        </div>
        {assignedNodeRegion && executionSource === "node" && (
          <div>
            <span className="ns-report-kv-label">Assigned Node Region</span>
            <span className="ns-report-kv-val">{assignedNodeRegion}</span>
          </div>
        )}
        <div>
          <span className="ns-report-kv-label">Execution Source</span>
          <span className="ns-report-kv-val">{executionSourceLabel}</span>
        </div>
        <div>
          <span className="ns-report-kv-label">Report / Task ID</span>
          <span className="ns-report-kv-val">
            <code style={{ fontSize: 12 }}>{task._id}</code>{" "}
            <button
              type="button"
              onClick={handleCopyId}
              title="Copy Task ID"
              style={{ background: "none", border: "none", color: "var(--ps-text-muted)", cursor: "pointer", verticalAlign: "middle" }}
            >
              {copiedId ? <Check size={13} style={{ color: "#10b981" }} /> : <Copy size={13} />}
            </button>
          </span>
        </div>
      </div>

      {(task.regionalUptimeMonitorId || task.contentChangeMonitorId || task.ecommerceMonitorId || task.sslCertificateMonitorId || task.intelligenceProjectId) && (
        <div className="ns-details-context-links" style={{ marginTop: 14 }}>
          {task.regionalUptimeMonitorId && <Link className="ps-btn-dark" to={`/client/uptime-monitors/${task.regionalUptimeMonitorId}`}>View uptime monitor</Link>}
          {task.contentChangeMonitorId && <Link className="ps-btn-dark" to={`/client/content-monitors/${task.contentChangeMonitorId}`}>View content monitor</Link>}
          {task.ecommerceMonitorId && <Link className="ps-btn-dark" to={`/client/ecommerce-monitors/${task.ecommerceMonitorId}`}>View e-commerce monitor</Link>}
          {task.sslCertificateMonitorId && <Link className="ps-btn-dark" to={`/client/ssl-monitors/${task.sslCertificateMonitorId}`}>View SSL monitor</Link>}
          {task.intelligenceProjectId && <Link className="ps-btn-white" to={`/client/intelligence/projects/${task.intelligenceProjectId}`}>Open project</Link>}
        </div>
      )}
    </details>
  );
}
