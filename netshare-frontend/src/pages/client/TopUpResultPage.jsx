import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { AlertCircle, CheckCircle2, Clock, Download, RefreshCw, XCircle } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import NodeLayout from "../../layouts/NodeLayout";
import { useAuth } from "../../context/authState";
import {
  cancelMyTopUp,
  downloadTopUpReceipt,
  getMyTopUps,
  getWalletSummary,
  verifyMyTopUp,
} from "../../api/walletApi";
import {
  formatCreditsValue,
  formatPkrValue,
  formatTopUpStatusLabel,
} from "./walletViewHelpers";

function TopUpResultPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();

  const isNode = location.pathname.startsWith("/node/") || user?.role === "node_participant";
  const Layout = isNode ? NodeLayout : ClientLayout;
  const walletPath = isNode ? "/node/wallet" : "/client/wallet";

  const topUpParam = searchParams.get("topup") || searchParams.get("order") || searchParams.get("order_id") || "";
  const mode = searchParams.get("mode") || "success";

  const [topUp, setTopUp] = useState(null);
  const [walletBalance, setWalletBalance] = useState(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");

  const checkStatus = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      let targetRef = topUpParam;
      if (!targetRef) {
        const listRes = await getMyTopUps();
        const latestSafepay = (listRes?.requests || []).find((r) => r.paymentProvider === "safepay");
        if (latestSafepay) targetRef = latestSafepay._id;
      }
      if (!targetRef) {
        setChecking(false);
        return;
      }
      if (mode === "cancel" || mode === "cancelled") {
        await cancelMyTopUp(targetRef).catch(() => null);
      }
      const res = await verifyMyTopUp(targetRef);
      setTopUp(res?.topUp || null);
      const walletRes = await getWalletSummary().catch(() => null);
      if (walletRes?.wallet) setWalletBalance(walletRes.wallet.balance);
    } catch (err) {
      setError(err?.response?.data?.message || "Could not verify wallet top-up status.");
    } finally {
      setChecking(false);
    }
  }, [topUpParam, mode]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void checkStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [checkStatus]);

  const handleDownloadReceipt = async () => {
    if (!topUp?._id) return;
    try {
      const blob = await downloadTopUpReceipt(topUp._id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `topup-receipt-${topUp.topUpReference || topUp._id}.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to download receipt.");
    }
  };

  const status = topUp?.canonicalStatus || topUp?.status || (mode === "cancel" ? "cancelled" : "pending_payment");
  const isCompleted = status === "completed";

  const visual = checking
    ? { icon: <Clock size={40} style={{ color: "var(--ps-cyan)" }} />, title: "Verifying Payment...", desc: "Confirming gateway payment status with Safepay." }
    : isCompleted
      ? { icon: <CheckCircle2 size={40} style={{ color: "var(--ps-emerald)" }} />, title: "Funds added successfully", desc: "Your Safepay payment was verified and credits have been added to your wallet." }
      : status === "failed"
        ? { icon: <XCircle size={40} style={{ color: "var(--ps-accent-rose)" }} />, title: "Payment Failed", desc: "The payment could not be confirmed. No credits were added." }
        : status === "cancelled"
          ? { icon: <AlertCircle size={40} style={{ color: "var(--ps-amber)" }} />, title: "Checkout Cancelled", desc: "Payment was cancelled before completion. Your wallet balance was not changed." }
          : { icon: <Clock size={40} style={{ color: "var(--ps-cyan)" }} />, title: "Payment Pending Verification", desc: "Safepay has not finalized this payment yet. Refresh to check updated status." };

  return (
    <Layout pageTitle="Wallet Top-Up Status" pageSubtitle="">
      <div className="ps-card" style={{ padding: 32, maxWidth: 620, margin: "24px auto", display: "grid", gap: 18 }}>
        <div style={{ textAlign: "center", display: "grid", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "center" }}>{visual.icon}</div>
          <h1 className="ps-page-title" style={{ margin: 0 }}>{visual.title}</h1>
          <p className="ps-desc-text" style={{ margin: 0 }}>{visual.desc}</p>
        </div>

        {error && <div className="ps-alert error">{error}</div>}

        {topUp && (
          <div
            style={{
              padding: 16,
              borderRadius: 10,
              border: "1px solid var(--ps-border-subtle)",
              background: "var(--ps-surface-card)",
              display: "grid",
              gap: 8,
              fontSize: 13,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Credits received</span>
              <strong>{formatCreditsValue(topUp.totalCreditsToReceive ?? topUp.amount)} credits</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Amount paid ({topUp.currency || "PKR"})</span>
              <strong>{formatPkrValue(topUp.verifiedAmountPkr ?? topUp.expectedAmountPkr)}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Payment method</span>
              <strong>{topUp.paymentMethod === "safepay" ? "Online Payment — Safepay" : topUp.paymentMethod}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Transaction reference</span>
              <code>{topUp.topUpReference || topUp.referenceNumber}</code>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "var(--ps-text-muted)" }}>Status</span>
              <strong>{formatTopUpStatusLabel(status)}</strong>
            </div>
            {walletBalance != null && (
              <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 8, borderTop: "1px solid var(--ps-border-subtle)" }}>
                <span style={{ color: "var(--ps-text-muted)" }}>Updated available balance</span>
                <strong style={{ color: "var(--ps-emerald)" }}>{formatCreditsValue(walletBalance)} credits</strong>
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "center", gap: 10, flexWrap: "wrap" }}>
          <Link to={walletPath} className="ps-btn-white" style={{ textDecoration: "none" }}>
            Return to Wallet
          </Link>
          {!checking && !isCompleted && (
            <button type="button" className="ps-btn-dark" onClick={checkStatus}>
              <RefreshCw size={14} /> Refresh Status
            </button>
          )}
          {topUp?._id && (
            <button type="button" className="ps-btn-dark" onClick={handleDownloadReceipt}>
              <Download size={14} /> Download Receipt
            </button>
          )}
        </div>
      </div>
    </Layout>
  );
}

export default TopUpResultPage;
