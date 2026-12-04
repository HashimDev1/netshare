import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ShieldCheck,
  Zap,
  ShieldAlert,
  Globe,
  Layers,
  FileDiff,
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
  isContentChangeMonitorCreationEnabled,
  validateContentChangeInput,
  generateContentChangeIdempotencyKey,
  CONTENT_CHANGE_MONITOR_LIMITS,
} from "./contentChangeMonitorView";
import "./CreateContentChangeMonitor.css";

const INTERVAL_PRESETS = [5, 15, 30, 60, 360, 1440];

function CreateContentChangeMonitor() {
  const navigate = useNavigate();
  const availability = useRegionAvailability();

  const [form, setForm] = useState({
    targetUrl: "",
    targetRegion: "",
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
  const [creationEnabled, setCreationEnabled] = useState(false);
  const [loadingCapabilities, setLoadingCapabilities] = useState(true);

  // Check capabilities
  useEffect(() => {
    let active = true;
    axiosInstance
      .get("/tasks/capabilities")
      .then((res) => {
        if (active) {
          setCreationEnabled(isContentChangeMonitorCreationEnabled(res.data));
          setLoadingCapabilities(false);
        }
      })
      .catch(() => {
        if (active) {
          setCreationEnabled(false);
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
          const cost = Number(res.data?.quote?.totalCredits ?? res.data?.estimatedCostCredits);
          if (Number.isFinite(cost) && cost > 0) {
            setPerRunCredits(cost);
            setForm((prev) => {
              const suggested = Math.min(
                CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits,
                Math.max(cost, prev.maxRuns * cost)
              );
              return { ...prev, creditBudget: suggested };
            });
          }
        })
        .catch((err) => {
          if (!active || controller.signal.aborted) return;
          setPricingError(
            err.response?.data?.message || "Failed to load pricing estimate."
          );
        })
        .finally(() => {
          if (active) setPricingLoading(false);
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeRegion]);

  const handleChange = (field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === "maxRuns") {
        const runs = Number(value);
        if (Number.isFinite(runs) && runs > 0) {
          const suggested = Math.min(
            CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits,
            Math.max(perRunCredits, runs * perRunCredits)
          );
          next.creditBudget = suggested;
        }
      }
      return next;
    });

    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const copy = { ...prev };
        delete copy[field];
        return copy;
      });
    }
  };

  const estimatedRunsCovered =
    perRunCredits > 0 ? Math.floor(form.creditBudget / perRunCredits) : 0;
  const isBudgetSufficientForMaxRuns = estimatedRunsCovered >= form.maxRuns;
  const hasEnoughWalletBalance =
    walletBalance === null || walletBalance >= form.creditBudget;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!creationEnabled) {
      setSubmitError(
        "Content Change Monitoring is disabled by backend policy."
      );
      return;
    }

    const { valid, errors } = validateContentChangeInput(
      { ...form, targetRegion: activeRegion },
      perRunCredits
    );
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
      const idempotencyKey = generateContentChangeIdempotencyKey();

      const res = await axiosInstance.post(
        "/content-change-monitors",
        {
          targetUrl: form.targetUrl.trim(),
          targetRegion: activeRegion,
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
        navigate(`/client/content-monitors/${monitorId}`);
      } else {
        navigate("/client/content-monitors");
      }
    } catch (err) {
      setSubmitError(
        err.response?.data?.message ||
        err.message ||
        "Failed to create content change monitor."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ClientLayout
      pageTitle="Create Content Change Monitor"
      pageSubtitle=""
    >
      <div className="ps-submit-page create-ccm-page">
        {/* Top Header Row with NetShare styling */}
        <div className="ps-page-header">
          <div>
            <h1 className="ps-page-title">Create Content Change Monitor</h1>
            <p className="ps-page-subtitle">
              Schedule automated cryptographic SHA-256 change detection for a public web resource.
            </p>
          </div>

          <Link to="/client/content-monitors" className="ps-btn-dark">
            <ArrowLeft size={15} />
            <span>Back to Monitors</span>
          </Link>
        </div>

        {/* Feature Gating Alert */}
        {!loadingCapabilities && !creationEnabled && (
          <div className="ps-alert error" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Content Change Monitoring is Currently Disabled</strong>
                <p style={{ margin: "4px 0 0", fontSize: 12.5, opacity: 0.9 }}>
                  Platform flags require both <code>CONTENT_CHANGE_MONITOR_ENABLED</code> and{" "}
                  <code>PUBLIC_DATA_FETCH_ENABLED</code>. Monitor submission is disabled until both services
                  are active.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Form and Sidebar Layout */}
        <div className="create-ccm-grid">
          {/* Main Configuration Form */}
          <div className="ps-card ps-submit-form-card create-ccm-form-card">
            <div className="ps-submit-form-header">
              <div className="ps-submit-form-heading">
                <span className="ps-submit-form-icon">
                  <FileDiff size={17} />
                </span>
                <div>
                  <span className="ps-submit-form-kicker">MONITOR CONFIGURATION</span>
                  <h2>Set up cryptographic change detection</h2>
                </div>
              </div>
              <span className="ps-submit-form-badge">PUBLIC HTTPS ONLY</span>
            </div>

            {submitError && <div className="ps-alert error">{submitError}</div>}
            {pricingError && (
              <div className="ps-alert error">
                <span>{pricingError}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate>
              {/* Target URL */}
              <div className="ps-form-group">
                <label htmlFor="targetUrl">
                  Public HTTPS URL <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                </label>
                <div className="ps-input-with-icon">
                  <Globe size={15} className="ps-field-icon" />
                  <input
                    id="targetUrl"
                    type="url"
                    placeholder="https://example.com/target-page"
                    value={form.targetUrl}
                    onChange={(e) => handleChange("targetUrl", e.target.value)}
                    className="ps-input"
                    style={{ paddingLeft: 40 }}
                    disabled={submitting || !creationEnabled}
                    required
                  />
                </div>
                <small>
                  Must be public HTTPS on port 443 without credentials. Supports HTML, JSON, or text up to 1 MiB.
                </small>
                {fieldErrors.targetUrl && (
                  <span className="ccm-field-error-msg">{fieldErrors.targetUrl}</span>
                )}
              </div>

              {/* Geographic Region */}
              <div className="ps-form-group">
                <label htmlFor="targetRegion">
                  Geographic Execution Region <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                </label>
                <select
                  id="targetRegion"
                  value={activeRegion}
                  onChange={(e) => handleChange("targetRegion", e.target.value)}
                  className="ps-select"
                  disabled={submitting || !creationEnabled || !hasAvailableCountry}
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
                  <small>
                    Fetches execute strictly via verified decentralized Android edge nodes in the chosen geography.
                  </small>
                )}
                {fieldErrors.targetRegion && (
                  <span className="ccm-field-error-msg">{fieldErrors.targetRegion}</span>
                )}
              </div>

              {/* Interval & Presets */}
              <div className="ps-form-group">
                <label htmlFor="intervalMinutes">
                  Check Interval (Minutes) <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                </label>
                <div className="ccm-preset-pills">
                  {INTERVAL_PRESETS.map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      className={`ps-filter-pill-btn ${Number(form.intervalMinutes) === mins ? "active" : ""}`}
                      onClick={() => handleChange("intervalMinutes", mins)}
                      disabled={submitting || !creationEnabled}
                    >
                      {mins < 60 ? `${mins}m` : `${mins / 60}h`}
                    </button>
                  ))}
                </div>
                <input
                  id="intervalMinutes"
                  type="number"
                  min={CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes}
                  max={CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes}
                  value={form.intervalMinutes}
                  onChange={(e) => handleChange("intervalMinutes", e.target.value)}
                  className="ps-input"
                  style={{ marginTop: 8 }}
                  disabled={submitting || !creationEnabled}
                />
                <small>
                  Between {CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes} and {CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes} minutes.
                </small>
                {fieldErrors.intervalMinutes && (
                  <span className="ccm-field-error-msg">{fieldErrors.intervalMinutes}</span>
                )}
              </div>

              {/* 2-Column Limits Row */}
              <div className="ccm-two-col-row">
                <div className="ps-form-group">
                  <label htmlFor="maxRuns">
                    Maximum Runs <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                  </label>
                  <input
                    id="maxRuns"
                    type="number"
                    min={1}
                    max={CONTENT_CHANGE_MONITOR_LIMITS.maxRuns}
                    value={form.maxRuns}
                    onChange={(e) => handleChange("maxRuns", e.target.value)}
                    className="ps-input"
                    disabled={submitting || !creationEnabled}
                  />
                  <small>Max {CONTENT_CHANGE_MONITOR_LIMITS.maxRuns} automated executions.</small>
                  {fieldErrors.maxRuns && (
                    <span className="ccm-field-error-msg">{fieldErrors.maxRuns}</span>
                  )}
                </div>

                <div className="ps-form-group">
                  <label htmlFor="creditBudget">
                    Total Credit Budget <span style={{ color: "var(--ps-accent-rose)" }}>*</span>
                  </label>
                  <input
                    id="creditBudget"
                    type="number"
                    min={perRunCredits}
                    max={CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits}
                    value={form.creditBudget}
                    onChange={(e) => handleChange("creditBudget", e.target.value)}
                    className="ps-input"
                    disabled={submitting || !creationEnabled}
                  />
                  <small>
                    Est. {perRunCredits} credits/run. Max {CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits} credits.
                  </small>
                  {fieldErrors.creditBudget && (
                    <span className="ccm-field-error-msg">{fieldErrors.creditBudget}</span>
                  )}
                </div>
              </div>

              {/* Action Submit Button */}
              <div style={{ marginTop: 28 }}>
                <button
                  type="submit"
                  className="ps-submit-button"
                  style={{ width: "100%", height: 50 }}
                  disabled={submitting || !creationEnabled || !hasAvailableCountry || !activeRegion || !hasEnoughWalletBalance}
                >
                  <Zap size={16} />
                  <span>{submitting ? "Scheduling Monitor..." : "Schedule Change Monitor"}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Sidebar Overview Cards */}
          <div className="create-ccm-sidebar">
            {/* Budget & Balance Card */}
            <div className="ps-card ps-card-teal ccm-sidebar-card">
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

              <div className="ccm-sidebar-breakdown">
                <div className="ccm-breakdown-row">
                  <span className="ccm-breakdown-label">Per-Run Estimate</span>
                  <span className="ccm-breakdown-val">
                    {pricingLoading ? "..." : `${perRunCredits} credits`}
                  </span>
                </div>
                <div className="ccm-breakdown-row">
                  <span className="ccm-breakdown-label">Configured Runs</span>
                  <span className="ccm-breakdown-val">{form.maxRuns} runs</span>
                </div>
                <div className="ccm-breakdown-row">
                  <span className="ccm-breakdown-label">Runs Covered by Budget</span>
                  <span className={`ccm-breakdown-val ${isBudgetSufficientForMaxRuns ? "text-green" : "text-amber"}`}>
                    {estimatedRunsCovered} runs
                  </span>
                </div>
                <div className="ccm-breakdown-divider" />
                <div className="ccm-breakdown-row">
                  <span className="ccm-breakdown-label">Wallet Balance</span>
                  <span className={`ccm-breakdown-val ${hasEnoughWalletBalance ? "" : "text-rose"}`}>
                    {walletBalance !== null ? `${walletBalance} credits` : "--"}
                  </span>
                </div>
              </div>

              {!hasEnoughWalletBalance && (
                <div className="ccm-wallet-warning">
                  <span>Insufficient balance for this budget.</span>
                  <Link to="/client/wallet" className="ps-btn-white" style={{ height: 32, fontSize: 12, padding: "0 14px", marginTop: 8 }}>
                    Add Credits
                  </Link>
                </div>
              )}
            </div>

            {/* Cryptographic Security Details */}
            <div className="ps-card ccm-sidebar-card">
              <div className="ps-card-header-clean">
                <h2 className="ps-card-title">Security &amp; Architecture</h2>
                <span className="ps-meta-label">EDGE MONITORING</span>
              </div>

              <ul className="ccm-security-list">
                <li>
                  <ShieldCheck size={15} style={{ color: "var(--ps-accent-teal)", flexShrink: 0 }} />
                  <span><strong>Cryptographic SHA-256:</strong> Only bounded 64-char hashes are stored. Plaintext content is never permanently archived.</span>
                </li>
                <li>
                  <Layers size={15} style={{ color: "var(--ps-accent-teal)", flexShrink: 0 }} />
                  <span><strong>1 MiB Hard Limit:</strong> Responses exceeding 1 MiB are safely rejected to preserve node memory integrity.</span>
                </li>
                <li>
                  <Info size={15} style={{ color: "var(--ps-accent-teal)", flexShrink: 0 }} />
                  <span><strong>Fail-Safe Isolation:</strong> Node network disconnects or timeouts do not false-trigger content change events.</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </ClientLayout>
  );
}

export default CreateContentChangeMonitor;
