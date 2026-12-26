import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { MonitorPageHeader } from "../../components/client/MonitorPagePrimitives";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import {
  formatRegionOptionLabel,
  getAvailableCountries,
  isCloudServiceSupported,
  pickLiveTargetRegion,
} from "../../utils/regionOptions";
import {
  UPTIME_MONITOR_LIMITS,
  generateUptimeIdempotencyKey,
  isRegionalUptimeMonitorEnabled,
  validateRegionalUptimeInput,
} from "./regionalUptimeView";
import "./EcommerceMonitors.css";

const INTERVAL_PRESETS = [5, 15, 30, 60, 360, 1440];

const HELP_SECTIONS = [
  {
    heading: "Regional Uptime Monitoring",
    body: "Measures public HTTPS reachability, HTTP status matching, and response latency from residential nodes inside your target country.",
  },
  {
    heading: "Billing & refunds",
    body: "Credits are reserved for your configured budget and deducted only as checks complete. Unused budget refunds automatically when cancelled.",
  },
];

function CreateUptimeMonitor() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const availability = useRegionAvailability();

  const [form, setForm] = useState(() => ({
    name: "",
    targetUrl: searchParams.get("targetUrl") || "",
    targetUrlsText: searchParams.get("targetUrl") || "",
    targetRegion: searchParams.get("targetRegion") || "",
    selectedRegions: searchParams.get("targetRegion") ? [searchParams.get("targetRegion")] : [],
    expectedStatusCode: 200,
    latencyThresholdMs: 2000,
    expectedContent: "",
    intervalMinutes: Number(searchParams.get("intervalMinutes")) || 15,
    maxRuns: Number(searchParams.get("maxRuns")) || 50,
    creditBudget: Number(searchParams.get("creditBudget")) || 500,
    notifyOnDown: true,
    notifyOnDegraded: true,
    notifyOnRecovery: true,
    emailEnabled: true,
    cooldownMinutes: 15,
  }));
  const [projectMode, setProjectMode] = useState(searchParams.get("mode") === "project");

  const [featureEnabled, setFeatureEnabled] = useState(false);
  const [cloudSupported, setCloudSupported] = useState(true);
  const [loadingCapabilities, setLoadingCapabilities] = useState(true);

  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const hasExecutionCapacity = hasAvailableCountry || cloudSupported;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion, { cloudSupported });

  const [fieldErrors, setFieldErrors] = useState({});
  const [walletBalance, setWalletBalance] = useState(null);
  const [creditsOff, setCreditsOff] = useState(false);
  const [perRunCredits, setPerRunCredits] = useState(null);
  const [pricingLoading, setPricingLoading] = useState(false);
  const [pricingError, setPricingError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      axiosInstance.get("/tasks/capabilities"),
      axiosInstance.get("/wallet"),
    ])
      .then(([capRes, walletRes]) => {
        if (!active) return;
        setFeatureEnabled(isRegionalUptimeMonitorEnabled(capRes.data));
        setCloudSupported(isCloudServiceSupported(capRes.data, "REGIONAL_UPTIME_MONITOR"));
        setCreditsOff(walletRes.data?.creditDeductionEnabled === false);
        const bal = walletRes.data?.wallet?.balance;
        if (Number.isFinite(bal)) setWalletBalance(bal);
      })
      .catch(() => {
        if (active) setFeatureEnabled(false);
      })
      .finally(() => {
        if (active) setLoadingCapabilities(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!activeRegion) return undefined;
    const controller = new AbortController();
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setPricingLoading(true);
      setPricingError("");
      axiosInstance
        .post("/tasks/estimate", { targetRegion: activeRegion, executionLimit: 1 }, { signal: controller.signal })
        .then((res) => {
          if (!active) return;
          const cost = res.data?.quote?.totalCredits;
          if (Number.isInteger(cost) && cost > 0) {
            setPerRunCredits(cost);
            setForm((prev) => ({
              ...prev,
              creditBudget: Math.min(
                UPTIME_MONITOR_LIMITS.maxBudgetCredits,
                Math.max(cost, prev.maxRuns * cost)
              ),
            }));
          }
        })
        .catch((err) => {
          if (active && err.name !== "CanceledError") {
            setPerRunCredits(null);
            setPricingError("Unable to retrieve pricing estimate for this region.");
          }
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
      if (field === "maxRuns" && perRunCredits) {
        const runs = Number(value);
        if (Number.isInteger(runs) && runs > 0) {
          next.creditBudget = Math.min(
            UPTIME_MONITOR_LIMITS.maxBudgetCredits,
            Math.max(perRunCredits, runs * perRunCredits)
          );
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

  const hasEnoughWalletBalance = creditsOff || walletBalance === null || walletBalance >= Number(form.creditBudget || 0);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!featureEnabled) {
      setSubmitError("Regional uptime monitoring is currently unavailable.");
      return;
    }
    if (projectMode) {
      const urls = form.targetUrlsText
        .split(/\r?\n|,/)
        .map((s) => s.trim())
        .filter(Boolean);
      const regs = form.selectedRegions.length ? form.selectedRegions : (activeRegion ? [activeRegion] : []);
      if (urls.length === 0) {
        setFieldErrors({ targetUrl: "Enter at least one HTTPS URL for the monitoring project." });
        return;
      }
      if (!form.name.trim()) {
        setFieldErrors({ name: "Enter a project name." });
        return;
      }
      try {
        setSubmitting(true);
        setSubmitError("");
        const idempotencyKey = generateUptimeIdempotencyKey();
        await axiosInstance.post(
          "/uptime-monitors/projects",
          {
            name: form.name.trim(),
            targetUrls: urls,
            targetRegions: regs,
            expectedStatusCode: Number(form.expectedStatusCode),
            latencyThresholdMs: form.latencyThresholdMs ? Number(form.latencyThresholdMs) : null,
            expectedContent: form.expectedContent.trim() || null,
            intervalMinutes: Number(form.intervalMinutes),
            maxRunsPerMonitor: Number(form.maxRuns),
            creditLimit: Number(form.creditBudget),
            alertPreferences: {
              notifyOnDown: form.notifyOnDown,
              notifyOnDegraded: form.notifyOnDegraded,
              notifyOnRecovery: form.notifyOnRecovery,
              emailEnabled: form.emailEnabled,
              cooldownMinutes: Number(form.cooldownMinutes) || 15,
            },
          },
          { headers: { "Idempotency-Key": idempotencyKey } }
        );
        navigate("/client/uptime-monitors");
      } catch (err) {
        setSubmitError(err.response?.data?.message || err.message || "Failed to create monitoring project.");
      } finally {
        setSubmitting(false);
      }
      return;
    }
    const { valid, errors } = validateRegionalUptimeInput(
      { ...form, targetRegion: activeRegion },
      perRunCredits
    );
    if (!valid) {
      setFieldErrors(errors);
      return;
    }
    if (!creditsOff && walletBalance !== null && walletBalance < Number(form.creditBudget)) {
      setSubmitError(`Insufficient wallet balance (${walletBalance} credits available).`);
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
          ...(form.name.trim() ? { name: form.name.trim() } : {}),
          ...(form.latencyThresholdMs ? { latencyThresholdMs: Number(form.latencyThresholdMs) } : {}),
          ...(form.expectedContent.trim() ? { expectedContent: form.expectedContent.trim() } : {}),
          alertPreferences: {
            notifyOnDown: form.notifyOnDown,
            notifyOnDegraded: form.notifyOnDegraded,
            notifyOnRecovery: form.notifyOnRecovery,
            emailEnabled: form.emailEnabled,
            cooldownMinutes: Number(form.cooldownMinutes) || 15,
          },
          expectedStatusCode: Number(form.expectedStatusCode),
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
        },
        { headers: { "Idempotency-Key": idempotencyKey } }
      );
      const monitorId = res.data?.monitor?._id;
      navigate(monitorId ? `/client/uptime-monitors/${monitorId}` : "/client/uptime-monitors");
    } catch (err) {
      setSubmitError(err.response?.data?.message || err.message || "Failed to schedule uptime monitor.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ClientLayout pageTitle="New Uptime Monitor" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="New Regional Uptime Monitor"
          subtitle="Monitor endpoint reachability and latency from verified regional nodes."
          helpTitle="Regional Uptime Setup"
          helpSections={HELP_SECTIONS}
          extraActions={
            <Link className="ps-btn-dark" to="/client/uptime-monitors">
              <ArrowLeft size={14} />
              <span>Back to Monitors</span>
            </Link>
          }
        />

        {!loadingCapabilities && !featureEnabled && (
          <div className="ps-alert error" role="status">
            <span>Regional uptime monitor creation is currently unavailable.</span>
          </div>
        )}
        {(submitError || pricingError) && (
          <div className="ps-alert error" role="alert">
            <span>{submitError || pricingError}</span>
          </div>
        )}

        <form className="ec-form-layout" onSubmit={handleSubmit} noValidate>
          <section className="ec-panel ec-form">
            <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
              <button
                type="button"
                className={!projectMode ? "ps-btn-white" : "ps-btn-dark"}
                onClick={() => setProjectMode(false)}
              >
                Single Endpoint Monitor
              </button>
              <button
                type="button"
                className={projectMode ? "ps-btn-white" : "ps-btn-dark"}
                onClick={() => setProjectMode(true)}
              >
                Multi-Site / Multi-Region Project
              </button>
            </div>
            <div className="ec-form-grid">
              <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                <span>{projectMode ? "Project name" : "Monitor label (optional)"}</span>
                <input
                  type="text"
                  placeholder={projectMode ? "e.g., Production API & Checkout" : "e.g., Production Healthcheck"}
                  value={form.name}
                  onChange={(e) => handleChange("name", e.target.value)}
                  disabled={!featureEnabled || submitting}
                />
                {fieldErrors.name && <small className="ec-field-error">{fieldErrors.name}</small>}
              </label>

              {!projectMode ? (
                <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Target HTTPS URL</span>
                  <input
                    type="url"
                    placeholder="https://api.example.com/health"
                    value={form.targetUrl}
                    onChange={(e) => handleChange("targetUrl", e.target.value)}
                    aria-invalid={Boolean(fieldErrors.targetUrl)}
                    disabled={!featureEnabled || submitting}
                  />
                  {fieldErrors.targetUrl && <small className="ec-field-error">{fieldErrors.targetUrl}</small>}
                </label>
              ) : (
                <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Target HTTPS URLs (one per line)</span>
                  <textarea
                    rows={3}
                    placeholder={"https://example.com\nhttps://api.example.com/health"}
                    value={form.targetUrlsText}
                    onChange={(e) => handleChange("targetUrlsText", e.target.value)}
                    disabled={!featureEnabled || submitting}
                  />
                  {fieldErrors.targetUrl && <small className="ec-field-error">{fieldErrors.targetUrl}</small>}
                </label>
              )}

              {!projectMode ? (
                <label className="ec-field">
                  <span>Execution region</span>
                  <select
                    value={activeRegion}
                    onChange={(e) => handleChange("targetRegion", e.target.value)}
                    disabled={!featureEnabled || submitting || !hasExecutionCapacity}
                  >
                    {cloudSupported && (
                      <option value="Cloud">NetShare Cloud (Direct Server)</option>
                    )}
                    {availability.regions?.length > 0 ? (
                      availability.regions.map((country) => {
                        const name = country.countryName || country.region;
                        return (
                          <option key={country.countryCode || name} value={name} disabled={!country.available}>
                            {formatRegionOptionLabel(country)}
                          </option>
                        );
                      })
                    ) : !cloudSupported ? (
                      <option value="">
                        {availability.loading ? "Checking live regions..." : "No active regions available"}
                      </option>
                    ) : null}
                  </select>
                  {fieldErrors.targetRegion && <small className="ec-field-error">{fieldErrors.targetRegion}</small>}
                </label>
              ) : (
                <div className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Select execution regions</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
                    {cloudSupported && (
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 10px", border: `1px solid ${(form.selectedRegions.includes("Cloud") || availableCountries.length === 0) ? "var(--ps-emerald)" : "var(--ps-border-subtle)"}`, borderRadius: 6, fontSize: 12.5, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={form.selectedRegions.includes("Cloud") || (availableCountries.length === 0 && form.selectedRegions.length === 0)}
                          onChange={() => {
                            const checked = form.selectedRegions.includes("Cloud");
                            handleChange(
                              "selectedRegions",
                              checked ? form.selectedRegions.filter((r) => r !== "Cloud") : [...form.selectedRegions, "Cloud"]
                            );
                          }}
                        />
                        <span>NetShare Cloud (Direct Server)</span>
                      </label>
                    )}
                    {availableCountries.map((country) => {
                      const regName = country.countryName || country.region;
                      const checked = form.selectedRegions.includes(regName);
                      return (
                        <label key={regName} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 10px", border: `1px solid ${checked ? "var(--ps-emerald)" : "var(--ps-border-subtle)"}`, borderRadius: 6, fontSize: 12.5, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              handleChange(
                                "selectedRegions",
                                checked
                                  ? form.selectedRegions.filter((r) => r !== regName)
                                  : [...form.selectedRegions, regName]
                              );
                            }}
                          />
                          <span>{regName} ({country.eligibleNodes} ready)</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <label className="ec-field">
                <span>Check frequency</span>
                <select
                  value={form.intervalMinutes}
                  onChange={(e) => handleChange("intervalMinutes", e.target.value)}
                  disabled={!featureEnabled || submitting}
                >
                  {INTERVAL_PRESETS.map((mins) => (
                    <option key={mins} value={mins}>
                      {mins < 60 ? `Every ${mins} minutes` : `Every ${mins / 60} hours`}
                    </option>
                  ))}
                </select>
                {fieldErrors.intervalMinutes && <small className="ec-field-error">{fieldErrors.intervalMinutes}</small>}
              </label>

              <label className="ec-field">
                <span>Expected HTTP status code</span>
                <input
                  type="number"
                  min={100}
                  max={599}
                  value={form.expectedStatusCode}
                  onChange={(e) => handleChange("expectedStatusCode", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.expectedStatusCode)}
                  disabled={!featureEnabled || submitting}
                />
                {fieldErrors.expectedStatusCode && <small className="ec-field-error">{fieldErrors.expectedStatusCode}</small>}
              </label>

              <label className="ec-field">
                <span>Credit budget</span>
                <input
                  type="number"
                  min={perRunCredits || 1}
                  max={UPTIME_MONITOR_LIMITS.maxBudgetCredits}
                  value={form.creditBudget}
                  onChange={(e) => handleChange("creditBudget", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.creditBudget)}
                  disabled={!featureEnabled || submitting}
                />
                {fieldErrors.creditBudget && <small className="ec-field-error">{fieldErrors.creditBudget}</small>}
              </label>
            </div>

            <details style={{ marginTop: 16 }}>
              <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--ps-text-secondary)", fontWeight: 500 }}>
                Advanced Settings
              </summary>
              <div className="ec-form-grid" style={{ marginTop: 12 }}>
                <label className="ec-field">
                  <span>Maximum scheduled checks</span>
                  <input
                    type="number"
                    min={1}
                    max={UPTIME_MONITOR_LIMITS.maxRuns}
                    value={form.maxRuns}
                    onChange={(e) => handleChange("maxRuns", e.target.value)}
                    disabled={!featureEnabled || submitting}
                  />
                  {fieldErrors.maxRuns && <small className="ec-field-error">{fieldErrors.maxRuns}</small>}
                </label>

                <label className="ec-field">
                  <span>Latency alert threshold (ms)</span>
                  <input
                    type="number"
                    min={50}
                    max={120000}
                    value={form.latencyThresholdMs}
                    onChange={(e) => handleChange("latencyThresholdMs", e.target.value)}
                    disabled={!featureEnabled || submitting}
                  />
                </label>

                <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Optional expected response text</span>
                  <input
                    type="text"
                    maxLength={200}
                    placeholder="Optional keyword/substring required in HTTP response body"
                    value={form.expectedContent}
                    onChange={(e) => handleChange("expectedContent", e.target.value)}
                    disabled={!featureEnabled || submitting}
                  />
                </label>

                <div className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Alert preferences</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginTop: 4, fontSize: 13 }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={form.notifyOnDown} onChange={(e) => handleChange("notifyOnDown", e.target.checked)} /> Outage alerts
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={form.notifyOnDegraded} onChange={(e) => handleChange("notifyOnDegraded", e.target.checked)} /> Latency threshold alerts
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={form.notifyOnRecovery} onChange={(e) => handleChange("notifyOnRecovery", e.target.checked)} /> Recovery notices
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={form.emailEnabled} onChange={(e) => handleChange("emailEnabled", e.target.checked)} /> Email alerts (Brevo)
                    </label>
                  </div>
                </div>

                <label className="ec-field">
                  <span>Custom interval (minutes)</span>
                  <input
                    type="number"
                    min={UPTIME_MONITOR_LIMITS.minIntervalMinutes}
                    max={UPTIME_MONITOR_LIMITS.maxIntervalMinutes}
                    value={form.intervalMinutes}
                    onChange={(e) => handleChange("intervalMinutes", e.target.value)}
                    disabled={!featureEnabled || submitting}
                  />
                </label>
              </div>
            </details>
          </section>

          <aside className="ec-panel ec-budget">
            <h2 style={{ fontSize: 16, marginBottom: 14 }}>Estimated Cost</h2>
            {pricingLoading ? (
              <strong className="ec-budget-total is-muted">Calculating…</strong>
            ) : perRunCredits == null ? (
              <>
                <strong className="ec-budget-total is-muted">—</strong>
                <span className="ec-budget-note">
                  {activeRegion ? "Pricing estimate pending." : "Select an online region to calculate budget."}
                </span>
              </>
            ) : (
              <strong className="ec-budget-total">
                {form.creditBudget}
                <small> credits budget</small>
              </strong>
            )}
            <dl>
              <div>
                <dt>Estimated cost / check</dt>
                <dd>{pricingLoading ? "Calculating…" : perRunCredits == null ? "—" : `${perRunCredits} credits`}</dd>
              </div>
              <div>
                <dt>Wallet balance</dt>
                <dd>{creditsOff ? "Not charged now" : walletBalance == null ? "—" : `${walletBalance} credits`}</dd>
              </div>
              <div>
                <dt>Selected region</dt>
                <dd>{activeRegion || "None online"}</dd>
              </div>
              <div>
                <dt>Max checks</dt>
                <dd>{form.maxRuns}</dd>
              </div>
            </dl>
            {!hasEnoughWalletBalance && (
              <div className="ps-alert error" role="alert" style={{ marginBottom: 12 }}>
                <span>
                  Insufficient balance ({walletBalance} credits). <Link to="/client/wallet" style={{ color: "#ffffff", fontWeight: 600 }}>Add funds</Link>
                </span>
              </div>
            )}
            <button
              type="submit"
              className="ps-btn-white"
              style={{ width: "100%", height: 42 }}
              disabled={
                !featureEnabled ||
                submitting ||
                !hasExecutionCapacity ||
                !activeRegion ||
                perRunCredits == null ||
                !hasEnoughWalletBalance
              }
            >
              {submitting ? "Creating..." : "Create Uptime Monitor"}
            </button>
          </aside>
        </form>
      </div>
    </ClientLayout>
  );
}

export default CreateUptimeMonitor;
