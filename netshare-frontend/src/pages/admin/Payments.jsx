import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import axiosInstance from "../../api/axiosInstance";
import AdminLayout from "../../layouts/AdminLayout";
import AdminPagination from "./AdminPagination";
import "./Payments.css";

function Payments() {
  const [topUps, setTopUps] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [approvedWithdrawals, setApprovedWithdrawals] = useState([]);
  const [historyFilter, setHistoryFilter] = useState("pending");
  const [notes, setNotes] = useState({});
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [proofPreview, setProofPreview] = useState(null);
  const [pages, setPages] = useState({ topUps: 1, withdrawals: 1, approved: 1 });
  const [pageSizes, setPageSizes] = useState({ topUps: 25, withdrawals: 25, approved: 25 });

  const refresh = async (targetStatus = historyFilter) => {
    setPages({ topUps: 1, withdrawals: 1, approved: 1 });
    try {
      const qs = targetStatus === "all" ? "?status=all" : `?status=${encodeURIComponent(targetStatus)}`;
      const [topUpRes, withdrawalRes, approvedRes] = await Promise.all([
        axiosInstance.get(`/admin/payments/top-ups${qs}`),
        axiosInstance.get(`/admin/payments/withdrawals${qs}`),
        axiosInstance.get("/admin/payments/withdrawals?status=approved"),
      ]);
      const newestFirst = (items) => [...items].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      setTopUps(newestFirst(topUpRes.data.requests || []));
      setWithdrawals(newestFirst(withdrawalRes.data.requests || []));
      setApprovedWithdrawals(newestFirst(approvedRes.data.requests || []));
      setError("");
    } catch (err) {
      setError(err.response?.data?.message || "Could not load payment requests");
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => { void refresh(historyFilter); }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyFilter]);

  useEffect(() => {
    return () => {
      if (proofPreview?.url) URL.revokeObjectURL(proofPreview.url);
    };
  }, [proofPreview]);

  const act = async (type, id, action) => {
    setBusy(id);
    setError("");
    setStatusMessage("");
    try {
      await axiosInstance.post(`/admin/payments/${type}/${id}/${action}`, { adminNote: notes[id] || "" });
      setNotes((current) => ({ ...current, [id]: "" }));
      setStatusMessage(`Payment action "${action}" completed.`);
      await refresh();
    } catch (err) {
      setError(err.response?.data?.message || "Payment action failed");
    } finally {
      setBusy("");
    }
  };

  const verifyGatewayTopUp = async (id) => {
    setBusy(id);
    setError("");
    setStatusMessage("");
    try {
      const res = await axiosInstance.post(`/admin/payments/top-ups/${id}/verify`);
      setStatusMessage(res.data?.verified ? "Gateway confirmed paid & wallet credited." : `Gateway state: ${res.data?.state || "pending"}`);
      await refresh();
    } catch (err) {
      setError(err.response?.data?.message || "Gateway verification failed");
    } finally {
      setBusy("");
    }
  };

  const viewProof = async (item) => {
    try {
      setError("");
      const response = await axiosInstance.get(`/admin/payments/top-ups/${item._id}/proof`, { responseType: "blob" });
      const mime = response.data.type || item.proofMime || "application/octet-stream";
      const url = URL.createObjectURL(response.data);
      if (mime.startsWith("image/")) {
        if (proofPreview?.url) URL.revokeObjectURL(proofPreview.url);
        setProofPreview({ url, mime, ref: item.topUpReference || item.referenceNumber || item._id });
      } else {
        const link = document.createElement("a");
        link.href = url;
        link.download = `topup-${item.topUpReference || item._id}.${mime === "application/pdf" ? "pdf" : "bin"}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      setError(err.response?.data?.message || "Could not load receipt proof");
    }
  };

  const noteInput = (id) => (
    <label>
      Admin note / reason
      <input
        maxLength="500"
        placeholder="Verification note or rejection reason"
        value={notes[id] || ""}
        onChange={(event) => setNotes((current) => ({ ...current, [id]: event.target.value }))}
      />
    </label>
  );

  const visible = (items, key) => items.slice((pages[key] - 1) * pageSizes[key], pages[key] * pageSizes[key]);
  const pagination = (items, key) => (
    <AdminPagination
      page={pages[key]}
      pageSize={pageSizes[key]}
      total={items.length}
      onPageChange={(page) => setPages((current) => ({ ...current, [key]: page }))}
      onPageSizeChange={(pageSize) => setPageSizes((current) => ({ ...current, [key]: pageSize }))}
    />
  );

  return (
    <AdminLayout>
      <div className="payments-page">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <div>
            <h1>Top-Up Verification &amp; Node Payouts</h1>
            <p>
              Verify actual bank receipt of expected PKR funds before approving manual top-ups. A screenshot alone is not proof of settlement.
              Node payouts are separate from Safepay client checkout.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Link to="/admin/billing" className="ps-btn-dark" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
              Billing &amp; Top-Up Settings
            </Link>
            {[
              ["pending", "Pending Verification"],
              ["pending_payment", "Awaiting Safepay"],
              ["approved", "Completed"],
              ["rejected", "Rejected"],
              ["all", "All"],
            ].map(([st, label]) => (
              <button key={st} type="button" className={historyFilter === st ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setHistoryFilter(st)}>
                {label}
              </button>
            ))}
            <button type="button" className="ps-btn-dark" onClick={() => refresh(historyFilter)}>Refresh</button>
          </div>
        </div>

        {error && <p role="alert" className="payment-error">{error}</p>}
        {statusMessage && <div className="ps-alert success">{statusMessage}</div>}

        {proofPreview && (
          <section style={{ padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>Receipt Preview — {proofPreview.ref}</strong>
              <button type="button" className="ps-btn-dark" onClick={() => setProofPreview(null)}>Close Preview</button>
            </div>
            <img src={proofPreview.url} alt={`Receipt ${proofPreview.ref}`} style={{ maxWidth: "100%", maxHeight: 420, objectFit: "contain", borderRadius: 8 }} />
          </section>
        )}

        <section>
          <h2>Wallet Top-Up Requests ({historyFilter})</h2>
          {topUps.length > 0 && pagination(topUps, "topUps")}
          {topUps.length === 0 ? (
            <p>No top-ups match filter.</p>
          ) : (
            visible(topUps, "topUps").map((item) => {
              const isManualPending = ["pending", "pending_verification"].includes(item.status);
              const isSafepayUnsettled = item.paymentProvider === "safepay" && ["pending_payment", "processing", "failed"].includes(item.status);
              return (
                <article className="payment-request" key={item._id}>
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <div>
                      <strong>{item.userId?.name ? `${item.userId.name} (${item.userId.email})` : item.userId?.email}</strong>
                      {" · "}
                      <code>{item.topUpReference || item._id}</code>
                      {" · "}
                      <strong>{item.totalCreditsToReceive ?? item.amount} credits</strong>
                      {Number(item.bonusCredits || 0) > 0 && ` (+${item.bonusCredits} bonus)`}
                      {item.expectedAmountPkr != null && ` · Expected ${item.expectedAmountPkr} ${item.currency || "PKR"}`}
                      {item.verifiedAmountPkr != null && ` · Verified ${item.verifiedAmountPkr} ${item.currency || "PKR"}`}
                    </div>
                    <span className={`ps-badge ${item.canonicalStatus || item.status}`}>{item.canonicalStatus || item.status}</span>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 12, color: "var(--ps-text-muted)" }}>
                    Method: <strong>{item.paymentMethod?.replace(/_/g, " ")}</strong>
                    {" · "}Reference: <code>{item.referenceNumber}</code>
                    {" · "}Submitted: {new Date(item.submittedAt || item.createdAt).toLocaleString()}
                    {item.isSandbox && " · SANDBOX"}
                    {item.suspiciousDuplicateReceipt && (
                      <span style={{ color: "var(--ps-amber)", fontWeight: 600 }}> · Suspicious duplicate receipt hash ({item.duplicateProofCount} matches)</span>
                    )}
                    {item.needsAdditionalInfo && (
                      <span style={{ color: "var(--ps-cyan)", fontWeight: 600 }}> · Additional info requested: {item.requestedInfoNote}</span>
                    )}
                    {item.reviewedBy?.email && ` · Reviewed by ${item.reviewedBy.email}`}
                  </div>
                  <div className="payment-actions">
                    {item.proofMime && (
                      <button type="button" onClick={() => viewProof(item)}>View / Download receipt</button>
                    )}
                    {isSafepayUnsettled && (
                      <button type="button" disabled={busy === item._id} onClick={() => verifyGatewayTopUp(item._id)}>
                        Verify with Safepay
                      </button>
                    )}
                    {isManualPending && (
                      <>
                        {noteInput(item._id)}
                        <button type="button" disabled={busy === item._id} onClick={() => act("top-ups", item._id, "approve")}>
                          Verify &amp; Approve
                        </button>
                        <button type="button" disabled={busy === item._id} onClick={() => act("top-ups", item._id, "request-info")}>
                          Request Info
                        </button>
                        <button type="button" disabled={busy === item._id} onClick={() => act("top-ups", item._id, "reject")}>
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </section>

        <section>
          <h2>Withdrawals ({historyFilter})</h2>
          {withdrawals.length > 0 && pagination(withdrawals, "withdrawals")}
          {withdrawals.length === 0 ? (
            <p>No withdrawals match filter.</p>
          ) : (
            visible(withdrawals, "withdrawals").map((item) => (
              <article className="payment-request" key={item._id}>
                <div><strong>{item.userId?.email}</strong> · {item.amount} credits · {item.method} · account {item.accountDetails} · status: <strong>{item.status}</strong></div>
                {item.status === "pending" && (
                  <div className="payment-actions">
                    {noteInput(item._id)}
                    <button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "approve")}>Approve</button>
                    <button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "reject")}>Reject and refund</button>
                  </div>
                )}
              </article>
            ))
          )}
        </section>

        <section>
          <h2>Approved Withdrawals Awaiting Payout</h2>
          {approvedWithdrawals.length > 0 && pagination(approvedWithdrawals, "approved")}
          {approvedWithdrawals.length === 0 ? (
            <p>None awaiting payout.</p>
          ) : (
            visible(approvedWithdrawals, "approved").map((item) => (
              <article className="payment-request" key={item._id}>
                <div><strong>{item.userId?.email}</strong> · {item.amount} credits · {item.method} · account {item.accountDetails}</div>
                <div className="payment-actions">
                  {noteInput(item._id)}
                  <button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "process")}>Mark processed after payout</button>
                  <button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "reject")}>Reject and refund</button>
                </div>
              </article>
            ))
          )}
        </section>
      </div>
    </AdminLayout>
  );
}

export default Payments;
