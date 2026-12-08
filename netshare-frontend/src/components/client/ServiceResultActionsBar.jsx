import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clock, Download, FolderPlus, Globe, Sparkles } from "lucide-react";
import { saveServiceResultToProject } from "../../api/intelligenceApi";

/**
 * Shared service result metadata + action bar:
 * - Last execution timestamp, region, node evidence
 * - Optional limitations
 * - Save to Project, Export, and Ask AI (with result attached automatically)
 */
export default function ServiceResultActionsBar({
  serviceType,
  targetId,
  title,
  objective,
  askAiPrompt,
  executedAt,
  region,
  nodeEvidence,
  limitations = [],
  existingProjectId = null,
  onExport = null,
  exportLabel = "Export",
}) {
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [savedProject, setSavedProject] = useState(
    existingProjectId ? { _id: existingProjectId, title: "Saved Project" } : null
  );
  const [error, setError] = useState("");

  if (!targetId || !serviceType) return null;

  const handleSaveToProject = async () => {
    if (saving || savedProject?._id) return;
    setSaving(true);
    setError("");
    try {
      const res = await saveServiceResultToProject({
        serviceType,
        targetId,
        title: title || undefined,
        objective: objective || undefined,
      });
      if (res?.project) {
        setSavedProject(res.project);
      }
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || "Could not save result to project.");
    } finally {
      setSaving(false);
    }
  };

  const handleAskAi = () => {
    const params = new URLSearchParams();
    params.set("serviceType", String(serviceType));
    params.set("targetId", String(targetId));
    if (title) params.set("targetLabel", String(title).slice(0, 120));
    if (savedProject?._id || existingProjectId) {
      params.set("importProjectId", String(savedProject?._id || existingProjectId));
    }
    if (askAiPrompt) params.set("prompt", askAiPrompt);
    navigate(`/client/agent?${params.toString()}`);
  };

  const formattedTime =
    executedAt && Number.isFinite(Date.parse(executedAt))
      ? new Date(executedAt).toLocaleString()
      : executedAt || "Pending";

  return (
    <section
      aria-label="Result Actions and Context"
      style={{
        background: "var(--ps-surface-card, rgba(255, 255, 255, 0.02))",
        border: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))",
        borderRadius: 12,
        padding: "12px 16px",
        marginBottom: 16,
        display: "grid",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: "var(--ps-text-secondary, #cbd5e1)" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Clock size={13} color="#10b981" /> <strong>Executed:</strong> {formattedTime}
          </span>
          {region && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Globe size={13} color="#06b6d4" /> <strong>Region:</strong> {region}
            </span>
          )}
          {nodeEvidence && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <CheckCircle2 size={13} color="#10b981" /> <strong>Source:</strong> {nodeEvidence}
            </span>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {savedProject?._id ? (
            <Link
              to={`/client/intelligence/projects/${encodeURIComponent(savedProject._id)}`}
              className="ps-btn-dark"
              style={{ fontSize: 12.5, textDecoration: "none" }}
            >
              <CheckCircle2 size={14} color="#10b981" /> Open Project
            </Link>
          ) : (
            <button
              type="button"
              className="ps-btn-dark"
              disabled={saving}
              onClick={handleSaveToProject}
              style={{ fontSize: 12.5 }}
            >
              <FolderPlus size={14} /> {saving ? "Saving..." : "Save to Project"}
            </button>
          )}

          {typeof onExport === "function" && (
            <button
              type="button"
              className="ps-btn-dark"
              onClick={onExport}
              style={{ fontSize: 12.5 }}
            >
              <Download size={14} /> {exportLabel}
            </button>
          )}

          <button
            type="button"
            className="ps-btn-white"
            onClick={handleAskAi}
            style={{ fontSize: 12.5 }}
          >
            <Sparkles size={14} /> Ask AI about this result
          </button>
        </div>
      </div>

      {Array.isArray(limitations) && limitations.length > 0 && (
        <div
          role="note"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            paddingTop: 8,
            borderTop: "1px solid var(--ps-border-subtle, rgba(255, 255, 255, 0.08))",
            fontSize: 12,
            color: "#fcd34d",
          }}
        >
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>{limitations.join(" · ")}</div>
        </div>
      )}

      {error && (
        <div role="alert" style={{ fontSize: 12.5, color: "#fca5a5" }}>
          {error}
        </div>
      )}
    </section>
  );
}
