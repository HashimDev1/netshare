import { useCallback, useEffect, useState } from "react";
import { RefreshCw, CheckCircle2, AlertTriangle, ShieldAlert } from "lucide-react";
import AdminLayout from "../../layouts/AdminLayout";
import {
  getAdminPricingPolicy,
  updateAdminPricingPolicy,
  getAdminFinancialReport,
  getAdminReconciliationDryRun,
  applyAdminReconciliation,
} from "../../api/adminApi";
import "./AdminDataPage.css";

const fmtCredits = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
};

const SERVICE_LIST = [
  "PUBLIC_DATA_FETCH",
  "performance_testing",
  "accessibility_testing",
  "localization_testing",
  "SSL_CERTIFICATE_CHECK",
  "BROWSER_PAGE_INSPECT",
  "INTELLIGENCE_DOCUMENT_FETCH",
];

export default function AdminBilling() {
  const [tab, setTab] = useState("report");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  // Financial Report State
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [serviceType, setServiceType] = useState("all");
  const [report, setReport] = useState(null);

  // Pricing Policy State
  const [policyData, setPolicyData] = useState({ activePolicy: null, history: [] });
  const [nodeShare, setNodeShare] = useState(70);
  const [platformShare, setPlatformShare] = useState(30);
  const [pkrPerCredit, setPkrPerCredit] = useState(1);
  const [bandwidthRate, setBandwidthRate] = useState(0.5);
  const [defaultRegionMult, setDefaultRegionMult] = useState(1.1);
  const [serviceBases, setServiceBases] = useState({});
  const [regionMults, setRegionMults] = useState({});
  const [limits, setLimits] = useState({ minCreditsPerExecution: 1, maxCreditsPerExecution: 500, maxExecutionsPerTask: 100 });
  const [topUpSettings, setTopUpSettings] = useState({
    pkrPerPurchasedCredit: 1,
    minTopUpCredits: 50,
    maxTopUpCredits: 100000,
    creditPackages: [
      { credits: 100, bonusCredits: 0, label: "Starter" },
      { credits: 500, bonusCredits: 0, label: "Standard" },
      { credits: 1000, bonusCredits: 0, label: "Growth" },
      { credits: 2500, bonusCredits: 0, label: "Team" },
      { credits: 5000, bonusCredits: 0, label: "Scale" },
      { credits: 10000, bonusCredits: 0, label: "Enterprise" },
    ],
    safepayEnabled: true,
    manualTransferEnabled: true,
    fees: { safepayPercent: 0, safepayFixedPkr: 0, manualPercent: 0, manualFixedPkr: 0 },
    bankDestination: { bankName: "", accountTitle: "", accountNumber: "", iban: "", branchCode: "", instructions: "" },
  });
  const [changeNote, setChangeNote] = useState("");
  const [confirmPolicyChange, setConfirmPolicyChange] = useState(false);

  // Historical Reconciliation State
  const [reconciliation, setReconciliation] = useState(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState([]);
  const [reconcileReason, setReconcileReason] = useState("");
  const [confirmReconcile, setConfirmReconcile] = useState(false);

  const applyLoadedPayload = useCallback((repRes, polRes) => {
    setReport(repRes);
    setPolicyData(polRes);
    const p = polRes?.activePolicy;
    if (p) {
      setNodeShare(Number(p.nodeRevenueSharePercent ?? 70));
      setPlatformShare(Number(p.platformRevenueSharePercent ?? 30));
      setPkrPerCredit(Number(p.pkrPerCredit ?? 1));
      setBandwidthRate(Number(p.bandwidthCreditsPerMB ?? 0.5));
      setDefaultRegionMult(Number(p.defaultRegionMultiplier ?? 1.1));
      setServiceBases({ ...(p.serviceBaseCredits || {}) });
      setRegionMults({ ...(p.regionMultipliers || {}) });
      setLimits({ ...(p.limits || { minCreditsPerExecution: 1, maxCreditsPerExecution: 500, maxExecutionsPerTask: 100 }) });
      if (p.topUpSettings) {
        setTopUpSettings({
          pkrPerPurchasedCredit: Number(p.topUpSettings.pkrPerPurchasedCredit ?? p.pkrPerCredit ?? 1),
          minTopUpCredits: Number(p.topUpSettings.minTopUpCredits ?? 50),
          maxTopUpCredits: Number(p.topUpSettings.maxTopUpCredits ?? 100000),
          creditPackages: Array.isArray(p.topUpSettings.creditPackages) ? p.topUpSettings.creditPackages : [],
          safepayEnabled: p.topUpSettings.safepayEnabled !== false,
          manualTransferEnabled: p.topUpSettings.manualTransferEnabled !== false,
          fees: { safepayPercent: 0, safepayFixedPkr: 0, manualPercent: 0, manualFixedPkr: 0, ...(p.topUpSettings.fees || {}) },
          bankDestination: { bankName: "", accountTitle: "", accountNumber: "", iban: "", branchCode: "", instructions: "", ...(p.topUpSettings.bankDestination || {}) },
        });
      }
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [repRes, polRes] = await Promise.all([
        getAdminFinancialReport({ ...(from && { from }), ...(to && { to }), ...(serviceType !== "all" && { serviceType }) }),
        getAdminPricingPolicy(),
      ]);
      applyLoadedPayload(repRes, polRes);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load admin billing data");
    } finally {
      setLoading(false);
    }
  }, [applyLoadedPayload, from, serviceType, to]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      getAdminFinancialReport({ ...(from && { from }), ...(to && { to }), ...(serviceType !== "all" && { serviceType }) }),
      getAdminPricingPolicy(),
    ])
      .then(([repRes, polRes]) => {
        if (cancelled) return;
        setError("");
        applyLoadedPayload(repRes, polRes);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.response?.data?.message || "Failed to load admin billing data");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyLoadedPayload, from, serviceType, to]);

  const handleSavePolicy = async (e) => {
    e.preventDefault();
    setError("");
    setStatusMsg("");
    const nShare = Number(nodeShare);
    const pShare = Number(platformShare);
    if (!Number.isFinite(nShare) || !Number.isFinite(pShare) || Math.abs(nShare + pShare - 100) > 0.001) {
      setError("Node share and Platform share must total 100%.");
      return;
    }
    if (!confirmPolicyChange) {
      setError("Confirm policy publication before saving.");
      return;
    }
    setBusy(true);
    try {
      const res = await updateAdminPricingPolicy({
        nodeRevenueSharePercent: nShare,
        platformRevenueSharePercent: pShare,
        pkrPerCredit: Number(pkrPerCredit),
        bandwidthCreditsPerMB: Number(bandwidthRate),
        defaultRegionMultiplier: Number(defaultRegionMult),
        serviceBaseCredits: serviceBases,
        regionMultipliers: regionMults,
        limits,
        topUpSettings: {
          ...topUpSettings,
          pkrPerPurchasedCredit: Number(topUpSettings.pkrPerPurchasedCredit),
          minTopUpCredits: Number(topUpSettings.minTopUpCredits),
          maxTopUpCredits: Number(topUpSettings.maxTopUpCredits),
          fees: {
            safepayPercent: Number(topUpSettings.fees?.safepayPercent || 0),
            safepayFixedPkr: Number(topUpSettings.fees?.safepayFixedPkr || 0),
            manualPercent: Number(topUpSettings.fees?.manualPercent || 0),
            manualFixedPkr: Number(topUpSettings.fees?.manualFixedPkr || 0),
          },
          creditPackages: (topUpSettings.creditPackages || []).map((pkg) => ({
            credits: Number(pkg.credits),
            bonusCredits: Number(pkg.bonusCredits || 0),
            label: String(pkg.label || ""),
          })),
        },
        changeNote,
        confirmChange: true,
      });
      setStatusMsg(res?.message || "Published new pricing policy.");
      setChangeNote("");
      setConfirmPolicyChange(false);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to update pricing policy");
    } finally {
      setBusy(false);
    }
  };

  const runDryRun = async () => {
    setBusy(true);
    setError("");
    setStatusMsg("");
    try {
      const res = await getAdminReconciliationDryRun();
      setReconciliation(res);
      setSelectedTaskIds((res?.items || []).filter((i) => !i.alreadyReconciled && i.proposedAdjustment > 0).map((i) => i.taskId));
    } catch (err) {
      setError(err?.response?.data?.message || "Reconciliation audit failed");
    } finally {
      setBusy(false);
    }
  };

  const handleApplyReconciliation = async (e) => {
    e.preventDefault();
    setError("");
    setStatusMsg("");
    if (!confirmReconcile || selectedTaskIds.length === 0) {
      setError("Select at least one task and confirm authorization before applying.");
      return;
    }
    setBusy(true);
    try {
      const res = await applyAdminReconciliation({
        taskIds: selectedTaskIds,
        reason: reconcileReason,
        confirmApply: true,
      });
      setStatusMsg(`Applied ${res.appliedCount} compensating credit adjustment(s); skipped ${res.skippedCount}.`);
      setConfirmReconcile(false);
      setReconcileReason("");
      await runDryRun();
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to apply reconciliation");
    } finally {
      setBusy(false);
    }
  };

  const totals = report?.totals || {};

  return (
    <AdminLayout>
      <div className="admin-data-page" style={{ display: "grid", gap: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className={tab === "report" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setTab("report")}>
              Financial Report
            </button>
            <button type="button" className={tab === "policy" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => setTab("policy")}>
              Pricing &amp; Revenue Policy ({policyData?.activePolicy?.version || "rule-v1"})
            </button>
            <button type="button" className={tab === "reconcile" ? "ps-btn-white" : "ps-btn-dark"} onClick={() => { setTab("reconcile"); if (!reconciliation) void runDryRun(); }}>
              Historical Reconciliation
            </button>
          </div>
          <button type="button" className="ps-btn-dark" onClick={loadAll} disabled={loading || busy}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>

        {error && (
          <div className="ps-card" role="alert" style={{ padding: "10px 14px", borderColor: "rgba(244,63,94,0.45)", color: "#fda4af", display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={16} /> {error}
          </div>
        )}
        {statusMsg && (
          <div className="ps-card" role="status" style={{ padding: "10px 14px", borderColor: "rgba(16,185,129,0.45)", color: "#6ee7b7", display: "flex", alignItems: "center", gap: 8 }}>
            <CheckCircle2 size={16} /> {statusMsg}
          </div>
        )}

        {tab === "report" && (
          <>
            <div className="ps-card" style={{ padding: 16, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                From (UTC)
                <input className="ps-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                To (UTC)
                <input className="ps-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                Service
                <select className="ps-select" value={serviceType} onChange={(e) => setServiceType(e.target.value)}>
                  <option value="all">All services</option>
                  {SERVICE_LIST.map((svc) => (
                    <option key={svc} value={svc}>{svc}</option>
                  ))}
                </select>
              </label>
              <button type="button" className="ps-btn-white" onClick={loadAll} disabled={loading}>
                Apply Filter
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
              {[
                { label: "Total Eligible Execution Charges", value: `${fmtCredits(totals.totalEligibleExecutionCharges)} cr` },
                { label: "Total Node Rewards", value: `${fmtCredits(totals.totalNodeRewards)} cr` },
                { label: "Total Platform Allocations", value: `${fmtCredits(totals.totalPlatformAllocations)} cr` },
                { label: "Refunded Credits", value: `${fmtCredits(totals.refundedCredits)} cr` },
                { label: "Outstanding Reservations", value: `${fmtCredits(totals.outstandingReservations)} cr` },
                { label: "Pending Settlements", value: String(totals.pendingSettlements ?? 0) },
                {
                  label: "Withdrawable Node Earnings",
                  value: `${fmtCredits(totals.withdrawableNodeEarnings)} cr`,
                  note: `Est. ~${fmtCredits(report?.estimatedPkrEquivalents?.withdrawableNodeEarningsPkr)} PKR @ ${report?.pkrPerCredit ?? 1} PKR/cr`,
                },
              ].map((m) => (
                <div key={m.label} className="ps-card" style={{ padding: 14 }}>
                  <span style={{ fontSize: 12, color: "var(--ps-text-muted)" }}>{m.label}</span>
                  <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{m.value}</div>
                  {m.note && <div style={{ fontSize: 11.5, color: "var(--ps-text-secondary)", marginTop: 4 }}>{m.note}</div>}
                </div>
              ))}
            </div>

            {report?.ledgerNote && (
              <div className="ps-card" style={{ padding: "10px 14px", fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                {report.ledgerNote}
              </div>
            )}

            <div className="ps-card" style={{ padding: 18 }}>
              <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>Settled Execution Revenue by Service</h3>
              <div className="ps-table-wrapper">
                <table className="ps-data-table">
                  <thead>
                    <tr>
                      <th>Service</th>
                      <th>Executions</th>
                      <th>Eligible Charges</th>
                      <th>Node Rewards</th>
                      <th>Platform Allocation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(report?.byService || []).length === 0 ? (
                      <tr><td colSpan={5} style={{ textAlign: "center", color: "var(--ps-text-muted)" }}>No settled executions in selected period.</td></tr>
                    ) : (
                      report.byService.map((row) => (
                        <tr key={row.serviceType}>
                          <td>{row.serviceType}</td>
                          <td>{row.executionsCount}</td>
                          <td>{fmtCredits(row.eligibleCharges)} cr</td>
                          <td style={{ color: "var(--ps-emerald)" }}>{fmtCredits(row.nodeRewards)} cr</td>
                          <td>{fmtCredits(row.platformAllocations)} cr</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {tab === "policy" && (
          <form className="ps-card" style={{ padding: 20, display: "grid", gap: 16 }} onSubmit={handleSavePolicy}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16 }}>Revenue Sharing &amp; Dynamic Pricing Policy</h3>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                Publishing creates a new versioned policy. Existing accepted task quotes and active monitoring budgets retain their locked original quote.
              </p>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                Node Revenue Share (%)
                <input
                  className="ps-input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={nodeShare}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setNodeShare(v);
                    if (Number.isFinite(v) && v >= 0 && v <= 100) {
                      setPlatformShare(Number((100 - v).toFixed(2)));
                    }
                  }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                Platform Revenue Share (%)
                <input
                  className="ps-input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={platformShare}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setPlatformShare(v);
                    if (Number.isFinite(v) && v >= 0 && v <= 100) {
                      setNodeShare(Number((100 - v).toFixed(2)));
                    }
                  }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                PKR per Credit (Conversion Rate)
                <input className="ps-input" type="number" min="0.01" step="0.01" value={pkrPerCredit} onChange={(e) => setPkrPerCredit(e.target.value)} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                Bandwidth Rate (credits/MB)
                <input className="ps-input" type="number" min="0" step="0.1" value={bandwidthRate} onChange={(e) => setBandwidthRate(e.target.value)} />
              </label>
            </div>

            <div>
              <h4 style={{ margin: "0 0 8px", fontSize: 13.5 }}>Service Base Credits per Execution</h4>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
                {Object.entries(serviceBases).map(([svc, val]) => (
                  <label key={svc} style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    {svc}
                    <input
                      className="ps-input"
                      type="number"
                      min="1"
                      max="500"
                      step="1"
                      value={val}
                      onChange={(e) => setServiceBases({ ...serviceBases, [svc]: Number(e.target.value) })}
                    />
                  </label>
                ))}
              </div>
            </div>

            <div>
              <h4 style={{ margin: "0 0 8px", fontSize: 13.5 }}>Regional Multipliers &amp; Limits</h4>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
                {Object.entries(regionMults).map(([reg, val]) => (
                  <label key={reg} style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Region: {reg}
                    <input
                      className="ps-input"
                      type="number"
                      min="0.1"
                      max="10"
                      step="0.05"
                      value={val}
                      onChange={(e) => setRegionMults({ ...regionMults, [reg]: Number(e.target.value) })}
                    />
                  </label>
                ))}
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Default Region Multiplier
                  <input className="ps-input" type="number" min="0.1" max="10" step="0.05" value={defaultRegionMult} onChange={(e) => setDefaultRegionMult(e.target.value)} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Min Credits / Exec
                  <input className="ps-input" type="number" min="1" value={limits.minCreditsPerExecution ?? 1} onChange={(e) => setLimits({ ...limits, minCreditsPerExecution: Number(e.target.value) })} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Max Credits / Exec
                  <input className="ps-input" type="number" min="1" value={limits.maxCreditsPerExecution ?? 500} onChange={(e) => setLimits({ ...limits, maxCreditsPerExecution: Number(e.target.value) })} />
                </label>
              </div>
            </div>

            <div style={{ paddingTop: 14, borderTop: "1px solid var(--ps-border-subtle)", display: "grid", gap: 12 }}>
              <div>
                <h4 style={{ margin: 0, fontSize: 14 }}>Add Funds &amp; Credit Purchase Settings</h4>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--ps-text-muted)" }}>
                  Configure credit purchase pricing separately from node payout rates, along with Safepay and Manual Bank Transfer destination details.
                </p>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Purchase Rate (PKR / credit)
                  <input className="ps-input" type="number" min="0.01" step="0.01" value={topUpSettings.pkrPerPurchasedCredit} onChange={(e) => setTopUpSettings({ ...topUpSettings, pkrPerPurchasedCredit: e.target.value })} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Min Top-Up Credits
                  <input className="ps-input" type="number" min="1" step="1" value={topUpSettings.minTopUpCredits} onChange={(e) => setTopUpSettings({ ...topUpSettings, minTopUpCredits: e.target.value })} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Max Top-Up Credits
                  <input className="ps-input" type="number" min="1" step="1" value={topUpSettings.maxTopUpCredits} onChange={(e) => setTopUpSettings({ ...topUpSettings, maxTopUpCredits: e.target.value })} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Safepay Fee (%)
                  <input className="ps-input" type="number" min="0" max="50" step="0.1" value={topUpSettings.fees?.safepayPercent ?? 0} onChange={(e) => setTopUpSettings({ ...topUpSettings, fees: { ...topUpSettings.fees, safepayPercent: e.target.value } })} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Safepay Fixed Fee (PKR)
                  <input className="ps-input" type="number" min="0" step="1" value={topUpSettings.fees?.safepayFixedPkr ?? 0} onChange={(e) => setTopUpSettings({ ...topUpSettings, fees: { ...topUpSettings.fees, safepayFixedPkr: e.target.value } })} />
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                  Manual Transfer Fee (PKR)
                  <input className="ps-input" type="number" min="0" step="1" value={topUpSettings.fees?.manualFixedPkr ?? 0} onChange={(e) => setTopUpSettings({ ...topUpSettings, fees: { ...topUpSettings.fees, manualFixedPkr: e.target.value } })} />
                </label>
              </div>

              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 12.5 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input type="checkbox" checked={topUpSettings.safepayEnabled} onChange={(e) => setTopUpSettings({ ...topUpSettings, safepayEnabled: e.target.checked })} />
                  Enable Online Payment (Safepay)
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input type="checkbox" checked={topUpSettings.manualTransferEnabled} onChange={(e) => setTopUpSettings({ ...topUpSettings, manualTransferEnabled: e.target.checked })} />
                  Enable Manual Bank Transfer
                </label>
              </div>

              <div>
                <h5 style={{ margin: "0 0 6px", fontSize: 12.5 }}>Credit Packages (Credits / Promo Bonus / Label)</h5>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
                  {(topUpSettings.creditPackages || []).map((pkg, idx) => (
                    <div key={idx} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(95px, 1fr))", gap: 6 }}>
                      <input
                        className="ps-input"
                        type="number"
                        min="1"
                        title="Credits"
                        value={pkg.credits}
                        onChange={(e) => {
                          const next = [...topUpSettings.creditPackages];
                          next[idx] = { ...pkg, credits: Number(e.target.value) };
                          setTopUpSettings({ ...topUpSettings, creditPackages: next });
                        }}
                      />
                      <input
                        className="ps-input"
                        type="number"
                        min="0"
                        title="Bonus credits"
                        placeholder="Bonus"
                        value={pkg.bonusCredits ?? 0}
                        onChange={(e) => {
                          const next = [...topUpSettings.creditPackages];
                          next[idx] = { ...pkg, bonusCredits: Number(e.target.value) };
                          setTopUpSettings({ ...topUpSettings, creditPackages: next });
                        }}
                      />
                      <input
                        className="ps-input"
                        type="text"
                        title="Label"
                        value={pkg.label || ""}
                        onChange={(e) => {
                          const next = [...topUpSettings.creditPackages];
                          next[idx] = { ...pkg, label: e.target.value };
                          setTopUpSettings({ ...topUpSettings, creditPackages: next });
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h5 style={{ margin: "0 0 6px", fontSize: 12.5 }}>Manual Bank Transfer Destination (Shown to Customers Before Receipt Upload)</h5>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Bank Name
                    <input className="ps-input" placeholder="e.g. Meezan Bank" value={topUpSettings.bankDestination?.bankName || ""} onChange={(e) => setTopUpSettings({ ...topUpSettings, bankDestination: { ...topUpSettings.bankDestination, bankName: e.target.value } })} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Account Title
                    <input className="ps-input" placeholder="e.g. NetShare Technologies" value={topUpSettings.bankDestination?.accountTitle || ""} onChange={(e) => setTopUpSettings({ ...topUpSettings, bankDestination: { ...topUpSettings.bankDestination, accountTitle: e.target.value } })} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Account Number
                    <input className="ps-input" placeholder="Account Number" value={topUpSettings.bankDestination?.accountNumber || ""} onChange={(e) => setTopUpSettings({ ...topUpSettings, bankDestination: { ...topUpSettings.bankDestination, accountNumber: e.target.value } })} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    IBAN
                    <input className="ps-input" placeholder="PK..." value={topUpSettings.bankDestination?.iban || ""} onChange={(e) => setTopUpSettings({ ...topUpSettings, bankDestination: { ...topUpSettings.bankDestination, iban: e.target.value } })} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Branch Code (Optional)
                    <input className="ps-input" value={topUpSettings.bankDestination?.branchCode || ""} onChange={(e) => setTopUpSettings({ ...topUpSettings, bankDestination: { ...topUpSettings.bankDestination, branchCode: e.target.value } })} />
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    Transfer Instructions
                    <input className="ps-input" placeholder="Include your reference code" value={topUpSettings.bankDestination?.instructions || ""} onChange={(e) => setTopUpSettings({ ...topUpSettings, bankDestination: { ...topUpSettings.bankDestination, instructions: e.target.value } })} />
                  </label>
                </div>
              </div>
            </div>

            <div style={{ display: "grid", gap: 10 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                Audit Change Note (required)
                <input className="ps-input" required minLength={5} maxLength={500} placeholder="Explain why pricing or revenue split is changing" value={changeNote} onChange={(e) => setChangeNote(e.target.value)} />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                <input type="checkbox" checked={confirmPolicyChange} onChange={(e) => setConfirmPolicyChange(e.target.checked)} />
                Confirm new versioned policy publication (applies prospectively only)
              </label>
              <div>
                <button type="submit" className="ps-btn-white" disabled={busy}>
                  {busy ? "Publishing..." : "Publish New Policy Version"}
                </button>
              </div>
            </div>

            {(policyData?.history || []).length > 0 && (
              <div style={{ paddingTop: 12, borderTop: "1px solid var(--ps-border-subtle)" }}>
                <h4 style={{ margin: "0 0 8px", fontSize: 13.5 }}>Policy Version History</h4>
                <div style={{ display: "grid", gap: 6, fontSize: 12.5 }}>
                  {policyData.history.map((item) => (
                    <div key={item._id} style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                      <span>
                        <strong>{item.version}</strong> {item.isActive ? "(Active)" : ""} · Node {item.nodeRevenueSharePercent}% / Platform {item.platformRevenueSharePercent}% · {item.changeNote}
                      </span>
                      <span style={{ color: "var(--ps-text-muted)" }}>{new Date(item.createdAt).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>
        )}

        {tab === "reconcile" && (
          <div className="ps-card" style={{ padding: 20, display: "grid", gap: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>Historical Reward Reconciliation (Dry-Run &amp; Authorized Adjustment)</h3>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                  Audits underpaid settled tasks without mutating original ledger records or recharging clients.
                </p>
              </div>
              <button type="button" className="ps-btn-dark" onClick={runDryRun} disabled={busy}>
                <RefreshCw size={14} /> Run Dry-Run Audit
              </button>
            </div>

            {reconciliation && (
              <>
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 13 }}>
                  <span>Audited: <strong>{reconciliation.auditedTasksCount}</strong></span>
                  <span>Underpaid found: <strong>{reconciliation.underpaidCount}</strong></span>
                  <span>Proposed compensation pool: <strong style={{ color: "var(--ps-emerald)" }}>{fmtCredits(reconciliation.totalProposedAdjustmentCredits)} cr</strong></span>
                </div>

                <div className="ps-table-wrapper">
                  <table className="ps-data-table">
                    <thead>
                      <tr>
                        <th>Select</th>
                        <th>Task ID</th>
                        <th>Service</th>
                        <th>Client Charge</th>
                        <th>Original Reward</th>
                        <th>Proposed (70%)</th>
                        <th>Adjustment</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(reconciliation.items || []).map((item) => (
                        <tr key={item.taskId}>
                          <td>
                            <input
                              type="checkbox"
                              disabled={item.alreadyReconciled || item.proposedAdjustment <= 0}
                              checked={selectedTaskIds.includes(item.taskId)}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedTaskIds([...selectedTaskIds, item.taskId]);
                                else setSelectedTaskIds(selectedTaskIds.filter((x) => x !== item.taskId));
                              }}
                            />
                          </td>
                          <td><code>{item.taskId.slice(-8)}</code></td>
                          <td>{item.serviceType}</td>
                          <td>{fmtCredits(item.originalClientCharge)} cr</td>
                          <td>{fmtCredits(item.originalNodeReward)} cr ({item.originalPaidSharePercent}%)</td>
                          <td>{fmtCredits(item.proposedCorrectedNodeReward)} cr</td>
                          <td style={{ color: "var(--ps-emerald)" }}>+{fmtCredits(item.proposedAdjustment)} cr</td>
                          <td>{item.alreadyReconciled ? "Reconciled" : "Pending Auth"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {(reconciliation.items || []).some((i) => !i.alreadyReconciled && i.proposedAdjustment > 0) && (
                  <form onSubmit={handleApplyReconciliation} style={{ display: "grid", gap: 10, paddingTop: 12, borderTop: "1px solid var(--ps-border-subtle)" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#fcd34d" }}>
                      <ShieldAlert size={16} /> Compensating credits are funded by <code>platform_reconciliation_reserve</code>; customers are never recharged.
                    </div>
                    <input
                      className="ps-input"
                      required
                      minLength={5}
                      placeholder="Authorization reason for compensating historical underpaid executions"
                      value={reconcileReason}
                      onChange={(e) => setReconcileReason(e.target.value)}
                    />
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                      <input type="checkbox" checked={confirmReconcile} onChange={(e) => setConfirmReconcile(e.target.checked)} />
                      Authorize idempotent compensating adjustment for {selectedTaskIds.length} selected task(s)
                    </label>
                    <div>
                      <button type="submit" className="ps-btn-white" disabled={busy || selectedTaskIds.length === 0}>
                        {busy ? "Applying..." : "Apply Compensating Adjustments"}
                      </button>
                    </div>
                  </form>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
