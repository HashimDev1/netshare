import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowUpFromLine,
  Calendar,
  Download,
  Plus,
  X,
} from "lucide-react";
import NodeLayout from "../../layouts/NodeLayout";
import StatsCard from "../../components/common/StatsCard";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import ErrorMessage from "../../components/common/ErrorMessage";
import AddFundsModal from "../../components/wallet/AddFundsModal";
import { getNodeTransactions, getNodeDashboard } from "../../api/nodeApi";
import { downloadTopUpReceipt, getMyTopUps, verifyMyTopUp } from "../../api/walletApi";
import axiosInstance from "../../api/axiosInstance";
import { useSocket } from "../../context/socketState";
import {
  formatPkrValue,
  formatTopUpStatusLabel,
  formatTransactionCategoryLabel,
} from "../client/walletViewHelpers";
import "./NodeWallet.css";

const formatCredits = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  const rounded = Math.round(num * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
};

function NodeWallet() {
  const { socket } = useSocket();
  const [walletData, setWalletData] = useState(null);
  const [dashboardData, setDashboardData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [withdrawals, setWithdrawals] = useState([]);
  const [topUps, setTopUps] = useState([]);
  const [purchasedCredits, setPurchasedCredits] = useState(0);
  const [eligibleBalance, setEligibleBalance] = useState(0);
  const [pkrPerCredit, setPkrPerCredit] = useState(1);
  const [estimatedPkrValue, setEstimatedPkrValue] = useState(0);
  const [withdrawalForm, setWithdrawalForm] = useState({ amount: "", method: "bank_transfer", accountDetails: "" });
  const [withdrawalMessage, setWithdrawalMessage] = useState("");
  const [withdrawalBusy, setWithdrawalBusy] = useState(false);
  const [withdrawalOpen, setWithdrawalOpen] = useState(false);
  const [addFundsOpen, setAddFundsOpen] = useState(false);
  const [topUpMessage, setTopUpMessage] = useState("");

  const fetchData = async () => {
    try {
      setError("");
      const [txRes, dashRes, walletRes, withdrawalRes, topUpRes] = await Promise.all([
        getNodeTransactions(),
        getNodeDashboard().catch(() => null),
        axiosInstance.get("/wallet"),
        axiosInstance.get("/wallet/withdrawals"),
        getMyTopUps().catch(() => ({ requests: [] })),
      ]);
      setWalletData(txRes);
      setDashboardData(dashRes);
      setEligibleBalance(walletRes.data.eligibleWithdrawalBalance || 0);
      setPurchasedCredits(Number(walletRes.data.purchasedCredits ?? walletRes.data.wallet?.purchasedCredits ?? 0));
      setPkrPerCredit(Number(walletRes.data.pkrPerCredit || 1));
      setEstimatedPkrValue(Number(walletRes.data.estimatedPkrValue || 0));
      setWithdrawals(withdrawalRes.data.requests || []);
      setTopUps(topUpRes.requests || []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load wallet data");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(fetchData, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const sync = () => {
      void fetchData();
    };
    socket.on("wallet:updated", sync);
    return () => socket.off("wallet:updated", sync);
  }, [socket]);

  const submitWithdrawal = async (event) => {
    event.preventDefault();
    setWithdrawalBusy(true);
    setWithdrawalMessage("");
    try {
      await axiosInstance.post("/wallet/withdrawals", {
        amount: Number(withdrawalForm.amount), method: withdrawalForm.method,
        accountDetails: withdrawalForm.accountDetails,
      });
      setWithdrawalMessage("Withdrawal submitted. Eligible credits are reserved while an admin reviews it.");
      setWithdrawalForm({ amount: "", method: "bank_transfer", accountDetails: "" });
      await fetchData();
      setWithdrawalOpen(false);
    } catch (err) {
      setWithdrawalMessage(err.response?.data?.message || "Withdrawal request failed");
    } finally {
      setWithdrawalBusy(false);
    }
  };

  if (loading) {
    return (
      <NodeLayout>
        <LoadingSpinner text="Retrieving earnings and wallet ledger..." />
      </NodeLayout>
    );
  }

  const transactions = walletData?.transactions || [];

  return (
    <NodeLayout>
      <div className="node-wallet-page">
        {error && <ErrorMessage message={error} onRetry={fetchData} />}

        {/* Top Earnings Overview Cards */}
        <div className="wallet-metrics-grid">
          <StatsCard
            title="Current Credit Balance"
            value={`${formatCredits(walletData?.balance)} Credits`}
            subtitle={`Purchased: ${formatCredits(purchasedCredits)} · Available for tasks & marketplace`}
            badge="Available"
            badgeType="success"
            color="green"
          />

          <StatsCard
            title="Today's Earnings"
            value={`+${formatCredits(dashboardData?.creditsEarned)} Credits`}
            subtitle="Accrued from completed tasks today"
            badge="Today"
            badgeType="success"
            color="blue"
          />

          <StatsCard
            title="Lifetime Total Earned"
            value={`${formatCredits(walletData?.earnedCredits ?? walletData?.balance)} Credits`}
            subtitle={`Cumulative task rewards (est. ~${formatCredits(estimatedPkrValue)} PKR withdrawable @ ${formatCredits(pkrPerCredit)} PKR/cr)`}
            badge="Cumulative"
            badgeType="neutral"
            color="purple"
          />
        </div>

        <section className="withdrawal-action-card">
          <div className="withdrawal-action-copy">
            <span className="withdrawal-eyebrow">MANUAL ADMIN PAYOUT PROCESSING</span>
            <strong>{formatCredits(eligibleBalance)} credits</strong>
            <p>Only eligible task earnings can be withdrawn (est. ~{formatCredits(estimatedPkrValue)} PKR at {formatCredits(pkrPerCredit)} PKR/credit). Node withdrawals require manual admin processing and are separate from Safepay client checkout.</p>
            {withdrawalMessage && <p className="withdrawal-feedback" role="status">{withdrawalMessage}</p>}
            {topUpMessage && <p className="withdrawal-feedback" role="status">{topUpMessage}</p>}
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="ps-btn-white"
              onClick={() => { setTopUpMessage(""); setAddFundsOpen(true); }}
            >
              <Plus size={16} /> Add Funds
            </button>
            <button
              type="button"
              className="withdrawal-open-btn"
              onClick={() => { setWithdrawalMessage(""); setWithdrawalOpen(true); }}
              disabled={eligibleBalance <= 0}
            >
              <ArrowUpFromLine size={16} /> Withdraw
            </button>
          </div>
        </section>

        <AddFundsModal
          open={addFundsOpen}
          onClose={() => setAddFundsOpen(false)}
          currentBalance={walletData?.balance ?? 0}
          resultBasePath="/node/wallet/topup/result"
          onManualSubmitted={() => {
            setTopUpMessage("Your payment request has been submitted for verification.");
            void fetchData();
          }}
        />

        {topUps.length > 0 && (
          <div className="wallet-ledger-card payment-panel">
            <div className="ledger-header">
              <div className="ledger-title-wrap">
                <h3>Credit Purchase &amp; Top-Up History</h3>
              </div>
              <span className="total-tx-pill">{topUps.length} Top-Ups</span>
            </div>
            <ul className="payment-history">
              {topUps.map((item) => {
                const cStatus = item.canonicalStatus || item.status;
                return (
                  <li key={item._id} style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <span>
                      <strong>+{formatCredits(item.totalCreditsToReceive ?? item.amount)} credits</strong>
                      {item.expectedAmountPkr != null && ` (${formatPkrValue(item.verifiedAmountPkr ?? item.expectedAmountPkr)})`}
                      {" · "}
                      {item.paymentMethod?.replace(/_/g, " ")}
                      {" · "}
                      <code>{item.topUpReference || item.referenceNumber}</code>
                    </span>
                    <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                      <span className={`withdrawal-status ${cStatus}`}>{formatTopUpStatusLabel(cStatus)}</span>
                      {item.paymentProvider === "safepay" && ["pending_payment", "processing", "failed"].includes(cStatus) && (
                        <button
                          type="button"
                          className="ps-btn-dark"
                          style={{ padding: "2px 8px", fontSize: 11 }}
                          onClick={async () => {
                            await verifyMyTopUp(item._id);
                            await fetchData();
                          }}
                        >
                          Verify
                        </button>
                      )}
                      {cStatus === "completed" && (
                        <button
                          type="button"
                          className="ps-btn-dark"
                          style={{ padding: "2px 8px", fontSize: 11 }}
                          onClick={async () => {
                            const blob = await downloadTopUpReceipt(item._id);
                            const url = URL.createObjectURL(blob);
                            const link = document.createElement("a");
                            link.href = url;
                            link.download = `topup-receipt-${item.topUpReference || item._id}.txt`;
                            link.click();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                        >
                          <Download size={12} /> Receipt
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="wallet-ledger-card payment-panel">
          <div className="ledger-header">
            <div className="ledger-title-wrap">
              <h3>Withdrawal History</h3>
            </div>
            <span className="total-tx-pill">{withdrawals.length} Requests</span>
          </div>
          {withdrawals.length === 0 ? (
            <p className="withdrawal-empty">No withdrawal requests yet.</p>
          ) : (
            <ul className="payment-history">
              {withdrawals.map((item) => (
                <li key={item._id}>
                  <strong>{item.amount} credits</strong>
                  <span>{item.method.replaceAll("_", " ")}</span>
                  <span className={`withdrawal-status ${item.status}`}>{item.status}</span>
                  {item.adminNote && <small>{item.adminNote}</small>}
                </li>
              ))}
            </ul>
          )}
        </div>

        {withdrawalOpen && (
          <div
            className="withdrawal-modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setWithdrawalOpen(false);
            }}
          >
            <section className="withdrawal-modal" role="dialog" aria-modal="true" aria-labelledby="withdrawal-modal-title">
              <div className="withdrawal-modal-header">
                <div>
                  <span className="withdrawal-eyebrow">MANUAL ADMIN PAYOUT REQUEST</span>
                  <h2 id="withdrawal-modal-title">Withdraw credits</h2>
                  <p>{formatCredits(eligibleBalance)} eligible credits available · Processed manually by admin</p>
                </div>
                <button type="button" className="withdrawal-close-btn" aria-label="Close withdrawal form" onClick={() => setWithdrawalOpen(false)}>
                  <X size={18} />
                </button>
              </div>
              <form className="payment-form withdrawal-form" onSubmit={submitWithdrawal}>
                <label>
                  Credits to withdraw
                  <input type="number" min="1" max={eligibleBalance} step="0.01" required value={withdrawalForm.amount} onChange={(event) => setWithdrawalForm({ ...withdrawalForm, amount: event.target.value })} />
                </label>
                <label>
                  Payment method
                  <select value={withdrawalForm.method} onChange={(event) => setWithdrawalForm({ ...withdrawalForm, method: event.target.value })}>
                    <option value="bank_transfer">Bank transfer</option>
                    <option value="easypaisa">Easypaisa</option>
                    <option value="jazzcash">JazzCash</option>
                  </select>
                </label>
                <label>
                  Account details
                  <input required minLength="5" maxLength="120" autoComplete="off" placeholder="Account number or wallet details" value={withdrawalForm.accountDetails} onChange={(event) => setWithdrawalForm({ ...withdrawalForm, accountDetails: event.target.value })} />
                </label>
                {withdrawalMessage && <p className="withdrawal-feedback" role="alert">{withdrawalMessage}</p>}
                <div className="withdrawal-modal-actions">
                  <button type="button" className="withdrawal-cancel-btn" onClick={() => setWithdrawalOpen(false)}>Cancel</button>
                  <button type="submit" className="withdrawal-submit-btn" disabled={withdrawalBusy || eligibleBalance <= 0}>
                    {withdrawalBusy ? "Submitting..." : "Submit withdrawal"}
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}
        {/* Marketplace Promotion Banner */}
        <div className="marketplace-promo-banner">
          <div className="promo-text">
            <div>
              <h3>Redeem Your Credits for Digital Rewards</h3>
              <p>
                Convert your earned sharing credits into software subscriptions,
                digital developer tools, and gift vouchers in the NetShare Marketplace.
              </p>
            </div>
          </div>

          <Link to="/node/marketplace" className="browse-marketplace-btn">
            Browse Marketplace
          </Link>
        </div>

        {/* Transaction History Ledger */}
        <div className="wallet-ledger-card">
          <div className="ledger-header">
            <div className="ledger-title-wrap">
              <h3>Earnings & Credit Ledger</h3>
            </div>
            <span className="total-tx-pill">
              {transactions.length} Recorded Transactions
            </span>
          </div>

          {transactions.length === 0 ? (
            <div className="no-transactions-state">
              <p>No transactions found. Complete testing tasks to earn your first credits!</p>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Description</th>
                    <th>Date & Time</th>
                    <th>Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((tx) => {
                    const isCredit = tx.type === "credit";
                    return (
                      <tr key={tx._id}>
                        <td>
                          <div className="tx-type-pill">
                            {isCredit ? (
                              <span className="pill-credit">
                                <ArrowDownLeft size={13} /> {formatTransactionCategoryLabel(tx)}
                              </span>
                            ) : (
                              <span className="pill-debit">
                                <ArrowUpRight size={13} /> {formatTransactionCategoryLabel(tx)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="tx-desc-cell">
                          <div>{tx.description || "Task completion reward"}</div>
                          {tx.orderId && (
                            <Link
                              to={`/node/orders/${tx.orderId}`}
                              style={{ color: "var(--ps-cyan)", fontSize: 12, display: "inline-block", marginTop: 2 }}
                            >
                              View Order ({String(tx.orderId).slice(-8)})
                            </Link>
                          )}
                        </td>
                        <td className="tx-date-cell">
                          <span className="date-icon-wrap">
                            <Calendar size={13} />
                            {new Date(tx.createdAt).toLocaleString()}
                          </span>
                        </td>
                        <td className="tx-amount-cell">
                          <span
                            className={
                              isCredit ? "amount-credit" : "amount-debit"
                            }
                          >
                            {isCredit ? "+" : "-"}
                            {tx.amount} Credits
                          </span>
                          {tx.balanceBefore != null && tx.balanceAfter != null && (
                            <div style={{ fontSize: 11, color: "var(--ps-text-muted)" }}>
                              {tx.balanceBefore} → {tx.balanceAfter}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className="tx-status-tag">Completed</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </NodeLayout>
  );
}

export default NodeWallet;
