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
  CONDITION_OPTIONS,
  ECOMMERCE_INTERVALS,
  isEcommerceCreationEnabled,
  validateEcommerceInput,
} from "./ecommerceMonitorView";
import "./EcommerceMonitors.css";

const HELP_SECTIONS = [
  {
    heading: "Supported pages",
    body: "Supports public HTTPS product URLs using JSON-LD, OpenGraph, CSS selectors, or public JSON product feeds.",
  },
  {
    heading: "Pricing & extraction",
    body: "Only validated price and stock fields observed on the page are saved. Unused budget refunds cleanly on cancellation.",
  },
];

const initialForm = {
  projectId: "",
  productName: "",
  productGroupName: "",
  productUrl: "",
  targetRegion: "",
  priceFieldPath: "auto",
  // Empty currency = use the one shown on the page.
  currency: "",
  stockFieldPath: "auto",
  condition: "unknown",
  variant: "",
  seller: "",
  brand: "",
  sku: "",
  gtin: "",
  priceBelow: "",
  priceDropPercent: "",
  priceIncreaseEnabled: false,
  restockAlert: true,
  outOfStockAlert: true,
  intervalMinutes: 60,
  maxRuns: 24,
  creditBudget: 24,
};

export default function CreateEcommerceMonitor() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const availability = useRegionAvailability();
  const [form, setForm] = useState(() => ({
    ...initialForm,
    projectId: searchParams.get("projectId") || "",
    productGroupName: searchParams.get("productGroupName") || "",
    productUrl: searchParams.get("targetUrl") || searchParams.get("productUrl") || "",
    targetRegion: searchParams.get("targetRegion") || "",
    intervalMinutes: Number(searchParams.get("intervalMinutes")) || initialForm.intervalMinutes,
    maxRuns: Number(searchParams.get("maxRuns")) || initialForm.maxRuns,
    creditBudget: Number(searchParams.get("creditBudget")) || initialForm.creditBudget,
  }));
  const [projects, setProjects] = useState([]);
  const [newProjectName, setNewProjectName] = useState("");
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoveryResult, setDiscoveryResult] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [cloudSupported, setCloudSupported] = useState(true);
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [capabilityError, setCapabilityError] = useState("");
  const [perRun, setPerRun] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [creditsOff, setCreditsOff] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitTried, setSubmitTried] = useState(false);

  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const hasExecutionCapacity = hasAvailableCountry || cloudSupported;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion, { cloudSupported });
  const effectivePerRun = activeRegion ? perRun : null;
  const fieldErrors = useMemo(
    () => validateEcommerceInput({ ...form, targetRegion: activeRegion }),
    [form, activeRegion]
  );

  // Empty fields are only marked after the first attempt to submit.
  const shownErrors = submitTried
    ? fieldErrors
    : Object.fromEntries(Object.entries(fieldErrors).filter(([key]) => String(form[key] ?? "").trim()));

  useEffect(() => {
    let active = true;
    Promise.all([
      axiosInstance.get("/tasks/capabilities"),
      axiosInstance.get("/wallet"),
      axiosInstance.get("/ecommerce-monitors/projects?limit=50").catch(() => ({ data: { projects: [] } })),
    ])
      .then(([cap, walletResponse, projResponse]) => {
        if (!active) return;
        setEnabled(isEcommerceCreationEnabled(cap.data));
        setCloudSupported(isCloudServiceSupported(cap.data, "ECOMMERCE_MONITOR"));
        setCreditsOff(walletResponse.data?.creditDeductionEnabled === false);
        const balance = walletResponse.data?.wallet?.balance;
        setWallet(Number.isFinite(balance) ? balance : null);
        setProjects(Array.isArray(projResponse.data?.projects) ? projResponse.data.projects : []);
      })
      .catch((err) => {
        if (active) setCapabilityError(err.response?.data?.message || "Could not verify service availability.");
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
    setSubmitTried(true);
    if (Object.keys(fieldErrors).length) {
      setError("Review the highlighted fields before submitting.");
      return;
    }
    if (!enabled) {
      setError("Product monitor creation is currently unavailable.");
      return;
    }
    if (effectivePerRun == null || !activeRegion) {
      setError("A current regional estimate is required before creating a monitor.");
      return;
    }
    if (form.creditBudget < effectivePerRun || form.creditBudget > effectivePerRun * form.maxRuns) {
      setError(`Budget must cover at least one check and not exceed ${effectivePerRun * form.maxRuns} credits.`);
      return;
    }
    setSubmitting(true);
    try {
      let resolvedProjectId = form.projectId || null;
      if (!resolvedProjectId && newProjectName.trim()) {
        const projRes = await axiosInstance.post("/ecommerce-monitors/projects", {
          name: newProjectName.trim(),
          targetRegion: activeRegion,
          ...(form.currency.trim() ? { currency: form.currency.trim().toUpperCase() } : {}),
          intervalMinutes: Number(form.intervalMinutes),
          maxRunsPerMonitor: Number(form.maxRuns),
        });
        resolvedProjectId = projRes.data?.project?._id || null;
      }

      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `ecom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const identifiers = {};
      if (form.sku.trim()) identifiers.sku = form.sku.trim();
      if (form.gtin.trim()) identifiers.gtin = form.gtin.trim();

      const response = await axiosInstance.post(
        "/ecommerce-monitors",
        {
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          productName: form.productName.trim(),
          ...(form.productGroupName.trim() ? { productGroupName: form.productGroupName.trim() } : {}),
          productUrl: form.productUrl.trim(),
          priceFieldPath: form.priceFieldPath.trim(),
          targetRegion: activeRegion,
          ...(form.currency.trim() ? { currency: form.currency.trim().toUpperCase() } : {}),
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
          stockFieldPath: form.stockFieldPath.trim() || null,
          condition: form.condition || "unknown",
          ...(form.variant.trim() ? { variant: form.variant.trim() } : {}),
          ...(form.seller.trim() ? { seller: form.seller.trim() } : {}),
          ...(Object.keys(identifiers).length ? { identifiers } : {}),
          alertRules: {
            ...(form.priceBelow.trim() ? { priceBelow: form.priceBelow.trim() } : {}),
            ...(form.priceDropPercent.trim() ? { priceDropPercent: Number(form.priceDropPercent) } : {}),
            priceIncreaseEnabled: Boolean(form.priceIncreaseEnabled),
            restockAlert: Boolean(form.restockAlert),
            outOfStockAlert: Boolean(form.outOfStockAlert),
          },
        },
        { headers: { "Idempotency-Key": idempotencyKey } }
      );
      const id = response.data?.monitor?._id;
      if (!id) throw new Error("The server response did not include the created monitor.");
      navigate(`/client/ecommerce-monitors/${id}`);
    } catch (err) {
      setError(err.response?.data?.message || err.message || "Could not create the monitor.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDiscoverCandidates = async () => {
    if (!form.productName.trim()) {
      setError("Enter a product name first to search previously collected research & monitors.");
      return;
    }
    setDiscoverBusy(true);
    setError("");
    try {
      const res = await axiosInstance.post("/ecommerce-monitors/discover", {
        productName: form.productName.trim(),
        brand: form.brand.trim() || null,
      });
      setDiscoveryResult(res.data || { candidates: [] });
    } catch (err) {
      setError(err.response?.data?.message || "Candidate discovery failed.");
    } finally {
      setDiscoverBusy(false);
    }
  };

  const change = (key) => (event) => update(key, event.target.value);
  const insufficientBalance = !creditsOff && wallet != null && Number(form.creditBudget) > wallet;

  return (
    <ClientLayout pageTitle="New E-commerce Monitor" pageSubtitle="">
      <div className="ps-monitor-page">
        <MonitorPageHeader
          title="New Product Monitor"
          subtitle="Track public product pricing, discounts, and stock availability."
          helpTitle="E-commerce Monitor Setup"
          helpSections={HELP_SECTIONS}
          extraActions={
            <Link className="ps-btn-dark" to="/client/ecommerce-monitors">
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
            <span>E-commerce monitor creation is currently unavailable.</span>
          </div>
        )}
        {error && (
          <div className="ps-alert error" role="alert">
            <span>{error}</span>
          </div>
        )}

        <form className="ec-form-layout" onSubmit={submit} noValidate>
          <section className="ec-panel ec-form">
            <div className="ec-form-grid">
              <label className="ec-field">
                <span>Monitoring Project (optional)</span>
                <select value={form.projectId} onChange={change("projectId")}>
                  <option value="">Standalone monitor (or create new below)</option>
                  {projects.map((proj) => (
                    <option key={proj._id} value={proj._id}>
                      {proj.name} ({proj.summary?.monitoredListings || 0} listings)
                    </option>
                  ))}
                </select>
              </label>

              {!form.projectId && (
                <label className="ec-field">
                  <span>Or create new project name</span>
                  <input
                    type="text"
                    value={newProjectName}
                    placeholder="e.g. Electronics Price Watch"
                    onChange={(e) => setNewProjectName(e.target.value)}
                  />
                </label>
              )}

              <label className="ec-field">
                <span>Product name</span>
                <input
                  type="text"
                  value={form.productName}
                  placeholder="Wireless mechanical keyboard"
                  onChange={change("productName")}
                  aria-invalid={Boolean(shownErrors.productName)}
                />
                {shownErrors.productName && <small className="ec-field-error">{shownErrors.productName}</small>}
              </label>

              <label className="ec-field">
                <span>Product HTTPS URL</span>
                <input
                  type="url"
                  value={form.productUrl}
                  placeholder="https://shop.example/product/42"
                  onChange={change("productUrl")}
                  aria-invalid={Boolean(shownErrors.productUrl)}
                />
                {shownErrors.productUrl && <small className="ec-field-error">{shownErrors.productUrl}</small>}
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="ps-btn-dark"
                    style={{ height: 30, fontSize: 12, padding: "0 10px" }}
                    disabled={discoverBusy}
                    onClick={handleDiscoverCandidates}
                  >
                    {discoverBusy ? "Searching evidence..." : "Discover Candidate URLs"}
                  </button>
                  <small>Searches your collected research and monitors (never invents URLs)</small>
                </div>
              </label>

              <label className="ec-field">
                <span>Execution region</span>
                <select value={activeRegion} onChange={change("targetRegion")} disabled={!hasExecutionCapacity} aria-invalid={Boolean(shownErrors.targetRegion)}>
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
                {shownErrors.targetRegion && <small className="ec-field-error">{shownErrors.targetRegion}</small>}
              </label>

              <label className="ec-field">
                <span>Check frequency</span>
                <select value={form.intervalMinutes} onChange={change("intervalMinutes")}>
                  {ECOMMERCE_INTERVALS.map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {minutes < 60 ? `Every ${minutes} minutes` : `Every ${minutes / 60} hours`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ec-field">
                <span>Currency</span>
                <input
                  type="text"
                  value={form.currency}
                  placeholder="Same as the page"
                  maxLength={3}
                  onChange={change("currency")}
                  aria-invalid={Boolean(shownErrors.currency)}
                />
                {shownErrors.currency
                  ? <small className="ec-field-error">{shownErrors.currency}</small>
                  : <small>Leave empty to use the currency shown on the page.</small>}
              </label>

              <label className="ec-field">
                <span>Credit budget</span>
                <input
                  type="number"
                  value={form.creditBudget}
                  min={1}
                  max={50000}
                  onChange={change("creditBudget")}
                  aria-invalid={Boolean(shownErrors.creditBudget)}
                />
                {shownErrors.creditBudget && <small className="ec-field-error">{shownErrors.creditBudget}</small>}
              </label>
            </div>

            <details style={{ marginTop: 16 }}>
              <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--ps-text-secondary)", fontWeight: 500 }}>
                Advanced Settings
              </summary>
              <div className="ec-form-grid" style={{ marginTop: 12 }}>
                <label className="ec-field">
                  <span>Price extractor / path</span>
                  <input
                    type="text"
                    value={form.priceFieldPath}
                    placeholder="auto"
                    onChange={change("priceFieldPath")}
                    aria-invalid={Boolean(shownErrors.priceFieldPath)}
                  />
                  {shownErrors.priceFieldPath && <small className="ec-field-error">{shownErrors.priceFieldPath}</small>}
                  <small>Use auto, product.price, meta:og:price:amount, or css:.price</small>
                </label>

                <label className="ec-field">
                  <span>Stock selector / path (optional)</span>
                  <input
                    type="text"
                    value={form.stockFieldPath}
                    placeholder="auto"
                    onChange={change("stockFieldPath")}
                    aria-invalid={Boolean(shownErrors.stockFieldPath)}
                  />
                  {shownErrors.stockFieldPath && <small className="ec-field-error">{shownErrors.stockFieldPath}</small>}
                </label>

                <label className="ec-field">
                  <span>Maximum scheduled checks</span>
                  <input
                    type="number"
                    value={form.maxRuns}
                    min={1}
                    max={500}
                    onChange={change("maxRuns")}
                    aria-invalid={Boolean(shownErrors.maxRuns)}
                  />
                  {shownErrors.maxRuns && <small className="ec-field-error">{shownErrors.maxRuns}</small>}
                </label>

                <label className="ec-field">
                  <span>Comparison group name</span>
                  <input
                    type="text"
                    value={form.productGroupName}
                    placeholder="Defaults to product name"
                    onChange={change("productGroupName")}
                  />
                </label>

                <label className="ec-field">
                  <span>Condition</span>
                  <select value={form.condition} onChange={change("condition")}>
                    {CONDITION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                <label className="ec-field">
                  <span>Variant / capacity (optional)</span>
                  <input type="text" value={form.variant} placeholder="e.g. Black / 256GB" onChange={change("variant")} />
                </label>

                <label className="ec-field">
                  <span>Seller name (optional)</span>
                  <input type="text" value={form.seller} placeholder="Auto-extracted if available" onChange={change("seller")} />
                </label>

                <label className="ec-field">
                  <span>SKU / MPN (optional)</span>
                  <input type="text" value={form.sku} placeholder="Model or SKU code" onChange={change("sku")} />
                </label>

                <label className="ec-field">
                  <span>GTIN / UPC / EAN (optional)</span>
                  <input type="text" value={form.gtin} placeholder="Barcode identifier" onChange={change("gtin")} />
                </label>

                <label className="ec-field">
                  <span>Alert if price at or below</span>
                  <input type="text" value={form.priceBelow} placeholder="e.g. 249.00" onChange={change("priceBelow")} />
                </label>

                <label className="ec-field">
                  <span>Min drop % for price-drop alerts</span>
                  <input type="number" min="0.1" max="99" step="0.5" value={form.priceDropPercent} placeholder="Any drop" onChange={change("priceDropPercent")} />
                </label>
              </div>
            </details>

            {discoveryResult && (
              <div style={{ marginTop: 14, padding: 12, borderRadius: 10, border: "1px solid var(--ps-card-border)", background: "var(--ps-canvas)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>Discovered Candidate Seller Listings ({discoveryResult.candidates?.length || 0})</strong>
                  <button type="button" className="ps-btn-dark" style={{ height: 26, fontSize: 11, padding: "0 8px" }} onClick={() => setDiscoveryResult(null)}>Close</button>
                </div>
                <p style={{ margin: "0 0 8px", fontSize: 12, color: "var(--ps-text-secondary)" }}>{discoveryResult.note}</p>
                {Array.isArray(discoveryResult.candidates) && discoveryResult.candidates.length > 0 && (
                  <div style={{ display: "grid", gap: 6 }}>
                    {discoveryResult.candidates.map((cand, idx) => (
                      <div key={idx} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 10px", borderRadius: 8, border: "1px solid var(--ps-border-subtle)" }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ps-text-primary)" }}>{cand.title || cand.candidateUrl}</div>
                          <div style={{ fontSize: 11.5, color: "var(--ps-text-muted)", wordBreak: "break-all" }}>
                            {cand.seller || cand.domain} · {cand.candidateUrl}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="ps-btn-white"
                          style={{ height: 30, fontSize: 12, padding: "0 10px", flexShrink: 0 }}
                          onClick={() => {
                            setForm((prev) => ({
                              ...prev,
                              productUrl: cand.candidateUrl,
                              seller: cand.seller || prev.seller,
                              currency: cand.currency || prev.currency,
                            }));
                            setDiscoveryResult(null);
                          }}
                        >
                          Use URL
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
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
              {submitting ? "Creating..." : "Create Product Monitor"}
            </button>
          </aside>
        </form>
      </div>
    </ClientLayout>
  );
}
