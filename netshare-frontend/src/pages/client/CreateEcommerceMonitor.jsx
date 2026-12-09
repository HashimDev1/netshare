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
  pickLiveTargetRegion,
} from "../../utils/regionOptions";
import {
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
  productName: "",
  productUrl: "",
  targetRegion: "",
  priceFieldPath: "auto",
  currency: "PKR",
  stockFieldPath: "",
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
    productUrl: searchParams.get("targetUrl") || searchParams.get("productUrl") || "",
    targetRegion: searchParams.get("targetRegion") || "",
    intervalMinutes: Number(searchParams.get("intervalMinutes")) || initialForm.intervalMinutes,
    maxRuns: Number(searchParams.get("maxRuns")) || initialForm.maxRuns,
    creditBudget: Number(searchParams.get("creditBudget")) || initialForm.creditBudget,
  }));
  const [enabled, setEnabled] = useState(false);
  const [capabilityLoading, setCapabilityLoading] = useState(true);
  const [capabilityError, setCapabilityError] = useState("");
  const [perRun, setPerRun] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const availableCountries = getAvailableCountries(availability.regions);
  const hasAvailableCountry = availableCountries.length > 0;
  const activeRegion = pickLiveTargetRegion(availability.regions, form.targetRegion);
  const effectivePerRun = activeRegion ? perRun : null;
  const fieldErrors = useMemo(
    () => validateEcommerceInput({ ...form, targetRegion: activeRegion }),
    [form, activeRegion]
  );

  useEffect(() => {
    let active = true;
    Promise.all([axiosInstance.get("/tasks/capabilities"), axiosInstance.get("/wallet")])
      .then(([cap, walletResponse]) => {
        if (!active) return;
        setEnabled(isEcommerceCreationEnabled(cap.data));
        const balance = walletResponse.data?.wallet?.balance;
        setWallet(Number.isFinite(balance) ? balance : null);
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
      const idempotencyKey =
        globalThis.crypto?.randomUUID?.() ||
        `ecom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const response = await axiosInstance.post(
        "/ecommerce-monitors",
        {
          ...form,
          targetRegion: activeRegion,
          currency: form.currency.trim().toUpperCase(),
          intervalMinutes: Number(form.intervalMinutes),
          maxRuns: Number(form.maxRuns),
          creditBudget: Number(form.creditBudget),
          stockFieldPath: form.stockFieldPath.trim() || null,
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

  const change = (key) => (event) => update(key, event.target.value);
  const insufficientBalance = wallet != null && Number(form.creditBudget) > wallet;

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
                <span>Product name</span>
                <input
                  type="text"
                  value={form.productName}
                  placeholder="Wireless mechanical keyboard"
                  onChange={change("productName")}
                  aria-invalid={Boolean(fieldErrors.productName)}
                />
                {fieldErrors.productName && <small className="ec-field-error">{fieldErrors.productName}</small>}
              </label>

              <label className="ec-field">
                <span>Product HTTPS URL</span>
                <input
                  type="url"
                  value={form.productUrl}
                  placeholder="https://shop.example/product/42"
                  onChange={change("productUrl")}
                  aria-invalid={Boolean(fieldErrors.productUrl)}
                />
                {fieldErrors.productUrl && <small className="ec-field-error">{fieldErrors.productUrl}</small>}
              </label>

              <label className="ec-field">
                <span>Execution region</span>
                <select value={activeRegion} onChange={change("targetRegion")} disabled={!hasAvailableCountry} aria-invalid={Boolean(fieldErrors.targetRegion)}>
                  {availability.regions?.length ? (
                    availability.regions.map((country) => {
                      const value = country.countryName || country.region;
                      return (
                        <option key={country.countryCode || value} value={value} disabled={!country.available}>
                          {formatRegionOptionLabel(country)}
                        </option>
                      );
                    })
                  ) : (
                    <option value="">
                      {availability.loading ? "Checking live regions..." : "No active regions available"}
                    </option>
                  )}
                </select>
                {fieldErrors.targetRegion && <small className="ec-field-error">{fieldErrors.targetRegion}</small>}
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
                <span>ISO currency code</span>
                <input
                  type="text"
                  value={form.currency}
                  placeholder="PKR"
                  onChange={change("currency")}
                  aria-invalid={Boolean(fieldErrors.currency)}
                />
                {fieldErrors.currency && <small className="ec-field-error">{fieldErrors.currency}</small>}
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
                  <span>Price extractor / path</span>
                  <input
                    type="text"
                    value={form.priceFieldPath}
                    placeholder="auto"
                    onChange={change("priceFieldPath")}
                    aria-invalid={Boolean(fieldErrors.priceFieldPath)}
                  />
                  {fieldErrors.priceFieldPath && <small className="ec-field-error">{fieldErrors.priceFieldPath}</small>}
                  <small>Use auto, product.price, meta:og:price:amount, or css:.price</small>
                </label>

                <label className="ec-field">
                  <span>Stock selector / path (optional)</span>
                  <input
                    type="text"
                    value={form.stockFieldPath}
                    placeholder="auto"
                    onChange={change("stockFieldPath")}
                    aria-invalid={Boolean(fieldErrors.stockFieldPath)}
                  />
                  {fieldErrors.stockFieldPath && <small className="ec-field-error">{fieldErrors.stockFieldPath}</small>}
                </label>

                <label className="ec-field">
                  <span>Maximum scheduled checks</span>
                  <input
                    type="number"
                    value={form.maxRuns}
                    min={1}
                    max={500}
                    onChange={change("maxRuns")}
                    aria-invalid={Boolean(fieldErrors.maxRuns)}
                  />
                  {fieldErrors.maxRuns && <small className="ec-field-error">{fieldErrors.maxRuns}</small>}
                </label>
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
                <dd>{wallet == null ? "—" : `${wallet} credits`}</dd>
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
                !hasAvailableCountry ||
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
