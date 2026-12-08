import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Send } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { MonitorPageHeader } from "../../components/client/MonitorPagePrimitives";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import { isPublicDataFetchEnabled } from "./publicDataFetchView.js";
import { isBrowserPageInspectEnabled } from "./browserPageInspectView.js";
import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation";
import "./EcommerceMonitors.css";

const HELP_SECTIONS = [
  {
    heading: "How execution works",
    bullets: [
      "1. Quote Lock: Pricing is computed from regional availability and execution count.",
      "2. Node Assignment: An eligible verified device in your selected region accepts the run.",
      "3. Encrypted Dispatch & Results: The public check executes over encrypted routing and logs findings to your account.",
    ],
  },
  {
    heading: "Credit settlement",
    body: "Credits are reserved upon submission and settled only after verified task completion. Unused or failed credits are refunded according to platform rules.",
  },
];

const SERVICE_DESCRIPTIONS = {
  accessibility_testing: "Checks regional HTTP availability and core HTML accessibility attributes.",
  performance_testing: "Measures HTTP response status, latency, TTFB, and payload size from the selected region.",
  localization_testing: "Audits regional HTTP Content-Language headers and localized HTML metadata.",
  PUBLIC_DATA_FETCH: "Fetches a public HTTPS resource (HTML, JSON, or text up to 1 MiB) in Reader & Preview view.",
  BROWSER_PAGE_INSPECT: "Renders an HTTPS page via controlled mobile WebView, capturing bounded text and screenshot.",
  SSL_CERTIFICATE_CHECK: "Inspects live X.509 certificate validity, issuer chain, and expiration countdown.",
};

function SubmitTask() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefillUrl = searchParams.get("targetUrl") || "";
  const prefillService =
    searchParams.get("serviceType") || searchParams.get("service") || "accessibility_testing";
  const prefillRegion = searchParams.get("targetRegion") || "";

  const [form, setForm] = useState({
    targetUrl: prefillUrl,
    method: "GET",
    serviceType: prefillService,
    targetRegion: prefillRegion,
    executionLimit: ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK"].includes(prefillService)
      ? 1
      : 5,
  });

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const availability = useRegionAvailability();
  const [pricing, setPricing] = useState(null);
  const [quoteLoading, setQuoteLoading] = useState(true);
  const [quoteError, setQuoteError] = useState("");
  const [quoteRetry, setQuoteRetry] = useState(0);
  const [publicFetchEnabled, setPublicFetchEnabled] = useState(false);
  const [browserInspectEnabled, setBrowserInspectEnabled] = useState(false);
  const [sslCheckEnabled, setSslCheckEnabled] = useState(false);
  const [walletBalance, setWalletBalance] = useState(null);
  const [viewport, setViewport] = useState("1365x768");
  const [pageLoadTimeoutMs, setPageLoadTimeoutMs] = useState(15000);
  const [captureScreenshot, setCaptureScreenshot] = useState(true);
  const idempotencyKeyRef = useRef("");
  const requestSignatureRef = useRef("");

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      axiosInstance.get("/tasks/capabilities"),
      axiosInstance.get("/wallet"),
    ]).then(([capRes, walletRes]) => {
      if (!active) return;
      if (capRes.status === "fulfilled") {
        setPublicFetchEnabled(isPublicDataFetchEnabled(capRes.value?.data));
        setBrowserInspectEnabled(isBrowserPageInspectEnabled(capRes.value?.data));
        setSslCheckEnabled(capRes.value?.data?.sslCertificateCheckEnabled === true);
      } else {
        setPublicFetchEnabled(false);
        setBrowserInspectEnabled(false);
        setSslCheckEnabled(false);
      }
      if (walletRes.status === "fulfilled") {
        setWalletBalance(walletRes.value?.data?.wallet?.balance ?? null);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const availableCountries = useMemo(
    () => (availability.regions || []).filter((c) => c.available),
    [availability.regions]
  );
  const hasAvailableCountry = availableCountries.length > 0;
  const matchedRegionObj = availableCountries.find(
    (c) => (c.countryName || c.region).toLowerCase() === form.targetRegion.toLowerCase()
  ) || availableCountries[0] || null;
  const activeRegion = matchedRegionObj ? matchedRegionObj.countryName || matchedRegionObj.region : "";

  const isSingleRunService = ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK"].includes(
    form.serviceType
  );
  const hasValidExecutionLimit =
    Number.isInteger(Number(form.executionLimit)) &&
    Number(form.executionLimit) >= 1 &&
    Number(form.executionLimit) <= 100;

  const effectivePricing = activeRegion && hasValidExecutionLimit ? pricing : null;
  const effectiveQuoteLoading = activeRegion && hasValidExecutionLimit ? quoteLoading : false;
  const effectiveQuoteError = activeRegion ? quoteError : "";

  useEffect(() => {
    const limit = Number(form.executionLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !activeRegion) {
      return undefined;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setQuoteLoading(true);
        const res = await axiosInstance.post(
          "/tasks/estimate",
          { targetRegion: activeRegion, executionLimit: limit, serviceType: form.serviceType },
          { signal: controller.signal }
        );
        if (
          !Number.isFinite(res.data?.quote?.totalCredits) ||
          res.data.quote.totalCredits < 1
        ) {
          throw new Error("Invalid price estimate");
        }
        setPricing(res.data.quote);
        setQuoteError("");
      } catch (requestError) {
        if (requestError.code !== "ERR_CANCELED") {
          setPricing(null);
          setQuoteError(
            requestError.response?.data?.message || "Price estimate unavailable."
          );
        }
      } finally {
        if (!controller.signal.aborted) setQuoteLoading(false);
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [form.executionLimit, form.serviceType, activeRegion, quoteRetry]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    if (name === "targetRegion" || name === "executionLimit") {
      setPricing(null);
      setQuoteError("");
      const nextLimit = name === "executionLimit" ? Number(value) : Number(form.executionLimit);
      setQuoteLoading(Number.isInteger(nextLimit) && nextLimit >= 1 && nextLimit <= 100);
    }
    const nextForm = { ...form, [name]: value };
    if (
      name === "serviceType" &&
      ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK"].includes(value)
    ) {
      nextForm.executionLimit = 1;
    }
    setForm(nextForm);
  };

  const handleSubmitTask = async (e) => {
    e.preventDefault();
    if (loading) return;
    setMessage("");
    setError("");
    if (!effectivePricing || effectiveQuoteLoading || !hasValidExecutionLimit) {
      setError("Wait for a valid price estimate before submitting.");
      return;
    }
    if (form.serviceType === "PUBLIC_DATA_FETCH" && !publicFetchEnabled) {
      setError("Public Data Fetch is currently unavailable.");
      return;
    }
    if (form.serviceType === "BROWSER_PAGE_INSPECT" && !browserInspectEnabled) {
      setError("Browser Page Inspect is currently unavailable.");
      return;
    }
    if (form.serviceType === "SSL_CERTIFICATE_CHECK" && !sslCheckEnabled) {
      setError("SSL Certificate Check is currently unavailable.");
      return;
    }

    let targetUrl;
    try {
      targetUrl = new URL(form.targetUrl.trim());
      if (
        !["http:", "https:"].includes(targetUrl.protocol) ||
        targetUrl.username ||
        targetUrl.password
      ) {
        throw new Error("Invalid URL");
      }
      const allowLocal = isAllowedDevLocalhostUrl(targetUrl);
      if (
        ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK"].includes(
          form.serviceType
        ) &&
        ((!allowLocal && (targetUrl.protocol !== "https:" || (targetUrl.port && targetUrl.port !== "443"))) ||
          Number(form.executionLimit) !== 1)
      ) {
        throw new Error("This service requires one public HTTPS URL on port 443.");
      }
    } catch (urlErr) {
      setError(urlErr.message || "Enter a valid public HTTP or HTTPS URL without embedded credentials.");
      return;
    }

    setLoading(true);
    try {
      const browserOption = viewport.split("x").map(Number);
      const isRestrictedService = [
        "PUBLIC_DATA_FETCH",
        "BROWSER_PAGE_INSPECT",
        "SSL_CERTIFICATE_CHECK",
      ].includes(form.serviceType);
      const payload = {
        targetUrl: targetUrl.toString(),
        serviceType: form.serviceType,
        targetRegion: activeRegion,
        executionLimit: Number(form.executionLimit),
        ...(!isRestrictedService ? { method: form.method } : {}),
        ...(form.serviceType === "BROWSER_PAGE_INSPECT"
          ? {
              browserPageInspect: {
                contractVersion: 1,
                viewport: {
                  width: browserOption[0],
                  height: browserOption[1],
                  deviceScaleFactor: 1,
                },
                pageLoadTimeoutMs: Number(pageLoadTimeoutMs),
                maxTextBytes: 32768,
                captureScreenshot,
              },
            }
          : {}),
      };

      const signature = JSON.stringify(payload);
      if (!idempotencyKeyRef.current || requestSignatureRef.current !== signature) {
        requestSignatureRef.current = signature;
        idempotencyKeyRef.current =
          globalThis.crypto?.randomUUID?.() ||
          `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      }
      const res = await axiosInstance.post("/tasks", payload, {
        headers: { "Idempotency-Key": idempotencyKeyRef.current },
      });

      const createdTaskId = res.data?.task?._id;
      idempotencyKeyRef.current = "";
      requestSignatureRef.current = "";
      setMessage(res.data.message || "Task submitted successfully.");

      setTimeout(() => {
        navigate(createdTaskId ? `/client/tasks/${createdTaskId}` : "/client/tasks");
      }, 600);
    } catch (err) {
      setError(
        err.response?.data?.message ||
          (err.response ? "Task submission failed. Please retry." : "Cannot reach the backend.")
      );
    } finally {
      setLoading(false);
    }
  };

  const insufficientBalance =
    walletBalance !== null && effectivePricing && walletBalance < effectivePricing.totalCredits;
  const serviceDisabled =
    (form.serviceType === "PUBLIC_DATA_FETCH" && !publicFetchEnabled) ||
    (form.serviceType === "BROWSER_PAGE_INSPECT" && !browserInspectEnabled) ||
    (form.serviceType === "SSL_CERTIFICATE_CHECK" && !sslCheckEnabled);

  const canSubmit =
    !loading &&
    !effectiveQuoteLoading &&
    Boolean(activeRegion) &&
    hasAvailableCountry &&
    Boolean(effectivePricing) &&
    hasValidExecutionLimit &&
    !serviceDisabled &&
    !insufficientBalance;

  const eligibleNodeCount = matchedRegionObj ? Number(matchedRegionObj.eligibleNodes || 0) : 0;

  return (
    <ClientLayout pageTitle="Submit Task" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="Submit Task"
          subtitle="Run a regional web check or inspection across verified NetShare nodes."
          helpTitle="Task Execution Guide"
          helpSections={HELP_SECTIONS}
          extraActions={
            <Link to="/client/tasks" className="ps-btn-dark">
              <ArrowLeft size={14} />
              <span>My Tasks</span>
            </Link>
          }
        />

        {message && (
          <div className="ps-alert success" role="status">
            <span>{message}</span>
          </div>
        )}
        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}
        {effectiveQuoteError && (
          <div className="ps-alert error" role="alert">
            <span>{effectiveQuoteError}</span>
            <button
              type="button"
              className="ps-btn-dark"
              style={{ height: 30, padding: "0 10px", fontSize: 12 }}
              onClick={() => {
                setQuoteLoading(true);
                setQuoteRetry((v) => v + 1);
              }}
            >
              <RefreshCw size={12} /> Retry
            </button>
          </div>
        )}

        <form className="ec-form-layout" onSubmit={handleSubmitTask}>
          <section className="ec-panel ec-form">
            <div className="ec-form-grid">
              <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                <span>Target website URL</span>
                <input
                  id="task-target-url"
                  type="url"
                  name="targetUrl"
                  placeholder="https://example.com"
                  value={form.targetUrl}
                  onChange={handleChange}
                  required
                />
                <small>Enter a public HTTP or HTTPS URL without embedded credentials.</small>
              </label>

              <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                <span>Service</span>
                <select
                  id="task-service-type"
                  name="serviceType"
                  value={form.serviceType}
                  onChange={handleChange}
                >
                  <option value="accessibility_testing">Accessibility Testing</option>
                  <option value="performance_testing">Performance Testing</option>
                  <option value="localization_testing">Localization Testing</option>
                  <option value="PUBLIC_DATA_FETCH" disabled={!publicFetchEnabled}>
                    Public Data Intelligence{publicFetchEnabled ? "" : " (Unavailable)"}
                  </option>
                  <option value="BROWSER_PAGE_INSPECT" disabled={!browserInspectEnabled}>
                    Browser Page Inspection{browserInspectEnabled ? "" : " (Unavailable)"}
                  </option>
                  <option value="SSL_CERTIFICATE_CHECK" disabled={!sslCheckEnabled}>
                    SSL Certificate Check{sslCheckEnabled ? "" : " (Unavailable)"}
                  </option>
                </select>
                <small>{SERVICE_DESCRIPTIONS[form.serviceType] || ""}</small>
              </label>

              <label className="ec-field">
                <span>Execution region</span>
                <select
                  id="task-target-region"
                  name="targetRegion"
                  value={activeRegion}
                  onChange={handleChange}
                  disabled={!hasAvailableCountry}
                >
                  {availability.regions?.length > 0 ? (
                    availability.regions.map((c) => {
                      const name = c.countryName || c.region;
                      const code = c.countryCode;
                      return (
                        <option key={code || name} value={name} disabled={!c.available}>
                          {name} {code && code !== "UNKNOWN" ? `(${code})` : ""} —{" "}
                          {c.available
                            ? `${c.eligibleNodes} ready`
                            : c.onlineNodes > 0
                              ? "Busy"
                              : "Offline"}
                        </option>
                      );
                    })
                  ) : (
                    <option value="">
                      {availability.loading ? "Checking available regions..." : "No regions available"}
                    </option>
                  )}
                </select>
              </label>

              <label className="ec-field">
                <span>Execution count</span>
                <input
                  id="task-execution-limit"
                  type="number"
                  name="executionLimit"
                  min={1}
                  max={100}
                  value={form.executionLimit}
                  disabled={isSingleRunService}
                  onChange={handleChange}
                  required
                />
                {isSingleRunService && <small>Single run per submission for this service.</small>}
              </label>

              {form.serviceType === "BROWSER_PAGE_INSPECT" && browserInspectEnabled && (
                <>
                  <label className="ec-field">
                    <span>Viewport size</span>
                    <select value={viewport} onChange={(e) => setViewport(e.target.value)}>
                      <option value="1280x720">1280 × 720</option>
                      <option value="1365x768">1365 × 768</option>
                      <option value="1920x1080">1920 × 1080</option>
                    </select>
                  </label>
                  <label className="ec-field">
                    <span>Page load timeout</span>
                    <select
                      value={pageLoadTimeoutMs}
                      onChange={(e) => setPageLoadTimeoutMs(e.target.value)}
                    >
                      {[5000, 10000, 15000, 20000].map((val) => (
                        <option key={val} value={val}>
                          {val / 1000} seconds
                        </option>
                      ))}
                    </select>
                  </label>
                  <label
                    style={{
                      gridColumn: "1 / -1",
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 13,
                      color: "var(--ps-text-secondary)",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={captureScreenshot}
                      onChange={(e) => setCaptureScreenshot(e.target.checked)}
                    />
                    <span>Include page screenshot</span>
                  </label>
                </>
              )}
            </div>

            {!availability.loading && !hasAvailableCountry && (
              <div className="ps-alert error" role="status" style={{ marginTop: 14, marginBottom: 0 }}>
                <span>No eligible regional nodes are currently online.</span>
              </div>
            )}
          </section>

          <aside className="ec-panel ec-budget">
            <h2 style={{ fontSize: 16, marginBottom: 14 }}>Estimated Cost</h2>
            {effectiveQuoteLoading ? (
              <strong className="ec-budget-total is-muted">Calculating…</strong>
            ) : effectivePricing ? (
              <strong className="ec-budget-total">
                {effectivePricing.totalCredits}
                <small> credits</small>
              </strong>
            ) : (
              <>
                <strong className="ec-budget-total is-muted">—</strong>
                <span className="ec-budget-note">
                  {activeRegion ? (quoteError || "Estimate will appear once pricing loads.") : "Select an online region to view estimated credits."}
                </span>
              </>
            )}
            <dl>
              <div>
                <dt>Wallet balance</dt>
                <dd>{walletBalance == null ? "—" : `${walletBalance} credits`}</dd>
              </div>
              <div>
                <dt>Execution count</dt>
                <dd>{form.executionLimit}</dd>
              </div>
              <div>
                <dt>Selected region</dt>
                <dd>{activeRegion || "None online"}</dd>
              </div>
              <div>
                <dt>Eligible nodes</dt>
                <dd>{hasAvailableCountry ? `${eligibleNodeCount} ready` : "0 online"}</dd>
              </div>
            </dl>

            {insufficientBalance && (
              <div className="ps-alert error" role="alert" style={{ marginBottom: 12 }}>
                <span>
                  Insufficient balance ({walletBalance} available, {effectivePricing.totalCredits} required).{" "}
                  <Link to="/client/wallet" style={{ color: "#ffffff", fontWeight: 600 }}>
                    Add funds
                  </Link>
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={!canSubmit}
              className="ps-btn-white"
              style={{ width: "100%", height: 42 }}
            >
              <Send size={15} />
              <span>{loading ? "Submitting..." : "Submit Task"}</span>
            </button>
          </aside>
        </form>
      </div>
    </ClientLayout>
  );
}

export default SubmitTask;
