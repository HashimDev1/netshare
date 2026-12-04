import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ShieldCheck,
  Zap,
  Globe,
  Activity,
  Layers,
  ShieldAlert,
  Info,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import {
  formatRegionOptionLabel,
  getAvailableCountries,
  pickLiveTargetRegion,
} from "../../utils/regionOptions";
import {
  isRegionalUptimeMonitorEnabled,
  validateRegionalUptimeInput,
  generateUptimeIdempotencyKey,
  UPTIME_MONITOR_LIMITS,
} from "./regionalUptimeView";
import "./CreateUptimeMonitor.css";

const INTERVAL_PRESETS = [5, 15, 30, 60, 360, 1440];

function CreateUptimeMonitor() {
  const navigate = useNavigate();
  const availability = useRegionAvailability();

  const [form, setForm] = useState({
    targetUrl: "",
    targetRegion: "",
    expectedStatusCode: 200,
    intervalMinutes: 15,
    maxRuns: 50,
    creditBudget: 500,
  });

  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion);

  const [fieldErrors, setFieldErrors] = useState({});
  const [walletBalance, setWalletBalance] = useState(null);
  const [perRunCredits, setPerRunCredits] = useState(10);
  const [pricingLoading, setPricingLoading] = useState(false);
  const [pricingError, setPricingError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(false);
  const [loadingCapabilities, setLoadingCapabilities] = useState(true);

  // Check capability
  useEffect(() => {
    let active = true;
    axiosInstance
      .get("/tasks/capabilities")
      .then((res) => {
        if (active) {
          setFeatureEnabled(isRegionalUptimeMonitorEnabled(res.data));
          setLoadingCapabilities(false);
        }
      })
      .catch(() => {
        if (active) {
          setFeatureEnabled(false);
          setLoadingCapabilities(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Fetch wallet balance
  useEffect(() => {
    let active = true;
    axiosInstance
      .get("/wallet")
      .then((res) => {
        if (active && res.data?.wallet) {
          setWalletBalance(res.data.wallet.balance);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Fetch price estimate for 1 execution in target region
  useEffect(() => {
    if (!activeRegion) return;
    const controller = new AbortController();
    let active = true;

    void Promise.resolve().then(() => {
      if (!active) return;
      setPricingLoading(true);
      setPricingError("");

      axiosInstance
        .post(
          "/tasks/estimate",
          { targetRegion: activeRegion, executionLimit: 1 },
          { signal: controller.signal }
        )
        .then((res) => {
          if (!active) return;
          const cost = res.data?.quote?.totalCredits;
          if (Number.isInteger(cost) && cost > 0) {
            setPerRunCredits(cost);
            // Auto-adjust default budget if it falls outside bounds
            setForm((prev) => {
              const calculatedMax = cost * prev.maxRuns;
              if (prev.creditBudget < cost) {
                return { ...prev, creditBudget: cost };
              }
              if (prev.creditBudget > calculatedMax) {
                return { ...prev, creditBudget: calculatedMax };
              }
              return prev;
            });
          }
        })
        .catch((err) => {
          if (active && err.name !== "CanceledError") {
            setPricingError("Unable to retrieve pricing estimate for this region.");
          }
        })
        .finally(() => {
          if (active) {
            setPricingLoading(false);
          }
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeRegion]);

  const minRequiredBudget = perRunCredits;

  const handleChange = (field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === "maxRuns") {
        const runs = Number(value);
        if (Number.isInteger(runs) && runs > 0) {
          const maxAllowed = Math.min(
            UPTIME_MONITOR_LIMITS.maxBudgetCredits,
            perRunCredits * runs
          );
          if (next.creditBudget > maxAllowed) {
            next.creditBudget = maxAllowed;
          }
        }
      }
      return next;
    });

    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const updated = { ...prev };
        delete updated[field];
        return updated;
      });
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!featureEnabled) {
      setSubmitError("Regional Uptime Monitoring is disabled by backend policy.");
      return;
    }

    const { valid, errors } = validateRegionalUptimeInput({ ...form, targetRegion: activeRegion }, perRunCredits);
    if (!valid) {
      setFieldErrors(errors);
      return;
    }

    if (walletBalance !== null && walletBalance < form.creditBudget) {
      setSubmitError(
        `Insufficient wallet balance. You have ${walletBalance} credits, but this monitor requires a budget of ${form.creditBudget} credits.`
      );
      return;
    }

    try {
      setSubmitting(true);
      setSubmitError("");
      const idempotencyKey = generateUptimeIdempotencyKey();

      const res = await axiosInstance.post(
        "/uptime-monitors",
        {
          targetUrl: form.targetUrl.trim(),
          targetRegion: activeRegion,
          expectedStatusCode: Number(form.expectedStatusCode),
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
        },
        {
          headers: {
            "Idempotency-Key": idempotencyKey,
          },
        }
      );

      const monitorId = res.data?.monitor?._id;
      if (monitorId) {
        navigate(`/client/uptime-monitors/${monitorId}`);
      } else {
        navigate("/client/uptime-monitors");
      }
    } catch (err) {
      setSubmitError(
        err.response?.data?.message ||
        err.message ||
        "Failed to schedule regional uptime monitor."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const estimatedRunsCovered = perRunCredits > 0 ? Math.floor(form.creditBudget / perRunCredits) : 0;
  const isBudgetSufficientForMaxRuns = estimatedRunsCovered >= form.maxRuns;
  const hasEnoughWalletBalance = walletBalance === null || walletBalance >= form.creditBudget;

  return (
    <ClientLayout
      pageTitle="Create Uptime Monitor"
      pageSubtitle=""
    >
      <div className="ps-submit-page create-uptime-page">
        {/* Top Header Row matching NetShare style */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Create Regional Uptime Monitor</h1>
            <p className="ps-page-subtitle">
              Configure automated synthetic health checks across geographic edge nodes.
            </p>
          </div>

          <Link to="/client/uptime-monitors" className="ps-btn-dark">
            <ArrowLeft size={15} />
            <span>Back to Monitors</span>
          </Link>
        </div>

        {/* Feature Gating Alert */}
        {!loadingCapabilities && !featureEnabled && (
          <div className="ps-alert error" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Regional Uptime Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  Service creation is unavailable because <code>REGIONAL_UPTIME_MONITOR_ENABLED</code> is false on the server.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Form and Sidebar Grid */}
        <div className="create-uptime-grid">
          {/* Main Form Card */}
          <div className="ps-card ps-submit-form-card create-uptime-form-card">
            <div className="ps-submit-form-header">
              <div className="ps-submit-form-heading">
                <span className="ps-submit-form-icon">
                  <Activity size={17} />
                </span>
                <div>
                  <span className="ps-submit-form-kicker">UPTIME CONFIGURATION</span>
                  <h2>Set up synthetic endpoint monitoring</h2>
                </div>
              </div>
              <span className="ps-submit-form-badge">PUBLIC HTTPS ONLY</span>
            </div>

            {submitError && <div className="ps-alert error">{submitError}</div>}
            {pricingError && <div className="ps-alert error">{pricingError}</div>}

            <form onSubmit={handleSubmit} noValidate>
              {/* Target URL */}
              <div className="ps-form-group">
                <label htmlFor="targetUrl">
                  Target Endpoint URL <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                </label>
                <div className="ps-input-with-icon">
                  <Globe size={15} className="ps-field-icon" />
                  <input
                    id="targetUrl"
                    type="url"
                    placeholder="https://api.example.com/health"
                    value={form.targetUrl}
                    onChange={(e) => handleChange("targetUrl", e.target.value)}
                    className="ps-input"
                    style={{ paddingLeft: 40 }}
                    disabled={!featureEnabled || submitting}
                    required
                  />
                </div>
                <small>Must be a public HTTPS URL on standard port 443 without credentials.</small>
                {fieldErrors.targetUrl && (
                  <span className="uptime-field-error-msg">{fieldErrors.targetUrl}</span>
                )}
              </div>

              {/* 2-Column: Region & Expected Status */}
              <div className="uptime-two-col-row">
                <div className="ps-form-group">
                  <label htmlFor="targetRegion">
                    Geographic Region <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                  </label>
                  <select
                    id="targetRegion"
                    value={activeRegion}
                    onChange={(e) => handleChange("targetRegion", e.target.value)}
                    className="ps-select"
                    disabled={!featureEnabled || submitting || !hasAvailableCountry}
                  >
                    {availability.regions?.length > 0 ? (
                      availability.regions.map((country) => {
                        const name = country.countryName || country.region;
                        return (
                          <option
                            key={country.countryCode || name}
                            value={name}
                            disabled={!country.available}
                          >
                            {formatRegionOptionLabel(country)}
                          </option>
                        );
                      })
                    ) : (
                      <option value="">
                        {availability.loading
                          ? "Checking live node countries..."
                          : "No verified node countries currently online"}
                      </option>
                    )}
                  </select>
                  {!availability.loading && !hasAvailableCountry ? (
                    <small style={{ color: "#f59e0b" }}>
                      No eligible verified nodes are currently connected in any country. Connect an Android node to unlock monitor creation.
                    </small>
                  ) : (
                    <small>Decentralized nodes in this region verify accessibility.</small>
                  )}
                  {fieldErrors.targetRegion && (
                    <span className="uptime-field-error-msg">{fieldErrors.targetRegion}</span>
                  )}
                </div>

                <div className="ps-form-group">
                  <label htmlFor="expectedStatusCode">
                    Expected HTTP Status <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                  </label>
                  <input
                    id="expectedStatusCode"
                    type="number"
                    min={100}
                    max={599}
                    value={form.expectedStatusCode}
                    onChange={(e) => handleChange("expectedStatusCode", e.target.value)}
                    className="ps-input"
                    disabled={!featureEnabled || submitting}
                    required
                  />
                  <small>Typically 200 for health checks or 204 for ping routes.</small>
                  {fieldErrors.expectedStatusCode && (
                    <span className="uptime-field-error-msg">{fieldErrors.expectedStatusCode}</span>
                  )}
                </div>
              </div>

              {/* Interval & Presets */}
              <div className="ps-form-group">
                <label htmlFor="intervalMinutes">
                  Check Interval (Minutes) <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                </label>
                <div className="uptime-preset-pills">
                  {INTERVAL_PRESETS.map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      className={`ps-filter-pill-btn ${Number(form.intervalMinutes) === mins ? "active" : ""}`}
                      onClick={() => handleChange("intervalMinutes", mins)}
                      disabled={!featureEnabled || submitting}
                    >
                      {mins < 60 ? `${mins}m` : `${mins / 60}h`}
                    </button>
                  ))}
                </div>
                <input
                  id="intervalMinutes"
                  type="number"
                  min={UPTIME_MONITOR_LIMITS.minIntervalMinutes}
                  max={UPTIME_MONITOR_LIMITS.maxIntervalMinutes}
                  value={form.intervalMinutes}
                  onChange={(e) => handleChange("intervalMinutes", e.target.value)}
                  className="ps-input"
                  style={{ marginTop: 8 }}
                  disabled={!featureEnabled || submitting}
                  required
                />
                <small>
                  Between {UPTIME_MONITOR_LIMITS.minIntervalMinutes} and {UPTIME_MONITOR_LIMITS.maxIntervalMinutes} minutes.
                </small>
                {fieldErrors.intervalMinutes && (
                  <span className="uptime-field-error-msg">{fieldErrors.intervalMinutes}</span>
                )}
              </div>

              {/* 2-Column: Max Runs & Total Credit Budget */}
              <div className="uptime-two-col-row">
                <div className="ps-form-group">
                  <label htmlFor="maxRuns">
                    Maximum Runs <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                  </label>
                  <input
                    id="maxRuns"
                    type="number"
                    min={1}
                    max={UPTIME_MONITOR_LIMITS.maxRuns}
                    value={form.maxRuns}
                    onChange={(e) => handleChange("maxRuns", e.target.value)}
                    className="ps-input"
                    disabled={!featureEnabled || submitting}
                    required
                  />
                  <small>Up to {UPTIME_MONITOR_LIMITS.maxRuns} executions per monitor.</small>
                  {fieldErrors.maxRuns && (
                    <span className="uptime-field-error-msg">{fieldErrors.maxRuns}</span>
                  )}
                </div>

                <div className="ps-form-group">
                  <label htmlFor="creditBudget">
                    Total Credit Budget <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                  </label>
                  <input
                    id="creditBudget"
                    type="number"
                    min={minRequiredBudget}
                    max={UPTIME_MONITOR_LIMITS.maxBudgetCredits}
                    value={form.creditBudget}
                    onChange={(e) => handleChange("creditBudget", e.target.value)}
                    className="ps-input"
                    disabled={!featureEnabled || submitting}
                    required
                  />
                  <small>
                    Est. {perRunCredits} credits/run. Max {UPTIME_MONITOR_LIMITS.maxBudgetCredits} credits.
                  </small>
                  {fieldErrors.creditBudget && (
                    <span className="uptime-field-error-msg">{fieldErrors.creditBudget}</span>
                  )}
                </div>
              </div>

              {/* Submit Button */}
              <div style={{ marginTop: 28 }}>
                <button
                  type="submit"
                  className="ps-submit-button"
                  style={{ width: "100%", height: 50 }}
                  disabled={!featureEnabled || submitting || !hasAvailableCountry || !activeRegion || !hasEnoughWalletBalance}
                >
                  <Zap size={16} />
                  <span>{submitting ? "Scheduling Monitor..." : "Schedule Uptime Monitor"}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Sidebar Overview Cards */}
          <div className="create-uptime-sidebar">
            {/* Cost & Budget Card */}
            <div className="ps-card ps-card-teal uptime-sidebar-card">
              <div className="ps-card-decor" aria-hidden="true">
                <div className="ps-card-decor-outer" />
                <div className="ps-card-decor-inner" />
              </div>

              <div className="ps-card-header-clean">
                <h2 className="ps-card-title">Budget &amp; Balance</h2>
                <span className="ps-meta-label">COST PROJECTION</span>
              </div>

              <div className="ps-numeral" style={{ fontSize: 34, margin: "12px 0 16px" }}>
                {form.creditBudget} <span style={{ fontSize: 16, fontWeight: 500, color: "var(--ps-text-dim)" }}>credits</span>
              </div>

              <div className="uptime-sidebar-breakdown">
                <div className="uptime-breakdown-row">
                  <span className="uptime-breakdown-label">Per-Check Rate</span>
                  <span className="uptime-breakdown-val">
                    {pricingLoading ? "..." : `${perRunCredits} credits`}
                  </span>
                </div>
                <div className="uptime-breakdown-row">
                  <span className="uptime-breakdown-label">Requested Runs</span>
                  <span className="uptime-breakdown-val">{form.maxRuns} checks</span>
                </div>
                <div className="uptime-breakdown-row">
                  <span className="uptime-breakdown-label">Runs Covered by Budget</span>
                  <span className={`uptime-breakdown-val ${isBudgetSufficientForMaxRuns ? "text-green" : "text-amber"}`}>
                    {estimatedRunsCovered} runs
                  </span>
                </div>
                <div className="uptime-breakdown-divider" />
                <div className="uptime-breakdown-row">
                  <span className="uptime-breakdown-label">Wallet Balance</span>
                  <span className={`uptime-breakdown-val ${hasEnoughWalletBalance ? "" : "text-rose"}`}>
                    {walletBalance !== null ? `${walletBalance} credits` : "--"}
                  </span>
                </div>
              </div>

              {!hasEnoughWalletBalance && (
                <div className="uptime-wallet-warning">
                  <span>Insufficient balance for this budget.</span>
                  <Link to="/client/wallet" className="ps-btn-white" style={{ height: 32, fontSize: 12, padding: "0 14px", marginTop: 8 }}>
                    Add Credits
                  </Link>
                </div>
              )}
            </div>

            {/* Verification Architecture */}
            <div className="ps-card uptime-sidebar-card">
              <div className="ps-card-header-clean">
                <h2 className="ps-card-title">Architecture &amp; Billing</h2>
                <span className="ps-meta-label">DECENTRALIZED EXECUTION</span>
              </div>

              <ul className="uptime-security-list">
                <li>
                  <ShieldCheck size={15} style={{ color: "var(--ps-accent-teal)", flexShrink: 0 }} />
                  <span><strong>Zero Server Probing:</strong> Checks are dispatched exclusively through real Android edge nodes in the selected country.</span>
                </li>
                <li>
                  <Layers size={15} style={{ color: "var(--ps-accent-teal)", flexShrink: 0 }} />
                  <span><strong>Granular Settlement:</strong> Escrow is reserved upfront and settled per executed run. Unspent credits are refunded upon cancellation.</span>
                </li>
                <li>
                  <Info size={15} style={{ color: "var(--ps-accent-teal)", flexShrink: 0 }} />
                  <span><strong>Automatic Halting:</strong> Monitoring halts cleanly when max runs are fulfilled or the credit budget is exhausted.</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </ClientLayout>
  );
}

export default CreateUptimeMonitor;
