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
  CONTENT_CHANGE_MONITOR_LIMITS,
  CONTENT_CHANGE_SENSITIVITIES,
  CONTENT_OBJECTIVE_CATEGORIES,
  generateContentChangeIdempotencyKey,
  isContentChangeMonitorCreationEnabled,
  validateContentChangeInput,
} from "./contentChangeMonitorView";
import "./EcommerceMonitors.css";

const INTERVAL_PRESETS = [5, 15, 30, 60, 360, 1440];

const HELP_SECTIONS = [
  {
    heading: "How content monitoring works",
    body: "The initial run records a page baseline. Subsequent scheduled checks compare new page updates and notify you whenever content changes.",
  },
  {
    heading: "Requirements & billing",
    body: "Only public HTTPS URLs on port 443 without login walls are monitored. Credits are deducted per run and unused budget refunds on cancellation.",
  },
];

function CreateContentChangeMonitor() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const availability = useRegionAvailability();

  const [mode, setMode] = useState("single");
  const [form, setForm] = useState(() => ({
    name: searchParams.get("name") || "",
    targetUrl: searchParams.get("targetUrl") || "",
    urlsText: searchParams.get("targetUrl") || "",
    targetRegion: searchParams.get("targetRegion") || "",
    targetRegions: searchParams.get("targetRegion") ? [searchParams.get("targetRegion")] : [],
    objectiveCategory: CONTENT_OBJECTIVE_CATEGORIES.some((c) => c.value === searchParams.get("objectiveCategory"))
      ? searchParams.get("objectiveCategory")
      : "general",
    objective: "",
    sectionSelector: "",
    sensitivity: "medium",
    watchKeywordsText: "",
    emailEnabled: true,
    notifyOnMeaningfulChange: true,
    notifyOnPriceChange: true,
    notifyOnAvailabilityChange: true,
    notifyOnKeywords: true,
    intervalMinutes: Number(searchParams.get("intervalMinutes")) || 60,
    maxRuns: Number(searchParams.get("maxRuns")) || 50,
    creditBudget: Number(searchParams.get("creditBudget")) || 500,
  }));

  const [creationEnabled, setCreationEnabled] = useState(false);
  const [cloudSupported, setCloudSupported] = useState(true);
  const [loadingCapabilities, setLoadingCapabilities] = useState(true);

  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const hasExecutionCapacity = hasAvailableCountry || cloudSupported;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion, { cloudSupported });
  const selectedRegions = mode === "project"
    ? (form.targetRegions.length ? form.targetRegions : (activeRegion ? [activeRegion] : []))
    : (activeRegion ? [activeRegion] : []);
  const projectUrls = form.urlsText
    .split(/[\r\n,]+/)
    .map((u) => u.trim())
    .filter(Boolean);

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
        setCreationEnabled(isContentChangeMonitorCreationEnabled(capRes.data));
        setCloudSupported(isCloudServiceSupported(capRes.data, "CONTENT_CHANGE_MONITOR"));
        setCreditsOff(walletRes.data?.creditDeductionEnabled === false);
        const bal = walletRes.data?.wallet?.balance;
        if (Number.isFinite(bal)) setWalletBalance(bal);
      })
      .catch(() => {
        if (active) setCreationEnabled(false);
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
          const cost = Number(res.data?.quote?.totalCredits ?? res.data?.estimatedCostCredits);
          if (Number.isFinite(cost) && cost > 0) {
            setPerRunCredits(cost);
            setForm((prev) => ({
              ...prev,
              creditBudget: Math.min(
                CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits,
                Math.max(cost, prev.maxRuns * cost)
              ),
            }));
          }
        })
        .catch((err) => {
          if (!active || controller.signal.aborted) return;
          setPerRunCredits(null);
          setPricingError(err.response?.data?.message || "Pricing estimate unavailable for this region.");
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
        if (Number.isFinite(runs) && runs > 0) {
          next.creditBudget = Math.min(
            CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits,
            Math.max(perRunCredits, runs * perRunCredits)
          );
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

  const hasEnoughWalletBalance = creditsOff || walletBalance === null || walletBalance >= Number(form.creditBudget || 0);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!creationEnabled) {
      setSubmitError("Content change monitoring is currently unavailable.");
      return;
    }
    const watchKeywords = form.watchKeywordsText
      .split(/[,;\r\n]+/)
      .map((k) => k.trim())
      .filter(Boolean)
      .slice(0, 15);
    const alertPreferences = {
      notifyOnMeaningfulChange: form.notifyOnMeaningfulChange,
      notifyOnPriceChange: form.notifyOnPriceChange,
      notifyOnAvailabilityChange: form.notifyOnAvailabilityChange,
      notifyOnKeywords: form.notifyOnKeywords,
      emailEnabled: form.emailEnabled,
    };

    if (mode === "project") {
      if (!form.name.trim()) {
        setFieldErrors({ name: "Project name is required." });
        return;
      }
      if (!projectUrls.length || projectUrls.length > 25) {
        setFieldErrors({ urlsText: "Provide between 1 and 25 valid HTTPS URLs (one per line)." });
        return;
      }
      if (!selectedRegions.length) {
        setFieldErrors({ targetRegion: "Select at least one online region." });
        return;
      }
      const requiredBudget = perRunCredits ? projectUrls.length * selectedRegions.length * perRunCredits * Number(form.maxRuns || 1) : Number(form.creditBudget || 0);
      const effectiveLimit = Number(form.creditBudget) || requiredBudget;
      if (!creditsOff && walletBalance !== null && walletBalance < effectiveLimit) {
        setSubmitError(`Insufficient wallet balance (${walletBalance} credits available; ${effectiveLimit} requested).`);
        return;
      }
      try {
        setSubmitting(true);
        setSubmitError("");
        const idempotencyKey = generateContentChangeIdempotencyKey();
        await axiosInstance.post(
          "/content-change-monitors/projects",
          {
            name: form.name.trim(),
            targetUrls: projectUrls,
            targetRegions: selectedRegions,
            objectiveCategory: form.objectiveCategory,
            objective: form.objective.trim() || undefined,
            sectionSelector: form.sectionSelector.trim() || undefined,
            sensitivity: form.sensitivity,
            watchKeywords,
            alertPreferences,
            intervalMinutes: Number(form.intervalMinutes),
            maxRunsPerMonitor: Number(form.maxRuns),
            creditLimit: effectiveLimit,
          },
          { headers: { "Idempotency-Key": idempotencyKey } }
        );
        navigate("/client/content-monitors");
      } catch (err) {
        setSubmitError(err.response?.data?.message || err.message || "Failed to create monitoring project.");
      } finally {
        setSubmitting(false);
      }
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
    if (!creditsOff && walletBalance !== null && walletBalance < Number(form.creditBudget)) {
      setSubmitError(`Insufficient wallet balance (${walletBalance} credits available).`);
      return;
    }
    try {
      setSubmitting(true);
      setSubmitError("");
      const idempotencyKey = generateContentChangeIdempotencyKey();
      const res = await axiosInstance.post(
        "/content-change-monitors",
        {
          ...(form.name.trim() ? { name: form.name.trim() } : {}),
          targetUrl: form.targetUrl.trim(),
          targetRegion: activeRegion,
          objectiveCategory: form.objectiveCategory,
          ...(form.objective.trim() ? { objective: form.objective.trim() } : {}),
          ...(form.sectionSelector.trim() ? { sectionSelector: form.sectionSelector.trim() } : {}),
          sensitivity: form.sensitivity,
          watchKeywords,
          alertPreferences,
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
        },
        { headers: { "Idempotency-Key": idempotencyKey } }
      );
      const monitorId = res.data?.monitor?._id;
      navigate(monitorId ? `/client/content-monitors/${monitorId}` : "/client/content-monitors");
    } catch (err) {
      setSubmitError(err.response?.data?.message || err.message || "Failed to create monitor.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ClientLayout pageTitle="New Content Change Monitor" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="New Content Change Monitor"
          subtitle="Track public HTTPS pages and get notified when text or structure changes."
          helpTitle="Content Change Setup"
          helpSections={HELP_SECTIONS}
          extraActions={
            <Link className="ps-btn-dark" to="/client/content-monitors">
              <ArrowLeft size={14} />
              <span>Back to Monitors</span>
            </Link>
          }
        />

        {!loadingCapabilities && !creationEnabled && (
          <div className="ps-alert error" role="status">
            <span>Content change monitor scheduling is currently unavailable.</span>
          </div>
        )}
        {(submitError || pricingError) && (
          <div className="ps-alert error" role="alert">
            <span>{submitError || pricingError}</span>
          </div>
        )}

        <form className="ec-form-layout" onSubmit={handleSubmit} noValidate>
          <section className="ec-panel ec-form">
            <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
              <button
                type="button"
                className={mode === "single" ? "ps-btn-white" : "ps-btn-dark"}
                onClick={() => setMode("single")}
              >
                Single Page Monitor
              </button>
              <button
                type="button"
                className={mode === "project" ? "ps-btn-white" : "ps-btn-dark"}
                onClick={() => setMode("project")}
              >
                Multi-Page Project
              </button>
            </div>

            <div className="ec-form-grid">
              {mode === "project" ? (
                <>
                  <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                    <span>Project name</span>
                    <input
                      type="text"
                      placeholder="e.g. Competitor Pricing & Policy Watch"
                      value={form.name}
                      onChange={(e) => handleChange("name", e.target.value)}
                      disabled={submitting || !creationEnabled}
                    />
                    {fieldErrors.name && <small className="ec-field-error">{fieldErrors.name}</small>}
                  </label>
                  <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                    <span>Webpage HTTPS URLs (one per line, up to 25)</span>
                    <textarea
                      rows={4}
                      placeholder={"https://example.com/pricing\nhttps://example.com/terms\nhttps://example.com/changelog"}
                      value={form.urlsText}
                      onChange={(e) => handleChange("urlsText", e.target.value)}
                      disabled={submitting || !creationEnabled}
                    />
                    {fieldErrors.urlsText && <small className="ec-field-error">{fieldErrors.urlsText}</small>}
                  </label>
                  <div className="ec-field" style={{ gridColumn: "1 / -1" }}>
                    <span>Execution regions</span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
                      {cloudSupported && (
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 10px", border: "1px solid var(--ps-border-subtle)", borderRadius: 8, fontSize: 12.5, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={selectedRegions.includes("Cloud")}
                            onChange={() => {
                              const checked = selectedRegions.includes("Cloud");
                              const next = checked ? selectedRegions.filter((r) => r !== "Cloud") : [...selectedRegions, "Cloud"].slice(0, 5);
                              handleChange("targetRegions", next);
                            }}
                          />
                          <span>NetShare Cloud (Direct Server)</span>
                        </label>
                      )}
                      {availableCountries.length ? availableCountries.map((country) => {
                        const rName = country.countryName || country.region;
                        const checked = selectedRegions.includes(rName);
                        return (
                          <label key={rName} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 10px", border: "1px solid var(--ps-border-subtle)", borderRadius: 8, fontSize: 12.5, cursor: "pointer" }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = checked ? selectedRegions.filter((r) => r !== rName) : [...selectedRegions, rName].slice(0, 5);
                                handleChange("targetRegions", next);
                              }}
                            />
                            <span>{formatRegionOptionLabel(country)}</span>
                          </label>
                        );
                      }) : (!cloudSupported ? <small style={{ color: "var(--ps-text-muted)" }}>No active regions online</small> : null)}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                    <span>Target HTTPS URL</span>
                    <input
                      type="url"
                      placeholder="https://example.com/pricing"
                      value={form.targetUrl}
                      onChange={(e) => handleChange("targetUrl", e.target.value)}
                      aria-invalid={Boolean(fieldErrors.targetUrl)}
                      disabled={submitting || !creationEnabled}
                    />
                    {fieldErrors.targetUrl && <small className="ec-field-error">{fieldErrors.targetUrl}</small>}
                  </label>

                  <label className="ec-field">
                    <span>Execution region</span>
                    <select
                      value={activeRegion}
                      onChange={(e) => handleChange("targetRegion", e.target.value)}
                      disabled={submitting || !creationEnabled || !hasExecutionCapacity}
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
                </>
              )}

              <label className="ec-field">
                <span>Monitoring objective</span>
                <select
                  value={form.objectiveCategory}
                  onChange={(e) => handleChange("objectiveCategory", e.target.value)}
                  disabled={submitting || !creationEnabled}
                >
                  {CONTENT_OBJECTIVE_CATEGORIES.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>

              <label className="ec-field">
                <span>Check frequency</span>
                <select
                  value={form.intervalMinutes}
                  onChange={(e) => handleChange("intervalMinutes", e.target.value)}
                  disabled={submitting || !creationEnabled}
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
                <span>{mode === "project" ? "Total project credit budget" : "Credit budget"}</span>
                <input
                  type="number"
                  min={perRunCredits || 1}
                  max={CONTENT_CHANGE_MONITOR_LIMITS.maxBudgetCredits}
                  value={form.creditBudget}
                  onChange={(e) => handleChange("creditBudget", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.creditBudget)}
                  disabled={submitting || !creationEnabled}
                />
                {fieldErrors.creditBudget && <small className="ec-field-error">{fieldErrors.creditBudget}</small>}
              </label>

              <label className="ec-field">
                <span>Sensitivity</span>
                <select
                  value={form.sensitivity}
                  onChange={(e) => handleChange("sensitivity", e.target.value)}
                  disabled={submitting || !creationEnabled}
                >
                  {CONTENT_CHANGE_SENSITIVITIES.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </label>

              <label className="ec-field">
                <span>Section selector (optional CSS)</span>
                <input
                  type="text"
                  placeholder="e.g. #pricing, main, .product-offer"
                  value={form.sectionSelector}
                  onChange={(e) => handleChange("sectionSelector", e.target.value)}
                  disabled={submitting || !creationEnabled}
                />
              </label>

              <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                <span>Watched keywords (optional, comma-separated)</span>
                <input
                  type="text"
                  placeholder="e.g. price, out of stock, privacy, launch"
                  value={form.watchKeywordsText}
                  onChange={(e) => handleChange("watchKeywordsText", e.target.value)}
                  disabled={submitting || !creationEnabled}
                />
              </label>
            </div>

            <details style={{ marginTop: 16 }}>
              <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--ps-text-secondary)", fontWeight: 500 }}>
                Advanced Settings &amp; Alert Triggers
              </summary>
              <div className="ec-form-grid" style={{ marginTop: 12 }}>
                <label className="ec-field">
                  <span>Maximum scheduled checks{mode === "project" ? " (per page)" : ""}</span>
                  <input
                    type="number"
                    min={1}
                    max={CONTENT_CHANGE_MONITOR_LIMITS.maxRuns}
                    value={form.maxRuns}
                    onChange={(e) => handleChange("maxRuns", e.target.value)}
                    disabled={submitting || !creationEnabled}
                  />
                  {fieldErrors.maxRuns && <small className="ec-field-error">{fieldErrors.maxRuns}</small>}
                </label>

                <label className="ec-field">
                  <span>Custom interval (minutes)</span>
                  <input
                    type="number"
                    min={CONTENT_CHANGE_MONITOR_LIMITS.minIntervalMinutes}
                    max={CONTENT_CHANGE_MONITOR_LIMITS.maxIntervalMinutes}
                    value={form.intervalMinutes}
                    onChange={(e) => handleChange("intervalMinutes", e.target.value)}
                    disabled={submitting || !creationEnabled}
                  />
                </label>

                <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Goal description (optional)</span>
                  <input
                    type="text"
                    placeholder="What specific update matters to your business?"
                    value={form.objective}
                    onChange={(e) => handleChange("objective", e.target.value)}
                    disabled={submitting || !creationEnabled}
                  />
                </label>

                <div className="ec-field" style={{ gridColumn: "1 / -1", display: "flex", flexWrap: "wrap", gap: 14 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.emailEnabled} onChange={(e) => handleChange("emailEnabled", e.target.checked)} />
                    <span>Email notifications</span>
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.notifyOnPriceChange} onChange={(e) => handleChange("notifyOnPriceChange", e.target.checked)} />
                    <span>Pricing shifts</span>
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.notifyOnAvailabilityChange} onChange={(e) => handleChange("notifyOnAvailabilityChange", e.target.checked)} />
                    <span>Availability changes</span>
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.notifyOnKeywords} onChange={(e) => handleChange("notifyOnKeywords", e.target.checked)} />
                    <span>Watched keyword alerts</span>
                  </label>
                </div>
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
                submitting ||
                !creationEnabled ||
                !hasExecutionCapacity ||
                !activeRegion ||
                perRunCredits == null ||
                !hasEnoughWalletBalance
              }
            >
              {submitting ? "Creating..." : "Create Content Monitor"}
            </button>
          </aside>
        </form>
      </div>
    </ClientLayout>
  );
}

export default CreateContentChangeMonitor;
