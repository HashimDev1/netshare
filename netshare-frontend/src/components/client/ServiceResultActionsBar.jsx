import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Download, FolderPlus, Sparkles } from "lucide-react";
import { saveServiceResultToProject } from "../../api/intelligenceApi";

/**
 * Clean editorial action bar for service reports:
 * - Save to Project / Open Project, Export, Ask AI
 * - Subtle scope/limitations footnote
 *
 * compact (default false): a single inline header row (no section, export button
 * or footnote) rendering `leadingActions` first, then "Ask AI" and "Save to project".
 * Used by the performance report header; other services keep the full bar.
 */
export default function ServiceResultActionsBar({
  serviceType,
  targetId,
  title,
  objective,
  askAiPrompt,
  limitations = [],
  existingProjectId = null,
  onExport = null,
  exportLabel = "Export JSON",
  compact = false,
  leadingActions = null,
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

  if (compact) {
    const btn = { height: 32, fontSize: 12 };
    return (
      <div className="ns-report-actions-inline" role="group" aria-label="Report actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {leadingActions}
        <button type="button" className="ps-btn-dark ps-no-print" onClick={handleAskAi} style={btn}>
          <Sparkles size={13} /> Ask AI
        </button>
        {savedProject?._id ? (
          <Link to={`/client/intelligence/projects/${encodeURIComponent(savedProject._id)}`} className="ps-btn-dark ps-no-print" style={{ ...btn, textDecoration: "none" }}>
            <CheckCircle2 size={13} color="var(--ps-emerald, #10b981)" /> Open project
          </Link>
        ) : (
          <button type="button" className="ps-btn-dark ps-no-print" disabled={saving} onClick={handleSaveToProject} style={btn}>
            <FolderPlus size={13} /> {saving ? "Saving…" : "Save to project"}
          </button>
        )}
        {error && <span role="alert" style={{ fontSize: 12, color: "var(--ps-accent-rose, #f43f5e)" }}>{error}</span>}
      </div>
    );
  }

  return (
    <section aria-label="Report actions" className="ns-report-actions-bar">
      <div className="ns-report-actions-row">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            className="ps-btn-white"
            onClick={handleAskAi}
            style={{ fontSize: 12.5 }}
          >
            <Sparkles size={14} /> Ask AI about this result
          </button>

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
        </div>
      </div>

      {Array.isArray(limitations) && limitations.length > 0 && (
        <div role="note" className="ns-report-footnote">
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2, color: "var(--ps-amber, #f59e0b)" }} />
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
