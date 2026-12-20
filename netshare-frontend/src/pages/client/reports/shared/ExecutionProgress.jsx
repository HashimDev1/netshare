/** Execution progress pills (frozen shared; moved unchanged from TaskDetails.jsx). */
export default function ExecutionProgress({ task, data, stages }) {
  if (!task) return null;
  return (
    <section className="ns-report-section" aria-label="Execution status">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ps-text-secondary)" }}>
          Execution Progress
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {stages.map((stage) => {
            const color =
              stage.state === "done"
                ? "var(--ps-emerald, #10b981)"
                : stage.state === "failed"
                  ? "var(--ps-accent-rose, #f43f5e)"
                  : stage.state === "current"
                    ? "var(--ps-cyan, #06b6d4)"
                    : "var(--ps-text-muted, #64748b)";
            return (
              <span
                key={stage.key}
                style={{
                  fontSize: 12,
                  padding: "3px 10px",
                  borderRadius: 999,
                  border: `1px solid ${stage.state === "pending" ? "var(--ps-border-subtle)" : color}`,
                  color,
                }}
              >
                {stage.label}
              </span>
            );
          })}
        </div>
      </div>
      {task.status === "failed" && (task.resultSummary?.message || data?.timeline?.failureDetail) && (
        <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--ps-accent-rose, #e11d48)" }}>
          {task.resultSummary?.message || data?.timeline?.failureDetail}
        </p>
      )}
    </section>
  );
}
