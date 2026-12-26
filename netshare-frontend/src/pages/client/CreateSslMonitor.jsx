import { useEffect, useMemo, useState } from "react";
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
  SSL_MONITOR_INTERVALS,
  isSslMonitorCreationEnabled,
  validateSslMonitorInput,
} from "./sslMonitorView";
import "./EcommerceMonitors.css";

const HELP_SECTIONS = [
  {
    heading: "What is checked",
    body: "Live port 443 TLS handshakes from verified residential nodes in your chosen region validate hostname match, expiry date, issuer chain, and fingerprint.",
  },
  {
    heading: "Billing & refunds",
    body: "Credits are reserved up to your monitor budget and billed per check. Any unused credits return automatically when a monitor finishes or is cancelled.",
  },
];

const initialForm = {
  name: "",
  targetUrl: "",
  urlsText: "",
  targetRegion: "",
  targetRegions: [],
  warningDays: 30,
  intervalMinutes: 60,
  maxRuns: 24,
  creditBudget: 24,
  emailEnabled: true,
  notifyOnExpiringSoon: true,
  notifyOnExpired: true,
  notifyOnUntrusted: true,
  notifyOnHostnameMismatch: true,
  notifyOnFingerprintChange: true,
  notifyOnRenewal: true,
};

export default function CreateSslMonitor() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const availability = useRegionAvailability();
  const [mode, setMode] = useState("single");
  const [form, setForm] = useState(() => ({
    ...initialForm,
    targetUrl: searchParams.get("targetUrl") || "",
    urlsText: searchParams.get("targetUrl") || "",
    targetRegion: searchParams.get("targetRegion") || "",
    targetRegions: searchParams.get("targetRegion") ? [searchParams.get("targetRegion")] : [],
    intervalMinutes: Number(searchParams.get("intervalMinutes")) || initialForm.intervalMinutes,
    maxRuns: Number(searchParams.get("maxRuns")) || initialForm.maxRuns,
    creditBudget: Number(searchParams.get("creditBudget")) || initialForm.creditBudget,
  }));
  const [enabled, setEnabled] = useState(false);
  const [cloudSupported, setCloudSupported] = useState(true);
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [capabilityError, setCapabilityError] = useState("");
  const [perRun, setPerRun] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [creditsOff, setCreditsOff] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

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
  const effectivePerRun = activeRegion ? perRun : null;
  const fieldErrors = useMemo(
    () => validateSslMonitorInput({ ...form, targetRegion: activeRegion }),
    [form, activeRegion]
  );

  useEffect(() => {
    let active = true;
    Promise.all([axiosInstance.get("/tasks/capabilities"), axiosInstance.get("/wallet")])
      .then(([cap, walletRes]) => {
        if (!active) return;
        setEnabled(isSslMonitorCreationEnabled(cap.data));
        setCloudSupported(isCloudServiceSupported(cap.data, "SSL_CERTIFICATE_MONITOR"));
        setCreditsOff(walletRes.data?.creditDeductionEnabled === false);
        const balance = walletRes.data?.wallet?.balance;
        setWallet(Number.isFinite(balance) ? balance : null);
      })
      .catch((err) => {
        if (active) setCapabilityError(err.response?.data?.message || "Could not verify SSL monitor availability.");
      })
      .finally(() => {
        if (active) setCapabilityLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!activeRegion) return undefined;
    let active = true;
    axiosInstance
      .post("/tasks/estimate", { targetRegion: activeRegion, executionLimit: 1 })
      .then((response) => {
        const value = response.data?.quote?.totalCredits;
        if (active && Number.isInteger(value) && value > 0) {
          setPerRun(value);
          setForm((prev) => ({
            ...prev,
            creditBudget: Math.max(value, Math.min(prev.creditBudget, value * prev.maxRuns)),
          }));
        }
      })
      .catch(() => {
        if (active) setPerRun(null);
      });
    return () => {
      active = false;
    };
  }, [activeRegion]);

  const update = (key, value) =>
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "maxRuns" && effectivePerRun) {
        next.creditBudget = Math.max(
          effectivePerRun,
          Math.min(next.creditBudget, effectivePerRun * Number(value || 1))
        );
      }
      return next;
    });

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    if (!enabled) {
      setError("SSL monitor creation is currently unavailable.");
      return;
    }
    const alertPreferences = {
      emailEnabled: form.emailEnabled,
      notifyOnExpiringSoon: form.notifyOnExpiringSoon,
      notifyOnExpired: form.notifyOnExpired,
      notifyOnUntrusted: form.notifyOnUntrusted,
      notifyOnHostnameMismatch: form.notifyOnHostnameMismatch,
      notifyOnFingerprintChange: form.notifyOnFingerprintChange,
      notifyOnRenewal: form.notifyOnRenewal,
    };

    if (mode === "project") {
      if (!form.name.trim()) {
        setError("Project name is required.");
        return;
      }
      if (!projectUrls.length || projectUrls.length > 25) {
        setError("Provide between 1 and 25 valid HTTPS URLs (one per line).");
        return;
      }
      if (!selectedRegions.length) {
        setError("Select at least one online region.");
        return;
      }
      setSubmitting(true);
      try {
        const idempotencyKey =
          globalThis.crypto?.randomUUID?.() ||
          `sslproj-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await axiosInstance.post(
          "/ssl-monitors/projects",
          {
            name: form.name.trim(),
            targetUrls: projectUrls,
            targetRegions: selectedRegions,
            warningDays: Number(form.warningDays),
            intervalMinutes: Number(form.intervalMinutes),
            maxRunsPerMonitor: Number(form.maxRuns),
            creditLimit: Number(form.creditBudget),
            alertPreferences,
          },
          { headers: { "Idempotency-Key": idempotencyKey } }
        );
        navigate("/client/ssl-monitors");
      } catch (err) {
        setError(err.response?.data?.message || err.message || "Could not create SSL project.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (Object.keys(fieldErrors).length) {
      setError("Review the highlighted fields before submitting.");
      return;
    }
    if (effectivePerRun == null || !activeRegion) {
      setError("A current regional estimate is required before creating an SSL monitor.");
      return;
    }
    if (form.creditBudget < effectivePerRun || form.creditBudget > effectivePerRun * form.maxRuns) {
      setError(`Budget must cover at least one check and not exceed ${effectivePerRun * form.maxRuns} credits.`);
      return;
    }
    setSubmitting(true);
    try {
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `ssl-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const response = await axiosInstance.post(
        "/ssl-monitors",
        {
          ...(form.name.trim() ? { name: form.name.trim() } : {}),
          targetUrl: form.targetUrl.trim(),
          targetRegion: activeRegion,
          warningDays: Number(form.warningDays),
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
          alertPreferences,
        },
        { headers: { "Idempotency-Key": idempotencyKey } }
      );
      const id = response.data?.monitor?._id;
      navigate(id ? `/client/ssl-monitors/${id}` : "/client/ssl-monitors");
    } catch (err) {
      setError(err.response?.data?.message || err.message || "Could not create the SSL monitor.");
    } finally {
      setSubmitting(false);
    }
  };

  const change = (key) => (event) => update(key, event.target.value);
  const insufficientBalance = !creditsOff && wallet != null && Number(form.creditBudget) > wallet;

  return (
    <ClientLayout pageTitle="New SSL Monitor" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="New SSL Certificate Monitor"
          subtitle="Monitor HTTPS certificate expiration, chain trust, and hostname matching."
          helpTitle="SSL Monitor Setup"
          helpSections={HELP_SECTIONS}
          extraActions={
            <Link className="ps-btn-dark" to="/client/ssl-monitors">
              <ArrowLeft size={14} />
              <span>Back to Monitors</span>
            </Link>
          }
        />

        {capabilityError && (
          <div className="ps-alert error" role="alert">
            <span>{capabilityError}</span>
          </div>
        )}
        {!capabilityLoading && !enabled && (
          <div className="ps-alert error" role="status">
            <span>SSL monitor scheduling is currently unavailable.</span>
          </div>
        )}
        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}

        <form className="ec-form-layout" onSubmit={submit} noValidate>
          <section className="ec-panel ec-form">
            <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
              <button
                type="button"
                className={mode === "single" ? "ps-btn-white" : "ps-btn-dark"}
                onClick={() => setMode("single")}
              >
                Single Domain
              </button>
              <button
                type="button"
                className={mode === "project" ? "ps-btn-white" : "ps-btn-dark"}
                onClick={() => setMode("project")}
              >
                Multi-Domain Project
              </button>
            </div>

            <div className="ec-form-grid">
              {mode === "project" ? (
                <>
                  <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                    <span>Project name</span>
                    <input
                      type="text"
                      value={form.name}
                      placeholder="e.g. Production Domains & Checkout SSL"
                      onChange={change("name")}
                    />
                  </label>
                  <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                    <span>Domain HTTPS URLs (one per line, up to 25)</span>
                    <textarea
                      rows={4}
                      value={form.urlsText}
                      placeholder={"https://example.com\nhttps://api.example.com\nhttps://checkout.example.com"}
                      onChange={change("urlsText")}
                    />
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
                              update("targetRegions", next);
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
                                update("targetRegions", next);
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
                      value={form.targetUrl}
                      placeholder="https://example.com"
                      onChange={change("targetUrl")}
                      aria-invalid={Boolean(fieldErrors.targetUrl)}
                    />
                    {fieldErrors.targetUrl && <small className="ec-field-error">{fieldErrors.targetUrl}</small>}
                  </label>

                  <label className="ec-field">
                    <span>Execution region</span>
                    <select value={activeRegion} onChange={change("targetRegion")} disabled={!hasExecutionCapacity} aria-invalid={Boolean(fieldErrors.targetRegion)}>
                      {cloudSupported && (
                        <option value="Cloud">NetShare Cloud (Direct Server)</option>
                      )}
                      {availability.regions?.length ? (
                        availability.regions.map((country) => {
                          const value = country.countryName || country.region;
                          return (
                            <option key={country.countryCode || value} value={value} disabled={!country.available}>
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
                <span>Check frequency</span>
                <select value={form.intervalMinutes} onChange={change("intervalMinutes")}>
                  {SSL_MONITOR_INTERVALS.map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {minutes < 60 ? `Every ${minutes} minutes` : `Every ${minutes / 60} hours`}
                    </option>
                  ))}
                </select>
                {fieldErrors.targetRegion && <small className="ec-field-error">{fieldErrors.targetRegion}</small>}
              </label>

              <label className="ec-field">
                <span>Expiry warning threshold (days)</span>
                <input
                  type="number"
                  value={form.warningDays}
                  min={1}
                  max={90}
                  onChange={change("warningDays")}
                  aria-invalid={Boolean(fieldErrors.warningDays)}
                />
                {fieldErrors.warningDays && <small className="ec-field-error">{fieldErrors.warningDays}</small>}
              </label>

              <label className="ec-field">
                <span>Credit budget</span>
                <input
                  type="number"
                  value={form.creditBudget}
                  min={1}
                  max={50000}
                  onChange={change("creditBudget")}
                  aria-invalid={Boolean(fieldErrors.creditBudget)}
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
                  <span>Maximum scheduled checks{mode === "project" ? " (per domain)" : ""}</span>
                  <input
                    type="number"
                    value={form.maxRuns}
                    min={1}
                    max={500}
                    onChange={change("maxRuns")}
                    aria-invalid={Boolean(fieldErrors.maxRuns)}
                  />
                  {fieldErrors.maxRuns && <small className="ec-field-error">{fieldErrors.maxRuns}</small>}
                  <small>Between 1 and 500 scheduled checks.</small>
                </label>

                <div className="ec-field" style={{ gridColumn: "1 / -1", display: "flex", flexWrap: "wrap", gap: 14 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.emailEnabled} onChange={(e) => update("emailEnabled", e.target.checked)} />
                    <span>Brevo email alerts</span>
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.notifyOnExpiringSoon} onChange={(e) => update("notifyOnExpiringSoon", e.target.checked)} />
                    <span>Expiring soon</span>
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.notifyOnHostnameMismatch} onChange={(e) => update("notifyOnHostnameMismatch", e.target.checked)} />
                    <span>Hostname mismatch</span>
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={form.notifyOnFingerprintChange} onChange={(e) => update("notifyOnFingerprintChange", e.target.checked)} />
                    <span>Fingerprint changes</span>
                  </label>
                </div>
              </div>
            </details>
          </section>

          <aside className="ec-panel ec-budget">
            <h2 style={{ fontSize: 16, marginBottom: 14 }}>Estimated Cost</h2>
            {effectivePerRun == null ? (
              <>
                <strong className="ec-budget-total is-muted">—</strong>
                <span className="ec-budget-note">
                  {activeRegion ? "Pricing estimate pending." : "Select an online region to calculate budget."}
                </span>
              </>
            ) : (
              <strong className="ec-budget-total">
                {form.creditBudget || "—"}
                <small> credits budget</small>
              </strong>
            )}
            <dl>
              <div>
                <dt>Estimated cost / check</dt>
                <dd>{effectivePerRun == null ? "—" : `${effectivePerRun} credits`}</dd>
              </div>
              <div>
                <dt>Wallet balance</dt>
                <dd>{creditsOff ? "Not charged now" : wallet == null ? "—" : `${wallet} credits`}</dd>
              </div>
              <div>
                <dt>Selected region</dt>
                <dd>{activeRegion || "None online"}</dd>
              </div>
              <div>
                <dt>Max checks</dt>
                <dd>{form.maxRuns || "—"}</dd>
              </div>
            </dl>
            {insufficientBalance && (
              <div className="ps-alert error" role="alert" style={{ marginBottom: 12 }}>
                <span>
                  Insufficient balance ({wallet} credits). <Link to="/client/wallet" style={{ color: "#ffffff", fontWeight: 600 }}>Add funds</Link>
                </span>
              </div>
            )}
            <button
              type="submit"
              className="ps-btn-white"
              style={{ width: "100%", height: 42 }}
              disabled={
                capabilityLoading ||
                !enabled ||
                !hasExecutionCapacity ||
                !activeRegion ||
                submitting ||
                effectivePerRun == null ||
                insufficientBalance
              }
            >
              {submitting ? "Creating..." : "Create SSL Monitor"}
            </button>
          </aside>
        </form>
      </div>
    </ClientLayout>
  );
}
