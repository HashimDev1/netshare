import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Send } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { MonitorPageHeader } from "../../components/client/MonitorPagePrimitives";
import { useRegionAvailability } from "../../hooks/useRegionAvailability";
import { isPublicDataFetchEnabled } from "./publicDataFetchView.js";
import {
  BROWSER_VIEWPORT_PRESETS,
  isBrowserPageInspectEnabled,
  parseViewportPreset,
} from "./browserPageInspectView.js";
import { isAllowedDevLocalhostUrl } from "../../utils/devUrlValidation";
import {
  getExternalProvidersForService,
  getSupportedModesForService,
} from "../../utils/serviceCapabilities";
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
  accessibility_testing: "Checks regional HTTP reachability and 17 structural HTML/ARIA accessibility rules (static scan; does not measure CSS contrast or JS DOM).",
  performance_testing: "Measures HTTP response status, latency, TTFB, and payload size from the selected region.",
  localization_testing: "Audits regional HTTP Content-Language headers and localized HTML metadata.",
  PUBLIC_DATA_FETCH: "Fetches a public HTTPS resource (HTML, JSON, or text up to 1 MiB) in Reader & Preview view.",
  BROWSER_PAGE_INSPECT: "Renders an HTTPS page via Android WebView, capturing screenshot, DOM layout overflow, and optional offline axe-core audit.",
  SSL_CERTIFICATE_CHECK: "Inspects live X.509 certificate validity, issuer chain, and expiration countdown.",
};

function SubmitTask() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefillUrl = searchParams.get("targetUrl") || "";
  const prefillService =
    searchParams.get("serviceType") || searchParams.get("service") || "accessibility_testing";
  const prefillRegion = searchParams.get("targetRegion") || "";
  const prefillMultiRegion = searchParams.get("multiRegion") === "1";
  const prefillRunA11yAudit = searchParams.get("runAccessibilityAudit") === "1";
  // Optional ?executionLimit=N prefill (e.g. "Run 5 requests" on the performance report);
  // only an integer within the form's own 1–100 range is accepted.
  const rawPrefillLimit = Number(searchParams.get("executionLimit"));
  const prefillExecutionLimit =
    Number.isInteger(rawPrefillLimit) && rawPrefillLimit >= 1 && rawPrefillLimit <= 100 ? rawPrefillLimit : null;

  const [form, setForm] = useState({
    targetUrl: prefillUrl,
    method: "GET",
    serviceType: prefillService,
    targetRegion: prefillRegion,
    executionLimit: prefillExecutionLimit
      ?? (["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK", "accessibility_testing"].includes(prefillService)
        ? 1
        : 5),
    timeoutMs: 25000,
    repeatIntervalMs: 0,
    maxCreditBudget: "",
  });
  const [multiRegionMode, setMultiRegionMode] = useState(prefillMultiRegion && prefillService === "performance_testing");
  const [selectedRegions, setSelectedRegions] = useState([]);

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
  const [capabilitiesPayload, setCapabilitiesPayload] = useState(null);
  const [executionMode, setExecutionMode] = useState("auto");
  const [performanceProfile, setPerformanceProfile] = useState("network");
  const [externalProvider, setExternalProvider] = useState("");
  const [allocationStrategy, setAllocationStrategy] = useState("single_node");
  const [additionalUrlsText, setAdditionalUrlsText] = useState("");
  const [executionPlan, setExecutionPlan] = useState(null);
  const [walletBalance, setWalletBalance] = useState(null);
  const [creditsOff, setCreditsOff] = useState(false);
  const [viewport, setViewport] = useState("1365x768@1");
  const [pageLoadTimeoutMs, setPageLoadTimeoutMs] = useState(15000);
  const [captureScreenshot, setCaptureScreenshot] = useState(true);
  const [runAccessibilityAudit, setRunAccessibilityAudit] = useState(prefillRunA11yAudit);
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
        setCapabilitiesPayload(capRes.value?.data || null);
        setPublicFetchEnabled(isPublicDataFetchEnabled(capRes.value?.data));
        setBrowserInspectEnabled(isBrowserPageInspectEnabled(capRes.value?.data));
        setSslCheckEnabled(capRes.value?.data?.sslCertificateCheckEnabled === true);
      } else {
        setCapabilitiesPayload(null);
        setPublicFetchEnabled(false);
        setBrowserInspectEnabled(false);
        setSslCheckEnabled(false);
      }
      if (walletRes.status === "fulfilled") {
        setCreditsOff(walletRes.value?.data?.creditDeductionEnabled === false);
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
  const supportedModes = useMemo(
    () => getSupportedModesForService(capabilitiesPayload, form.serviceType),
    [capabilitiesPayload, form.serviceType]
  );
  const effectiveExecutionMode = supportedModes.some((m) => m.id === executionMode)
    ? executionMode
    : (supportedModes[0]?.id || "node");
  const availableExternalProviders = useMemo(
    () => getExternalProvidersForService(capabilitiesPayload, form.serviceType),
    [capabilitiesPayload, form.serviceType]
  );
  const effectiveExternalProvider = availableExternalProviders.some((p) => p.id === externalProvider)
    ? externalProvider
    : (availableExternalProviders[0]?.id || "");
  const requiresAndroidNode = effectiveExecutionMode === "node";
  const hasAvailableCountry = availableCountries.length > 0;
  const matchedRegionObj = availableCountries.find(
    (c) => (c.countryName || c.region).toLowerCase() === form.targetRegion.toLowerCase()
  ) || availableCountries[0] || null;
  const activeRegion = effectiveExecutionMode === "cloud"
    ? "Cloud"
    : matchedRegionObj
      ? matchedRegionObj.countryName || matchedRegionObj.region
      : (requiresAndroidNode ? "" : (form.targetRegion || (effectiveExecutionMode === "external" ? "Global" : "Cloud")));

  const isSingleRunService = ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK"].includes(
    form.serviceType
  );
  const hasValidExecutionLimit =
    Number.isInteger(Number(form.executionLimit)) &&
    Number(form.executionLimit) >= 1 &&
    Number(form.executionLimit) <= 100;

  const isPerformance = form.serviceType === "performance_testing";
  // Real-device page load runs only on an Android node (or node + cloud in hybrid): one cold load, GET.
  const canUsePageLoad = isPerformance && ["node", "hybrid"].includes(effectiveExecutionMode);
  const isPageLoad = canUsePageLoad && performanceProfile === "pageload";
  const parsedAdditionalUrls = useMemo(
    () => additionalUrlsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
    [additionalUrlsText]
  );
  const effectiveRegionsList = useMemo(() => {
    if (isPageLoad || !multiRegionMode || (!isPerformance && allocationStrategy !== "multi_node_verification")) {
      return activeRegion ? [activeRegion] : [];
    }
    const availableSet = new Set(availableCountries.map((c) => c.countryName || c.region));
    const filtered = selectedRegions.filter((r) => availableSet.has(r));
    if (filtered.length > 0) return filtered;
    return activeRegion ? [activeRegion] : [];
  }, [isPerformance, isPageLoad, allocationStrategy, multiRegionMode, selectedRegions, availableCountries, activeRegion]);

  const effectivePricing = effectiveRegionsList.length > 0 && hasValidExecutionLimit ? pricing : null;
  const effectiveQuoteLoading = effectiveRegionsList.length > 0 && hasValidExecutionLimit ? quoteLoading : false;
  const effectiveQuoteError = effectiveRegionsList.length > 0 ? quoteError : "";

  useEffect(() => {
    const limit = Number(form.executionLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || effectiveRegionsList.length === 0) {
      return undefined;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setQuoteLoading(true);
        const [quotes, planRes] = await Promise.all([
          Promise.all(
            effectiveRegionsList.map((reg) =>
              axiosInstance.post(
                "/tasks/estimate",
                {
                  targetRegion: reg,
                  executionLimit: isPageLoad ? 1 : limit,
                  serviceType: form.serviceType,
                  executionMode: isPageLoad ? "node" : effectiveExecutionMode,
                  ...(isPageLoad ? { performanceProfile: "pageload" } : {}),
                },
                { signal: controller.signal }
              )
            ).concat(isPageLoad && effectiveExecutionMode === "hybrid"
              // Hybrid page load also runs one cloud Lighthouse branch, charged separately.
              ? [axiosInstance.post(
                "/tasks/estimate",
                { targetRegion: "Cloud", executionLimit: 1, serviceType: form.serviceType, executionMode: "cloud" },
                { signal: controller.signal }
              )]
              : [])
          ),
          axiosInstance.post(
            "/tasks/plan",
            {
              serviceType: form.serviceType,
              targetUrl: form.targetUrl.trim() || "https://example.com",
              targetUrls: [form.targetUrl.trim() || "https://example.com", ...parsedAdditionalUrls],
              targetRegion: effectiveRegionsList[0],
              targetRegions: effectiveRegionsList,
              executionMode: effectiveExecutionMode,
              externalProvider: effectiveExternalProvider || undefined,
              allocationStrategy,
              executionLimit: limit,
              maxCreditBudget: form.maxCreditBudget !== "" ? Number(form.maxCreditBudget) : undefined,
            },
            { signal: controller.signal }
          ).catch(() => null),
        ]);
        const plan = planRes?.data?.plan || null;
        if (!controller.signal.aborted) setExecutionPlan(plan);
        const quotedTotal = quotes.reduce((sum, r) => sum + Number(r.data?.quote?.totalCredits || 0), 0);
        // The planner does not price page-load runs, so use the page-load quotes directly.
        const totalCredits = isPageLoad ? quotedTotal : (plan?.budgetSummary?.estimatedTotalCredits ?? quotedTotal);
        if (!Number.isFinite(totalCredits) || totalCredits < 1) {
          throw new Error("Invalid price estimate");
        }
        setPricing({
          ...(quotes[0]?.data?.quote || {}),
          totalCredits,
          regionCount: effectiveRegionsList.length,
        });
        setQuoteError("");
      } catch (requestError) {
        if (requestError.code !== "ERR_CANCELED") {
          setPricing(null);
          setExecutionPlan(null);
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
  }, [
    form.executionLimit,
    form.serviceType,
    form.targetUrl,
    form.maxCreditBudget,
    isPageLoad,
    effectiveRegionsList,
    effectiveExecutionMode,
    effectiveExternalProvider,
    allocationStrategy,
    parsedAdditionalUrls,
    quoteRetry,
  ]);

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
      ["PUBLIC_DATA_FETCH", "BROWSER_PAGE_INSPECT", "SSL_CERTIFICATE_CHECK", "accessibility_testing"].includes(value)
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
      const parsedViewport = parseViewportPreset(viewport);
      const isRestrictedService = [
        "PUBLIC_DATA_FETCH",
        "BROWSER_PAGE_INSPECT",
        "SSL_CERTIFICATE_CHECK",
      ].includes(form.serviceType);
      const parsedBudget =
        isPerformance && form.maxCreditBudget !== "" ? Number(form.maxCreditBudget) : null;
      if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < effectivePricing.totalCredits)) {
        throw new Error(`Maximum budget (${parsedBudget} credits) is below estimated cost (${effectivePricing.totalCredits} credits).`);
      }
      const allUrls = [targetUrl.toString()];
      for (const extraRaw of parsedAdditionalUrls) {
        const extraUrl = new URL(extraRaw);
        if (["http:", "https:"].includes(extraUrl.protocol) && !extraUrl.username && !extraUrl.password) {
          allUrls.push(extraUrl.toString());
        }
      }
      const payload = {
        targetUrl: targetUrl.toString(),
        ...(allUrls.length > 1 ? { targetUrls: allUrls } : {}),
        serviceType: form.serviceType,
        targetRegion: effectiveRegionsList[0] || activeRegion || "Cloud",
        ...(effectiveRegionsList.length > 1 ? { targetRegions: effectiveRegionsList } : {}),
        executionMode: effectiveExecutionMode,
        ...(effectiveExecutionMode === "external" && effectiveExternalProvider
          ? { externalProvider: effectiveExternalProvider }
          : {}),
        ...(allocationStrategy !== "single_node" ? { allocationStrategy } : {}),
        executionLimit: isPageLoad ? 1 : Number(form.executionLimit),
        ...(!isRestrictedService ? { method: isPerformance && !isPageLoad ? form.method : "GET" } : {}),
        ...(isPageLoad ? { performanceProfile: "pageload" } : {}),
        ...(isPerformance ? {
          timeoutMs: Number(form.timeoutMs),
          repeatIntervalMs: Number(form.executionLimit) > 1 ? Number(form.repeatIntervalMs) : 0,
          ...(parsedBudget !== null ? { maxCreditBudget: parsedBudget } : {}),
        } : {}),
        ...(form.serviceType === "BROWSER_PAGE_INSPECT"
          ? {
            browserPageInspect: {
              contractVersion: 1,
              viewport: parsedViewport,
              pageLoadTimeoutMs: Number(pageLoadTimeoutMs),
              maxTextBytes: 32768,
              captureScreenshot,
              runAccessibilityAudit,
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
    !creditsOff && walletBalance !== null && effectivePricing && walletBalance < effectivePricing.totalCredits;
  const serviceDisabled =
    (form.serviceType === "PUBLIC_DATA_FETCH" && !publicFetchEnabled) ||
    (form.serviceType === "BROWSER_PAGE_INSPECT" && !browserInspectEnabled) ||
    (form.serviceType === "SSL_CERTIFICATE_CHECK" && !sslCheckEnabled);

  const canSubmit =
    !loading &&
    !effectiveQuoteLoading &&
    Boolean(activeRegion || !requiresAndroidNode) &&
    (!requiresAndroidNode || hasAvailableCountry) &&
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
                {form.serviceType === "accessibility_testing" && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: "1px solid var(--ps-border-subtle)",
                      background: "var(--ps-surface-card)",
                      fontSize: 12.5,
                      color: "var(--ps-text-secondary)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <span>
                      <strong>Scope:</strong> Static HTML scan checks structure (language, title, headings, landmarks, alt text, labels, ARIA, links/buttons) without running CSS/JS.
                    </span>
                    {browserInspectEnabled && (
                      <button
                        type="button"
                        className="ps-btn-dark"
                        style={{ height: 30, fontSize: 12 }}
                        onClick={() => {
                          setRunAccessibilityAudit(true);
                          setForm((prev) => ({
                            ...prev,
                            serviceType: "BROWSER_PAGE_INSPECT",
                            executionLimit: 1,
                          }));
                        }}
                      >
                        Switch to Browser + axe-core Audit
                      </button>
                    )}
                  </div>
                )}
              </label>

              <label className="ec-field">
                <span>Execution mode</span>
                <select
                  id="task-execution-mode"
                  value={effectiveExecutionMode}
                  onChange={(e) => setExecutionMode(e.target.value)}
                >
                  {supportedModes.map((mode) => (
                    <option key={mode.id} value={mode.id}>
                      {mode.label}
                    </option>
                  ))}
                </select>
                <small>
                  {effectiveExecutionMode === "auto"
                    ? "Automatically picks eligible nodes, cloud, or external networks."
                    : effectiveExecutionMode === "cloud"
                      ? "Executes directly via NetShare Cloud without requiring online Android devices."
                      : effectiveExecutionMode === "external"
                        ? "Runs via authorized Globalping / PageSpeed measurement networks."
                        : effectiveExecutionMode === "hybrid"
                          ? "Combines multiple execution sources for verification and cross-comparison."
                          : "Executes over a verified participating Android device."}
                </small>
              </label>

              {effectiveExecutionMode === "external" && availableExternalProviders.length > 0 && (
                <label className="ec-field">
                  <span>External provider</span>
                  <select
                    id="task-external-provider"
                    value={effectiveExternalProvider}
                    onChange={(e) => setExternalProvider(e.target.value)}
                  >
                    {availableExternalProviders.map((prov) => (
                      <option key={prov.id} value={prov.id}>
                        {prov.name}
                      </option>
                    ))}
                  </select>
                  <small>External results remain explicitly separated from Android node data.</small>
                </label>
              )}

              {effectiveExecutionMode !== "external" && (
                <label className="ec-field">
                  <span>Allocation strategy</span>
                  <select
                    id="task-allocation-strategy"
                    value={allocationStrategy}
                    onChange={(e) => setAllocationStrategy(e.target.value)}
                  >
                    <option value="single_node">Single execution</option>
                    <option value="multi_node_verification">Multi-node / multi-region verification</option>
                    <option value="distributed_workload">Distributed workload (multiple URLs)</option>
                  </select>
                </label>
              )}

              {allocationStrategy === "distributed_workload" && (
                <label className="ec-field" style={{ gridColumn: "1 / -1" }}>
                  <span>Additional target URLs (one per line, up to 24 extra)</span>
                  <textarea
                    id="task-additional-urls"
                    rows={3}
                    placeholder={"https://example.com/pricing\nhttps://example.com/docs"}
                    value={additionalUrlsText}
                    onChange={(e) => setAdditionalUrlsText(e.target.value)}
                  />
                </label>
              )}

              <label className="ec-field">
                <span>Execution region</span>
                <select
                  id="task-target-region"
                  name="targetRegion"
                  value={activeRegion}
                  onChange={handleChange}
                  disabled={requiresAndroidNode && !hasAvailableCountry}
                >
                  {!requiresAndroidNode && (
                    <option value={effectiveExecutionMode === "external" ? "Global" : "Cloud"}>
                      {effectiveExecutionMode === "external" ? "Global External Network" : "NetShare Cloud (Direct Server)"}
                    </option>
                  )}
                  {effectiveExecutionMode !== "cloud" && availability.regions?.length > 0 ? (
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
                  ) : requiresAndroidNode ? (
                    <option value="">
                      {availability.loading ? "Checking available regions..." : "No active Android regions online"}
                    </option>
                  ) : null}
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
                  value={isPageLoad ? 1 : form.executionLimit}
                  disabled={isSingleRunService || isPageLoad}
                  onChange={handleChange}
                  required
                />
                {(isSingleRunService || isPageLoad) && <small>Single run per submission for this service.</small>}
              </label>

              {canUsePageLoad && (
                <label className="ec-field">
                  <span>Test type</span>
                  <select
                    id="task-performance-profile"
                    value={performanceProfile}
                    onChange={(event) => setPerformanceProfile(event.target.value)}
                  >
                    <option value="network">Network timing (HTTP request)</option>
                    <option value="pageload">Real-device page load (Android browser)</option>
                  </select>
                  {isPageLoad && (
                    <small>
                      Loads the full page once in an isolated browser on an Android phone whose owner allows page-load
                      tests. Reports paint metrics, layout shift, requests and a filmstrip.
                    </small>
                  )}
                </label>
              )}

              {isPerformance && !isPageLoad && (
                <>
                  <label className="ec-field">
                    <span>HTTP method</span>
                    <select id="task-method" name="method" value={form.method} onChange={handleChange}>
                      <option value="GET">GET (Full response + timing)</option>
                      <option value="HEAD">HEAD (Headers + timing only)</option>
                    </select>
                  </label>
                  <label className="ec-field">
                    <span>Request timeout</span>
                    <select id="task-timeout" name="timeoutMs" value={form.timeoutMs} onChange={handleChange}>
                      {[5000, 10000, 15000, 25000, 30000].map((v) => (
                        <option key={v} value={v}>{v / 1000} seconds</option>
                      ))}
                    </select>
                  </label>
                  {Number(form.executionLimit) > 1 && (
                    <label className="ec-field">
                      <span>Repeat interval</span>
                      <select id="task-repeat-interval" name="repeatIntervalMs" value={form.repeatIntervalMs} onChange={handleChange}>
                        <option value={0}>Back-to-back (0 ms)</option>
                        <option value={500}>500 ms</option>
                        <option value={1000}>1 second</option>
                        <option value={2000}>2 seconds</option>
                        <option value={5000}>5 seconds</option>
                      </select>
                    </label>
                  )}
                  <label className="ec-field">
                    <span>Maximum credit budget (optional)</span>
                    <input
                      id="task-max-budget"
                      type="number"
                      name="maxCreditBudget"
                      min={1}
                      placeholder="Leave blank for quote limit"
                      value={form.maxCreditBudget}
                      onChange={handleChange}
                    />
                  </label>
                  {availableCountries.length > 1 && (
                    <div className="ec-field" style={{ gridColumn: "1 / -1" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={multiRegionMode}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setMultiRegionMode(checked);
                            if (checked && selectedRegions.length === 0 && activeRegion) {
                              setSelectedRegions([activeRegion]);
                            }
                          }}
                        />
                        <span>Compare multiple execution regions in parallel batch</span>
                      </label>
                      {multiRegionMode && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8 }}>
                          {availableCountries.map((c) => {
                            const regName = c.countryName || c.region;
                            const isChecked = effectiveRegionsList.includes(regName);
                            return (
                              <label
                                key={regName}
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 6,
                                  padding: "6px 10px",
                                  borderRadius: 6,
                                  border: `1px solid ${isChecked ? "var(--ps-emerald)" : "var(--ps-border-subtle)"}`,
                                  fontSize: 12.5,
                                  cursor: "pointer",
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => {
                                    setSelectedRegions((prev) =>
                                      prev.includes(regName)
                                        ? prev.filter((item) => item !== regName)
                                        : [...prev, regName]
                                    );
                                  }}
                                />
                                <span>{regName} ({c.eligibleNodes} ready)</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {form.serviceType === "BROWSER_PAGE_INSPECT" && browserInspectEnabled && (
                <>
                  <label className="ec-field">
                    <span>Device &amp; Viewport Preset (Android WebView)</span>
                    <select value={viewport} onChange={(e) => setViewport(e.target.value)}>
                      {BROWSER_VIEWPORT_PRESETS.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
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
                  <p style={{ gridColumn: "1 / -1", margin: 0, fontSize: 12, color: "var(--ps-text-secondary)" }}>
                    Executed on Android WebView using the selected viewport dimensions (not Chrome Desktop, and does not compute Lighthouse or Core Web Vitals scores).
                  </p>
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
                      checked={runAccessibilityAudit}
                      onChange={(e) => setRunAccessibilityAudit(e.target.checked)}
                    />
                    <span>Run rendered browser accessibility audit (offline axe-core for color contrast, ARIA, &amp; DOM checks)</span>
                  </label>
                </>
              )}
            </div>

            {!availability.loading && requiresAndroidNode && !hasAvailableCountry && (
              <div className="ps-alert error" role="status" style={{ marginTop: 14, marginBottom: 0 }}>
                <span>No eligible regional nodes are currently online. Switch execution mode to Automatic Recommended or Cloud to run without Android nodes.</span>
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
                <dd>{creditsOff ? "Not charged now" : walletBalance == null ? "—" : `${walletBalance} credits`}</dd>
              </div>
              <div>
                <dt>Execution count</dt>
                <dd>{form.executionLimit}</dd>
              </div>
              <div>
                <dt>Selected region{effectiveRegionsList.length > 1 ? "s" : ""}</dt>
                <dd>{effectiveRegionsList.length ? effectiveRegionsList.join(", ") : "None online"}</dd>
              </div>
              <div>
                <dt>Eligible nodes</dt>
                <dd>
                  {effectiveExecutionMode === "cloud"
                    ? "Cloud ready (0 nodes needed)"
                    : (hasAvailableCountry ? `${eligibleNodeCount} ready` : (requiresAndroidNode ? "0 online" : "Cloud/Ext ready"))}
                </dd>
              </div>
              {executionPlan && (
                <div>
                  <dt>Planned mode</dt>
                  <dd style={{ textTransform: "capitalize" }}>{executionPlan.approvedMode || effectiveExecutionMode}</dd>
                </div>
              )}
            </dl>
            {executionPlan?.recommendationReason && (
              <p style={{ margin: "0 0 12px", fontSize: 12, color: "var(--ps-text-muted)" }}>
                {executionPlan.recommendationReason}
              </p>
            )}

            {insufficientBalance && (
              <div className="ps-alert error" role="alert" style={{ marginBottom: 12 }}>
                <span>
                  Insufficient balance ({walletBalance} available, {effectivePricing.totalCredits} required).{" "}
                  <Link to="/client/wallet" style={{ color: "var(--ps-text-primary, #ffffff)", fontWeight: 600 }}>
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
