import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Download, Plus, RefreshCcw } from "lucide-react";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import AddFundsModal from "../../components/wallet/AddFundsModal";
import {
  downloadTopUpReceipt,
  getMyTopUps,
  getWalletSummary,
  getWalletTransactions,
  verifyMyTopUp,
} from "../../api/walletApi";
import {
  formatCreditsValue,
  formatPkrValue,
  formatTopUpStatusLabel,
  formatTransactionCategoryLabel,
} from "./walletViewHelpers";
import "./ClientWallet.css";

function ClientWallet() {
  const { socket } = useSocket();
  const [walletSummary, setWalletSummary] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [topUps, setTopUps] = useState([]);
  const [txFilter, setTxFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [txPage, setTxPage] = useState(1);
  const [loadError, setLoadError] = useState("");
  const [paymentMessage, setPaymentMessage] = useState("");
  const [verifyingId, setVerifyingId] = useState("");
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const fetchWalletData = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError("");

      const [walletRes, txRes, topUpRes] = await Promise.allSettled([
        getWalletSummary(),
        getWalletTransactions(),
        getMyTopUps(),
      ]);

      if (walletRes.status === "fulfilled") {
        setWalletSummary(walletRes.value || null);
        setWallet(walletRes.value?.wallet || null);
      }
      if (txRes.status === "fulfilled") {
        setTransactions(txRes.value?.transactions || []);
      }
      if (topUpRes.status === "fulfilled") {
        setTopUps(topUpRes.value?.requests || []);
      }

      const firstErr = [walletRes, txRes, topUpRes].find((r) => r.status === "rejected");
      if (firstErr) {
        setLoadError(
          firstErr.reason?.response?.data?.message || "Failed to load wallet data."
        );
      }
    } catch (error) {
      setLoadError(error.response?.data?.message || "Failed to load wallet data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchWalletData();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchWalletData]);

  useEffect(() => {
    if (!socket) return undefined;
    const onWalletUpdated = () => {
      void fetchWalletData();
    };
    socket.on("wallet:updated", onWalletUpdated);
    return () => socket.off("wallet:updated", onWalletUpdated);
  }, [socket, fetchWalletData]);

  const filteredTransactions = useMemo(() => {
    return transactions.filter((tx) => {
      if (txFilter === "refund") {
        if (!(tx.type === "credit" && /refund/i.test(tx.description || ""))) {
          return false;
        }
      } else if (txFilter !== "all" && tx.type !== txFilter) {
        return false;
      }
      if (statusFilter !== "all" && tx.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [transactions, txFilter, statusFilter]);

  const billingSummary = useMemo(() => {
    return transactions.reduce(
      (acc, tx) => {
        if (tx.status !== "completed" || tx.currency === "PKR") return acc;
        if (tx.type === "debit") acc.debited += Number(tx.amount) || 0;
        else if (/refund/i.test(tx.description || "")) acc.refunded += Number(tx.amount) || 0;
        else acc.topUpCredited += Number(tx.amount) || 0;
        return acc;
      },
      { debited: 0, refunded: 0, topUpCredited: 0 }
    );
  }, [transactions]);

  const txPageSize = 15;
  const txTotalPages = Math.max(1, Math.ceil(filteredTransactions.length / txPageSize));
  const pagedTransactions = useMemo(() => {
    const start = (txPage - 1) * txPageSize;
    return filteredTransactions.slice(start, start + txPageSize);
  }, [filteredTransactions, txPage]);

  const handleVerifyTopUp = async (item) => {
    setVerifyingId(item._id);
    setPaymentMessage("");
    try {
      const res = await verifyMyTopUp(item._id);
      setPaymentMessage(res?.verified ? "Payment verified and credits added to your wallet." : `Current payment state: ${res?.state || "pending"}`);
      await fetchWalletData();
    } catch (err) {
      setLoadError(err?.response?.data?.message || "Could not verify top-up payment status.");
    } finally {
      setVerifyingId("");
    }
  };

  const handleDownloadReceipt = async (item) => {
    try {
      const blob = await downloadTopUpReceipt(item._id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `topup-receipt-${item.topUpReference || item._id}.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setLoadError(err?.response?.data?.message || "Could not download receipt.");
    }
  };

  const pendingTopUpsCount = topUps.filter(
    (t) => ["pending", "pending_verification", "pending_payment", "processing"].includes(t.status)
  ).length;

  return (
    <ClientLayout pageTitle="Wallet & Billing" pageSubtitle="">
      <div className="ps-wallet-page">
        {/* Top Header */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Wallet &amp; Billing</h1>
            <p className="ps-page-subtitle">
              Manage purchased credits, Safepay and bank top-ups, and full financial history.
            </p>
          </div>

          <button
            type="button"
            className="ps-btn-dark"
            onClick={fetchWalletData}
            title="Refresh balance"
          >
            <RefreshCcw size={14} />
            <span>Refresh</span>
          </button>
        </div>

        {loadError && (
          <div className="ps-alert error" role="alert">
            <span>{loadError}</span>
          </div>
        )}

        {paymentMessage && (
          <div className="ps-alert success">
            <span>{paymentMessage}</span>
          </div>
        )}

        {/* -------------------------------------------------------------
            ROW 1: THREE FINANCIAL CARDS
           ------------------------------------------------------------- */}
        <div className="ps-wallet-cards-row">
          {/* Available Credits Card */}
          <div className="ps-card ps-hero-stat-card ps-wallet-balance-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Available Balance</h2>
              <span className="ps-meta-label">READY TO SPEND</span>
            </div>

            <div className="ps-numeral">
              {loading ? "--" : loadError && !wallet ? "Unavailable" : `${formatCreditsValue(wallet?.balance)} credits`}
            </div>

            {walletSummary?.creditDeductionEnabled === false && (
              <span className="ps-desc-text">Services do not use credits during development.</span>
            )}
            <span className="ps-desc-text">
              Purchased: {formatCreditsValue(wallet?.purchasedCredits ?? 0)} · Bonus: {formatCreditsValue(wallet?.promotionalCredits ?? 0)} · Earned: {formatCreditsValue(wallet?.earnedCredits ?? 0)}
            </span>
            <button
              type="button"
              className="ps-btn-white"
              style={{ marginTop: "auto" }}
              onClick={() => setTopUpOpen(true)}
            >
              <Plus size={16} />
              <span>Add Funds</span>
            </button>
          </div>

          {/* Credits Consumed Card */}
          <div className="ps-card ps-hero-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Credits Consumed</h2>
              <span className="ps-meta-label">LIFETIME USAGE</span>
            </div>

            <div className="ps-numeral">
              {loading ? "--" : loadError && !wallet ? "Unavailable" : `${formatCreditsValue(wallet?.spentCredits)} credits`}
            </div>

            <span className="ps-desc-text">
              {transactions.length > 0
                ? `Debited: ${formatCreditsValue(billingSummary.debited)} · Refunded: ${formatCreditsValue(billingSummary.refunded)} · Added: ${formatCreditsValue(billingSummary.topUpCredited)}`
                : "Deducted on task and order settlement"}
            </span>
          </div>

          {/* Pending Top-ups Card */}
          <div className="ps-card ps-hero-stat-card">
            <div className="ps-card-header-clean">
              <h2 className="ps-card-title">Pending Top-Ups</h2>
              <span className="ps-meta-label">AWAITING COMPLETION</span>
            </div>

            <div className="ps-numeral">
              {loading ? "--" : `${pendingTopUpsCount} requests`}
            </div>

            <span className="ps-desc-text">
              Purchase rate: {walletSummary?.topUpConfig?.conversionRatePkrPerCredit ?? 1} PKR / credit
            </span>
          </div>
        </div>

        <AddFundsModal
          open={topUpOpen}
          onClose={() => setTopUpOpen(false)}
          currentBalance={wallet?.balance ?? 0}
          resultBasePath="/client/wallet/topup/result"
          onManualSubmitted={() => {
            setPaymentMessage("Your payment request has been submitted for verification.");
            void fetchWalletData();
          }}
        />

        {/* -------------------------------------------------------------
            ROW 3: RECENT TOP-UP AUDIT TRAIL
           ------------------------------------------------------------- */}
        {topUps.length > 0 && (
          <div className="ps-card ps-table-panel-card">
            <div className="ps-card-header-clean" style={{ marginBottom: 18 }}>
              <h3 className="ps-card-title">Credit Purchase &amp; Top-Up History</h3>
              <span className="ps-meta-label">SAFEPAY &amp; MANUAL VERIFICATION</span>
            </div>

            <div className="ps-table-wrapper">
              <table className="ps-data-table">
                <thead>
                  <tr>
                    <th>Credits</th>
                    <th>Payable (PKR)</th>
                    <th>Method</th>
                    <th>Reference</th>
                    <th>Status</th>
                    <th>Actions / Note</th>
                  </tr>
                </thead>
                <tbody>
                  {topUps.map((item) => {
                    const cStatus = item.canonicalStatus || item.status;
                    return (
                      <tr key={item._id}>
                        <td style={{ fontWeight: 600, color: "var(--ps-text-primary)" }}>
                          +{formatCreditsValue(item.totalCreditsToReceive ?? item.amount)} credits
                          {Number(item.bonusCredits || 0) > 0 && (
                            <div style={{ fontSize: 11, color: "var(--ps-emerald)" }}>Includes +{item.bonusCredits} bonus</div>
                          )}
                        </td>
                        <td>
                          {item.verifiedAmountPkr != null
                            ? formatPkrValue(item.verifiedAmountPkr)
                            : item.expectedAmountPkr != null
                              ? formatPkrValue(item.expectedAmountPkr)
                              : "—"}
                        </td>
                        <td style={{ textTransform: "capitalize" }}>
                          {item.paymentMethod?.replace(/_/g, " ")}
                          {item.isSandbox ? " (Sandbox)" : ""}
                        </td>
                        <td>
                          <code>{item.topUpReference || item.referenceNumber}</code>
                        </td>
                        <td>
                          <span className={`ps-badge ${cStatus}`}>
                            {formatTopUpStatusLabel(cStatus)}
                          </span>
                        </td>
                        <td style={{ fontSize: 12 }}>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            {item.paymentProvider === "safepay" && ["pending_payment", "processing", "failed"].includes(cStatus) && (
                              <>
                                <button
                                  type="button"
                                  className="ps-btn-dark"
                                  style={{ padding: "4px 8px", fontSize: 11 }}
                                  disabled={verifyingId === item._id}
                                  onClick={() => handleVerifyTopUp(item)}
                                >
                                  {verifyingId === item._id ? "Checking..." : "Verify status"}
                                </button>
                                {item.safepayCheckoutUrl && (
                                  <a
                                    href={item.safepayCheckoutUrl}
                                    className="ps-btn-dark"
                                    style={{ padding: "4px 8px", fontSize: 11, textDecoration: "none" }}
                                  >
                                    Pay now
                                  </a>
                                )}
                              </>
                            )}
                            {cStatus === "completed" && (
                              <button
                                type="button"
                                className="ps-btn-dark"
                                style={{ padding: "4px 8px", fontSize: 11 }}
                                onClick={() => handleDownloadReceipt(item)}
                              >
                                <Download size={12} /> Receipt
                              </button>
                            )}
                            {item.adminNote && <span style={{ color: "var(--ps-text-muted)" }}>{item.adminNote}</span>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* -------------------------------------------------------------
            ROW 4: FULL TRANSACTION LEDGER
           ------------------------------------------------------------- */}
        <section className="ps-wallet-ledger-section">
          <div className="ps-card ps-table-panel-card">
            <div className="ps-card-header-clean" style={{ marginBottom: 18, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
              <div>
                <h3 className="ps-card-title">Transaction Ledger</h3>
                <span className="ps-meta-label">FULL FINANCIAL LEDGER</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <div className="ps-filter-pills">
                  {[
                    ["all", "All"],
                    ["credit", "Credits"],
                    ["refund", "Refunds"],
                    ["debit", "Debits"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`ps-filter-pill-btn ${txFilter === key ? "active" : ""}`}
                      onClick={() => {
                        setTxFilter(key);
                        setTxPage(1);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <select
                  aria-label="Filter transactions by status"
                  className="ps-input"
                  style={{ width: "auto", minWidth: 130, height: 34, padding: "4px 10px", fontSize: 12 }}
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setTxPage(1);
                  }}
                >
                  <option value="all">All Statuses</option>
                  <option value="completed">Completed</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                </select>
              </div>
            </div>

            <div className="ps-table-wrapper">
              <table className="ps-data-table">
                <thead>
                  <tr>
                    <th style={{ width: "12%" }}>Type</th>
                    <th style={{ width: "36%" }}>Description</th>
                    <th style={{ width: "16%" }}>Task</th>
                    <th style={{ width: "14%" }}>Amount</th>
                    <th style={{ width: "10%" }}>Status</th>
                    <th style={{ width: "12%" }}>Date</th>
                  </tr>
                </thead>

                <tbody>
                  {pagedTransactions.length === 0 ? (
                    <tr>
                      <td colSpan="6" className="ps-empty-state">
                        No transaction records found.
                      </td>
                    </tr>
                  ) : (
                    pagedTransactions.map((tx) => (
                      <tr key={tx._id}>
                        <td>
                          <span
                            className={`ps-badge ${
                              tx.type === "credit" ? "completed" : "active"
                            }`}
                          >
                            {formatTransactionCategoryLabel(tx)}
                          </span>
                        </td>
                        <td style={{ color: "var(--ps-text-primary, #ffffff)", fontWeight: 500 }}>
                          <div>{tx.description}</div>
                          <div style={{ fontSize: 11, color: "var(--ps-text-muted, #64748b)", fontFamily: "monospace" }}>
                            {tx._id}
                            {tx.metadata?.verifiedAmountPkr != null && ` · Paid ${formatPkrValue(tx.metadata.verifiedAmountPkr)}`}
                          </div>
                        </td>
                        <td>
                          {tx.taskId ? (
                            <Link to={`/client/tasks/${tx.taskId}`} style={{ color: "var(--ps-cyan, #5eead4)", fontSize: 12, fontFamily: "monospace" }}>
                              Task {String(tx.taskId).slice(-8)}
                            </Link>
                          ) : tx.orderId ? (
                            <Link to={`/client/orders/${tx.orderId}`} style={{ color: "#5eead4", fontSize: 12, fontFamily: "monospace" }}>
                              Order {String(tx.orderId).slice(-8)}
                            </Link>
                          ) : (
                            <span style={{ color: "#64748b", fontSize: 12 }}>—</span>
                          )}
                        </td>
                        <td>
                          <strong
                            style={{
                              color:
                                tx.type === "credit" ? "#10b981" : "#f43f5e",
                            }}
                          >
                            {tx.type === "credit" ? "+" : "-"}
                            {tx.amount} {tx.currency === "PKR" ? "PKR" : "credits"}
                          </strong>
                          {tx.balanceBefore != null && tx.balanceAfter != null && (
                            <div style={{ fontSize: 11, color: "#94a3b8" }}>
                              {tx.balanceBefore} → {tx.balanceAfter}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className={`ps-badge ${tx.status}`}>
                            {tx.status}
                          </span>
                        </td>
                        <td style={{ color: "#92979d", fontSize: 12 }}>
                          {new Date(tx.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {filteredTransactions.length > txPageSize && (
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 14 }}>
                <button
                  type="button"
                  className="ps-btn-dark"
                  disabled={txPage <= 1}
                  onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span style={{ color: "#92979d", fontSize: 12 }}>
                  Page {txPage} of {txTotalPages}
                </span>
                <button
                  type="button"
                  className="ps-btn-dark"
                  disabled={txPage >= txTotalPages}
                  onClick={() => setTxPage((p) => Math.min(txTotalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </ClientLayout>
  );
}

export default ClientWallet;
