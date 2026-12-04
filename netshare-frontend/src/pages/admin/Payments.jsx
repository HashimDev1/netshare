import { useEffect, useState } from "react";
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
  const [busy, setBusy] = useState("");
  const [pages, setPages] = useState({ topUps: 1, withdrawals: 1, approved: 1 });
  const [pageSizes, setPageSizes] = useState({ topUps: 25, withdrawals: 25, approved: 25 });

  const refresh = async (targetStatus = historyFilter) => {
    setPages({ topUps: 1, withdrawals: 1, approved: 1 });
    try {
      const qs = targetStatus === "all" ? "" : `?status=${encodeURIComponent(targetStatus)}`;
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

  const act = async (type, id, action) => {
    setBusy(id);
    setError("");
    try {
      await axiosInstance.post(`/admin/payments/${type}/${id}/${action}`, { adminNote: notes[id] || "" });
      setNotes((current) => ({ ...current, [id]: "" }));
      await refresh();
    } catch (err) {
      setError(err.response?.data?.message || "Payment action failed");
    } finally {
      setBusy("");
    }
  };

  const downloadProof = async (id) => {
    try {
      const response = await axiosInstance.get(`/admin/payments/top-ups/${id}/proof`, { responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `topup-${id}.${response.data.type === "application/pdf" ? "pdf" : response.data.type === "image/png" ? "png" : "jpg"}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err.response?.data?.message || "Could not download proof");
    }
  };

  const noteInput = (id) => <label>Admin note<input maxLength="500" value={notes[id] || ""} onChange={(event) => setNotes((current) => ({ ...current, [id]: event.target.value }))} /></label>;
  const visible = (items, key) => items.slice((pages[key] - 1) * pageSizes[key], pages[key] * pageSizes[key]);
  const pagination = (items, key) => <AdminPagination
    page={pages[key]}
    pageSize={pageSizes[key]}
    total={items.length}
    onPageChange={(page) => setPages((current) => ({ ...current, [key]: page }))}
    onPageSizeChange={(pageSize) => setPageSizes((current) => ({ ...current, [key]: pageSize }))}
  />;

  return <AdminLayout><div className="payments-page">
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
      <div>
        <h1>Manual Payment Verification &amp; Node Payouts</h1>
        <p>Verify payment proofs before approving manual top-ups. Node participant withdrawals are separate from Safepay client checkout and require manual admin processing after external payout.</p>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {["pending", "approved", "rejected", "processed", "all"].map((st) => (
          <button key={st} type="button" className={historyFilter === st ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setHistoryFilter(st)}>
            {st.charAt(0).toUpperCase() + st.slice(1)}
          </button>
        ))}
        <button type="button" className="ps-btn-dark" onClick={() => refresh(historyFilter)}>Refresh</button>
      </div>
    </div>
    {error && <p role="alert" className="payment-error">{error}</p>}
    <section><h2>Top-Ups ({historyFilter})</h2>{topUps.length > 0 && pagination(topUps, "topUps")}{topUps.length === 0 ? <p>No top-ups match filter.</p> : visible(topUps, "topUps").map((item) => <article className="payment-request" key={item._id}>
      <div><strong>{item.userId?.email}</strong> · {item.amount} credits · {item.paymentMethod} · reference {item.referenceNumber} · status: <strong>{item.status}</strong></div>
      <div className="payment-actions"><button type="button" onClick={() => downloadProof(item._id)}>Download proof</button>{item.status === "pending" && <>{noteInput(item._id)}<button type="button" disabled={busy === item._id} onClick={() => act("top-ups", item._id, "approve")}>Approve</button><button type="button" disabled={busy === item._id} onClick={() => act("top-ups", item._id, "reject")}>Reject</button></>}</div>
    </article>)}</section>
    <section><h2>Withdrawals ({historyFilter})</h2>{withdrawals.length > 0 && pagination(withdrawals, "withdrawals")}{withdrawals.length === 0 ? <p>No withdrawals match filter.</p> : visible(withdrawals, "withdrawals").map((item) => <article className="payment-request" key={item._id}>
      <div><strong>{item.userId?.email}</strong> · {item.amount} credits · {item.method} · account {item.accountDetails} · status: <strong>{item.status}</strong></div>
      {item.status === "pending" && <div className="payment-actions">{noteInput(item._id)}<button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "approve")}>Approve</button><button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "reject")}>Reject and refund</button></div>}
    </article>)}</section>
    <section><h2>Approved Withdrawals Awaiting Payout</h2>{approvedWithdrawals.length > 0 && pagination(approvedWithdrawals, "approved")}{approvedWithdrawals.length === 0 ? <p>None awaiting payout.</p> : visible(approvedWithdrawals, "approved").map((item) => <article className="payment-request" key={item._id}>
      <div><strong>{item.userId?.email}</strong> · {item.amount} credits · {item.method} · account {item.accountDetails}</div>
      <div className="payment-actions">{noteInput(item._id)}<button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "process")}>Mark processed after payout</button><button type="button" disabled={busy === item._id} onClick={() => act("withdrawals", item._id, "reject")}>Reject and refund</button></div>
    </article>)}</section>
  </div></AdminLayout>;
}

export default Payments;
