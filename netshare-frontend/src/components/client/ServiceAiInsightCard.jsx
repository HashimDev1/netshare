import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, HelpCircle, RefreshCw, Sparkles, Send } from "lucide-react";
import { generateServiceInsight } from "../../api/intelligenceApi";

/**
 * Reusable client-facing AI Insight card operating strictly over persisted client data
 * (0 Android node credits; never dispatches node collection).
 */
export default function ServiceAiInsightCard({
  serviceType,
  targetId,
  title = "AI Evidence Summary & Analysis",
  placeholder = "Ask a follow-up question about these stored results...",
  initialInsight = null,
  onInsightLoaded = null,
}) {
  const [insight, setInsight] = useState(initialInsight);
  const [loading, setLoading] = useState(!initialInsight && Boolean(targetId));
  const [error, setError] = useState("");
  const [question, setQuestion] = useState("");

  const loadInsight = useCallback(async (askText = null) => {
    if (!targetId || !serviceType) return;
    setLoading(true);
    setError("");
    try {
      const res = await generateServiceInsight({
        serviceType,
        targetId,
        question: askText || undefined,
      });
      const data = res?.insight || null;
      setInsight(data);
      if (typeof onInsightLoaded === "function" && data) onInsightLoaded(data);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || "Unable to load AI analysis right now.");
    } finally {
      setLoading(false);
    }
  }, [onInsightLoaded, serviceType, targetId]);

  useEffect(() => {
    if (initialInsight || !targetId || !serviceType) return undefined;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) return loadInsight(null);
      return undefined;
    });
    return () => {
      active = false;
    };
  }, [initialInsight, loadInsight, serviceType, targetId]);

  const handleAsk = (e) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed) return;
    loadInsight(trimmed);
  };

  if (!targetId) return null;

  const isExternal = insight?.aiHealth?.mode && insight.aiHealth.mode !== "local_deterministic";

  return (
    <section
      aria-label={title}
      style={{
        background: "linear-gradient(135deg, rgba(15, 23, 42, 0.94), rgba(14, 30, 56, 0.94))",
        border: "1px solid rgba(56, 189, 248, 0.25)",
        borderRadius: 16,
        padding: 20,
        display: "grid",
        gap: 14,
        marginBottom: 18,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={16} color="#38bdf8" />
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: "#f8fafc" }}>{title}</h3>
          </div>
          <p style={{ margin: "4px 0 0", fontSize: 12, color: "#94a3b8" }}>
            {isExternal
              ? `Powered by External AI (${insight?.aiHealth?.model || "configured provider"}) · Stored client data only · 0 node credits used`
              : "Evidence-Based Deterministic Analysis (stored client data only · 0 node credits used · not equivalent to external LLM reasoning)"}
          </p>
        </div>
        <button
          type="button"
          className="ps-btn-dark"
          disabled={loading}
          onClick={() => loadInsight(question.trim() || null)}
          style={{ fontSize: 12, padding: "6px 12px" }}
        >
          <RefreshCw size={13} /> {loading ? "Analyzing…" : "Refresh Analysis"}
        </button>
      </div>

      {error && (
        <div role="status" style={{ padding: "10px 12px", borderRadius: 10, background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.3)", color: "#fecaca", fontSize: 13 }}>
          {error}
        </div>
      )}

      {loading && !insight ? (
        <div style={{ fontSize: 13.5, color: "#cbd5e1", padding: "6px 0" }}>Analyzing persisted evidence…</div>
      ) : insight ? (
        <>
          <div style={{ fontSize: 14.5, lineHeight: 1.6, color: "#f1f5f9", background: "rgba(2, 6, 23, 0.38)", padding: "12px 14px", borderRadius: 12, border: "1px solid rgba(148, 163, 184, 0.16)" }}>
            {insight.summary}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
            {Array.isArray(insight.observedFacts) && insight.observedFacts.length > 0 && (
              <div style={{ background: "rgba(2, 6, 23, 0.32)", borderRadius: 12, padding: 12, border: "1px solid rgba(16, 185, 129, 0.22)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: "#34d399", marginBottom: 6, textTransform: "uppercase" }}>
                  <CheckCircle2 size={13} /> Observed Facts
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "#e2e8f0", display: "grid", gap: 5 }}>
                  {insight.observedFacts.map((fact, idx) => <li key={idx}>{fact}</li>)}
                </ul>
              </div>
            )}

            {Array.isArray(insight.interpretations) && insight.interpretations.length > 0 && (
              <div style={{ background: "rgba(2, 6, 23, 0.32)", borderRadius: 12, padding: 12, border: "1px solid rgba(168, 85, 247, 0.24)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: "#c084fc", marginBottom: 6, textTransform: "uppercase" }}>
                  <HelpCircle size={13} /> Interpretation
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "#e2e8f0", display: "grid", gap: 5 }}>
                  {insight.interpretations.map((line, idx) => <li key={idx}>{line}</li>)}
                </ul>
              </div>
            )}

            {Array.isArray(insight.recommendations) && insight.recommendations.length > 0 && (
              <div style={{ background: "rgba(2, 6, 23, 0.32)", borderRadius: 12, padding: 12, border: "1px solid rgba(56, 189, 248, 0.24)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: "#38bdf8", marginBottom: 6, textTransform: "uppercase" }}>
                  <Sparkles size={13} /> Recommendations
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "#e2e8f0", display: "grid", gap: 5 }}>
                  {insight.recommendations.map((rec, idx) => <li key={idx}>{rec}</li>)}
                </ul>
              </div>
            )}
          </div>

          {((insight.warnings?.length || 0) > 0 || (insight.missingElements?.length || 0) > 0) && (
            <div style={{ background: "rgba(245, 158, 11, 0.1)", border: "1px solid rgba(245, 158, 11, 0.28)", borderRadius: 12, padding: 12, fontSize: 12.5, color: "#fde68a", display: "grid", gap: 4 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
                <AlertTriangle size={14} /> Limitations &amp; Unextracted Items
              </div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {[...(insight.warnings || []), ...(insight.missingElements || [])].map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          <form onSubmit={handleAsk} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={placeholder}
              aria-label="Follow-up insight question"
              style={{
                flex: "1 1 240px",
                background: "rgba(2, 6, 23, 0.65)",
                border: "1px solid rgba(148, 163, 184, 0.25)",
                borderRadius: 10,
                padding: "8px 12px",
                color: "#f8fafc",
                fontSize: 13,
              }}
            />
            <button type="submit" className="ps-btn-dark" disabled={loading || !question.trim()} style={{ fontSize: 12.5 }}>
              <Send size={13} /> Ask AI
            </button>
          </form>
        </>
      ) : null}
    </section>
  );
}
