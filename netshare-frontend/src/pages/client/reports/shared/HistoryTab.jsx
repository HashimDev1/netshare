/**
 * History tab: execution timeline + billing (frozen shared; moved from TaskDetails.jsx).
 * Billing shows only the client's own wallet entries (clientBillingRows): node rewards
 * and platform commission are never listed to the client.
 */
import { Link } from "react-router-dom";
import { clientBillingRows } from "../../../../components/client/results/helpers";

export default function HistoryTab({ task, result, data }) {
  const billingRows = clientBillingRows(data?.billing?.transactions, { clientUserId: task?.clientId?._id ?? task?.clientId });
  return (
    <div className="ns-report-cols" style={{ paddingTop: 18 }}>
      <section aria-label="Execution timeline">
        <h2 className="ns-report-h2">Execution Timeline</h2>
        <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <span style={{ color: "var(--ps-text-muted)" }}>Submitted</span>
            <strong>{new Date(task.createdAt).toLocaleString()}</strong>
          </div>
          {data?.timeline?.routingStartedAt && (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Routing started</span>
              <strong>{new Date(data.timeline.routingStartedAt).toLocaleString()}</strong>
            </div>
          )}
          {result?.completedAt && (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Completed</span>
              <strong>{new Date(result.completedAt).toLocaleString()}</strong>
            </div>
          )}
          {Array.isArray(data?.timeline?.stateHistory) && data.timeline.stateHistory.length > 0 && (
            <details className="ns-report-advanced" style={{ marginTop: 6 }}>
              <summary>Technical state transitions ({data.timeline.stateHistory.length})</summary>
              <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
                {data.timeline.stateHistory.map((step, idx) => (
                  <div key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                    <span style={{ color: "var(--ps-text-secondary)" }}>{step.from} → <strong>{step.to}</strong> {step.reason ? `(${step.reason})` : ""}</span>
                    <span style={{ color: "var(--ps-text-muted)", whiteSpace: "nowrap" }}>{step.timestamp ? new Date(step.timestamp).toLocaleTimeString() : ""}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      </section>

      <section aria-label="Billing information">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 className="ns-report-h2" style={{ margin: 0 }}>Billing &amp; Ledger</h2>
          <Link to="/client/wallet" style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-emerald)" }}>View wallet</Link>
        </div>
        <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: "var(--ps-text-muted)" }}>Task Cost</span>
            <strong>{data?.billing?.estimatedCost ?? task.estimatedCost} credits</strong>
          </div>
          {billingRows.map((tx, index) => (
            <div key={tx._id ?? index} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12.5 }}>
              <span style={{ color: "var(--ps-text-secondary)" }}>{tx.description}</span>
              <strong style={{ color: tx.type === "credit" ? "#10b981" : "#f43f5e", whiteSpace: "nowrap" }}>
                {tx.type === "credit" ? "+" : "-"}{tx.amount} credits
              </strong>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
