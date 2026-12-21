import { useEffect, useMemo, useState } from "react";
import { Copy, Download, Maximize2, Search, X } from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import ResultVerdict from "../../components/client/results/ResultVerdict";
import KpiRow from "../../components/client/results/KpiRow";
import CheckList from "../../components/client/results/CheckList";
import EvidenceDetails from "../../components/client/results/EvidenceDetails";
import { clientBillingRows, formatBytes, formatDuration } from "../../components/client/results/helpers";
import {
  browserScreenshotPath,
  buildBrowserHealthChecks,
  buildBrowserInspectionSummary,
  buildStructuredInspectionModel,
  formatComparisonDelta,
  gradeBrowserHealth,
  prepareBrowserPageInspectResult,
} from "./browserPageInspectView.js";
import { resolveSafeHttpUrl } from "./readerHtmlParser.js";
import "./reports/BrowserInspectReport.css";

const value = (item, suffix = "") => (item == null || item === "" ? "Not measured" : `${item}${suffix}`);

export default function BrowserPageInspectResult({
  taskId,
  result,
  success,
  detail,
  task,
  billing = null,
  activeTab = "overview",
  accessibilityReport = null,
}) {
  const view = prepareBrowserPageInspectResult(result, success);
  const [contentQuery, setContentQuery] = useState("");
  const [copiedNotice, setCopiedNotice] = useState("");
  const [showAllLinks, setShowAllLinks] = useState(false);
  const [showAllBlocked, setShowAllBlocked] = useState(false);
  const [compareTaskId, setCompareTaskId] = useState("");
  const [comparisonData, setComparisonData] = useState(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);

  const screenshot = view.state === "ready" ? view.screenshot : null;
  const browser = useMemo(() => view.browser || {}, [view.browser]);
  const metrics = useMemo(() => view.metrics || {}, [view.metrics]);
  const detailError = detail?.error || browser.error;
  const peerInspections = Array.isArray(detail?.peerBrowserInspections) ? detail.peerBrowserInspections : [];

  const inspection = useMemo(() => {
    if (view.state !== "ready") return null;
    return buildStructuredInspectionModel(browser, view.text, task, detail);
  }, [view.state, view.text, browser, task, detail]);

  const execSummary = useMemo(
    () => buildBrowserInspectionSummary(view, detail, task),
    [view, detail, task]
  );

  const healthChecks = useMemo(
    () => buildBrowserHealthChecks({ browser, metrics, pageInspection: inspection }),
    [browser, metrics, inspection]
  );
  const healthGrade = useMemo(() => gradeBrowserHealth(healthChecks), [healthChecks]);

  const handleSelectCompareTask = async (nextCompareId) => {
    setCompareTaskId(nextCompareId);
    if (!nextCompareId) {
      setComparisonData(null);
      return;
    }
    setComparisonLoading(true);
    try {
      const res = await axiosInstance.get(`/tasks/${encodeURIComponent(taskId)}/browser-compare`, {
        params: { compareTaskId: nextCompareId },
      });
      setComparisonData(res.data?.comparison || null);
    } catch {
      setComparisonData(null);
    } finally {
      setComparisonLoading(false);
    }
  };

  const handleCopyText = async () => {
    const fallbackParagraphs = (inspection?.content?.paragraphs || [])
      .map((p) => (typeof p === "string" ? p : p?.text || ""))
      .join("\n\n");
    const plain = inspection?.content?.plainText || view.text || fallbackParagraphs || "";
    if (!plain || !navigator?.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(plain);
      setCopiedNotice("Copied!");
      setTimeout(() => setCopiedNotice(""), 2000);
    } catch {
      setCopiedNotice("Copy unavailable");
    }
  };

  if (view.state !== "ready") {
    return (
      <section className="rp-bpi-card" role="status" style={{ marginTop: 16 }}>
        <strong>
          {view.state === "failed" ? "Page inspection failed" : view.state === "missing" ? "No stored inspection" : "Result could not be displayed"}
        </strong>
        <p className="rp-bpi-muted" style={{ marginTop: 6 }}>{view.error}</p>
        {detailError && <p className="rp-bpi-muted" style={{ marginTop: 4 }}>{String(detailError)}</p>}
      </section>
    );
  }

  const ov = inspection?.overview || {};
  const seo = inspection?.seo || {};
  const tech = inspection?.technical || {};
  const content = inspection?.content || {};
  const structure = inspection?.structure || {};
  const allLinks = [
    ...(structure.internalLinks || []).map((l) => ({ text: l.label || l.text, href: l.url || l.href, internal: true })),
    ...(structure.externalLinks || []).map((l) => ({ text: l.label || l.text, href: l.url || l.href, internal: false })),
  ];
  const finalLinks = allLinks.length > 0
    ? allLinks
    : (structure.navLinks || []).map((l) => ({ text: l.label || l.text, href: l.url || l.href, internal: Boolean(l.internal) }));

  const q = contentQuery.trim().toLowerCase();
  const filteredParagraphs = (content.paragraphs || [])
    .map((p) => (typeof p === "string" ? { text: p } : p))
    .filter((p) => (!q || String(p.text || "").toLowerCase().includes(q)));

  const vp = browser.viewport || {};
  const redirected = Boolean(browser.finalUrl && task?.targetUrl && browser.finalUrl !== task.targetUrl);
  const regionLabel = execSummary?.exitRegion || task?.targetRegion || "Android node";
  const failedChecks = healthChecks.filter((c) => c.status === "fail" || c.status === "warn").length;
  const loadText = metrics.pageLoadTimeMs != null ? formatDuration(metrics.pageLoadTimeMs) : "Not measured";
  const verdictHeadline = `Page rendered in ${loadText} at ${vp.width || "?"}×${vp.height || "?"} from ${regionLabel}`;
  const verdictExplanation = [
    metrics.httpStatus ? `HTTP ${metrics.httpStatus}` : null,
    redirected ? "after redirect" : null,
    failedChecks > 0 ? `${failedChecks} page-health issue${failedChecks === 1 ? "" : "s"} detected.` : "All evaluated page-health checks passed.",
  ].filter(Boolean).join(" · ");

  const verdictChips = [
    execSummary?.deviceLabel || `Android WebView · ${regionLabel}`,
    redirected ? `Redirect: ${task.targetUrl} → ${browser.finalUrl}` : null,
  ].filter(Boolean);

  const kpiItems = [
    { id: "load", label: "Load time", value: metrics.pageLoadTimeMs != null ? formatDuration(metrics.pageLoadTimeMs) : null },
    { id: "ttfb", label: "TTFB", value: metrics.ttfbMs != null ? formatDuration(metrics.ttfbMs) : null },
    {
      id: "requests",
      label: "Requests",
      value: metrics.resourceCount != null ? String(metrics.resourceCount) : null,
      hint: metrics.blockedResourceCount != null ? `${metrics.blockedResourceCount} blocked` : undefined,
    },
    { id: "bytes", label: "Transferred", value: metrics.transferredBytes != null ? formatBytes(metrics.transferredBytes) : null },
  ];

  const billingRows = clientBillingRows(billing?.transactions, { clientUserId: task?.clientId?._id ?? task?.clientId });
  const headerEntries = Object.entries(tech.responseHeaders || {});

  return (
    <div className="rp-bpi-stack">
      {activeTab === "overview" && (
        <>
          <ResultVerdict
            tone={healthGrade.tone}
            headline={verdictHeadline}
            explanation={verdictExplanation}
            score={healthGrade.grade ? { value: healthGrade.grade, label: `${healthGrade.passed}/${healthGrade.evaluated} checks`, tone: healthGrade.tone } : null}
            chips={verdictChips}
          />

          <div className="rp-bpi-two">
            <section className="rp-bpi-card" aria-label="What the visitor saw">
              <h3 className="rp-bpi-card-title">What the visitor saw</h3>
              <div className="rp-bpi-shot">
                <div className="rp-bpi-shot-bar">
                  <i className="rp-bpi-shot-dot" />
                  <i className="rp-bpi-shot-dot" />
                  <i className="rp-bpi-shot-dot" />
                  <span className="rp-bpi-shot-url">{browser.finalUrl}</span>
                </div>
                <div className="rp-bpi-shot-body">
                  {screenshot ? (
                    <PrivateScreenshot key={screenshot.artifactId} taskId={taskId} screenshot={screenshot} title={browser.pageTitle} />
                  ) : (
                    <p className="rp-bpi-muted" style={{ padding: 12 }}>Screenshot was not captured for this inspection.</p>
                  )}
                </div>
              </div>
              <p className="rp-bpi-muted" style={{ marginTop: 8, fontSize: 12 }}>
                Visible viewport at capture time{screenshot ? " · SHA-256 verified" : ""}
              </p>
            </section>

            <div style={{ display: "grid", gap: 16 }}>
              <div className="rp-bpi-kpis-2x2">
                <KpiRow items={kpiItems} label="Inspection metrics" />
              </div>

              <section className="rp-bpi-card" aria-label="SEO and page health">
                <CheckList title="SEO & page health" checks={healthChecks} emptyText="No page-health checks were recorded." />
              </section>
            </div>
          </div>

          {peerInspections.length > 0 && (
            <section className="rp-bpi-card" aria-label="Compare with previous inspection">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
                <h3 className="rp-bpi-card-title" style={{ margin: 0 }}>Compared with a previous inspection</h3>
                <select
                  className="ps-select"
                  style={{ maxWidth: 340 }}
                  value={compareTaskId}
                  onChange={(e) => handleSelectCompareTask(e.target.value)}
                >
                  <option value="">Select another capture…</option>
                  {peerInspections.map((peer) => (
                    <option key={peer.taskId} value={peer.taskId}>
                      {peer.viewport ? `${peer.viewport.width}×${peer.viewport.height}` : "Viewport"} · {peer.targetRegion || "Node"} · {peer.executedAt ? new Date(peer.executedAt).toLocaleDateString() : peer.taskId.slice(-6)}
                    </option>
                  ))}
                </select>
              </div>
              {comparisonLoading && <p className="rp-bpi-muted">Comparing captures…</p>}
              {comparisonData && !comparisonLoading && (() => {
                const loadDelta = formatComparisonDelta(comparisonData.deltas?.pageLoadTimeDiffMs, { lowerIsBetter: true, unit: "ms" });
                const resDelta = formatComparisonDelta(comparisonData.deltas?.resourceCountDiff, { lowerIsBetter: true });
                return (
                  <div style={{ overflowX: "auto" }}>
                    <table className="ev-table">
                      <thead><tr><th>Metric</th><th>Baseline</th><th>Comparison</th><th>Change</th></tr></thead>
                      <tbody>
                        <tr>
                          <td>Load time delta</td>
                          <td>{comparisonData.baseline?.pageLoadTimeMs != null ? formatDuration(comparisonData.baseline.pageLoadTimeMs) : "—"}</td>
                          <td>{comparisonData.comparison?.pageLoadTimeMs != null ? formatDuration(comparisonData.comparison.pageLoadTimeMs) : "—"}</td>
                          <td className={`rp-bpi-delta-${loadDelta.tone}`}>{loadDelta.text}</td>
                        </tr>
                        <tr>
                          <td>Requests delta</td>
                          <td>{comparisonData.baseline?.resourceCount ?? "—"}</td>
                          <td>{comparisonData.comparison?.resourceCount ?? "—"}</td>
                          <td className={`rp-bpi-delta-${resDelta.tone}`}>{resDelta.text}</td>
                        </tr>
                        <tr>
                          <td>HTTP status</td>
                          <td>{comparisonData.baseline?.httpStatus ?? "—"}</td>
                          <td>{comparisonData.comparison?.httpStatus ?? "—"}</td>
                          <td className="rp-bpi-delta-neutral">{comparisonData.baseline?.httpStatus === comparisonData.comparison?.httpStatus ? "Unchanged" : "Changed"}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </section>
          )}
        </>
      )}

      {activeTab === "content" && (
        <>
          <section className="rp-bpi-card" aria-label="SEO metadata">
            <h3 className="rp-bpi-card-title">SEO &amp; metadata</h3>
            <dl className="rp-bpi-dl">
              <dt>Title</dt><dd>{seo.title || ov.pageTitle || browser.pageTitle || "Not present"}</dd>
              {inspection?.seo && (
                <>
                  <dt>Meta description</dt><dd>{seo.metaDescription || "Not present"}</dd>
                  <dt>Canonical URL</dt><dd>{seo.canonicalUrl || "Not specified"}</dd>
                  <dt>Robots</dt><dd>{seo.robotsMeta || "Default"}</dd>
                  <dt>Language</dt><dd>{seo.language || "Not declared"}</dd>
                  <dt>Headings (H1 / H2 / H3)</dt><dd>{seo.h1Count ?? 0} / {seo.h2Count ?? 0} / {seo.h3Count ?? 0}</dd>
                </>
              )}
            </dl>
            {!inspection?.seo && <p className="rp-bpi-muted" style={{ marginTop: 10 }}>Other search information was not recorded on this run.</p>}
          </section>

          <section className="rp-bpi-card" aria-label="Extracted content">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
              <h3 className="rp-bpi-card-title" style={{ margin: 0 }}>Extracted text ({filteredParagraphs.length})</h3>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <label className="ps-bpi-search" style={{ margin: 0 }}>
                  <Search size={13} />
                  <input type="search" placeholder="Filter text…" value={contentQuery} onChange={(e) => setContentQuery(e.target.value)} />
                </label>
                <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={handleCopyText}>
                  <Copy size={13} /> {copiedNotice || "Copy"}
                </button>
              </div>
            </div>
            {filteredParagraphs.length > 0 ? (
              <div style={{ display: "grid", gap: 10, fontSize: 14, lineHeight: 1.6 }}>
                {filteredParagraphs.slice(0, 60).map((p, i) => <p key={i} style={{ margin: 0 }}>{p.text}</p>)}
              </div>
            ) : (
              <p className="rp-bpi-muted">No matching text passages extracted.</p>
            )}
          </section>

          {finalLinks.length > 0 && (
            <section className="rp-bpi-card" aria-label="Links">
              <h3 className="rp-bpi-card-title">Links ({finalLinks.length})</h3>
              <div style={{ overflowX: "auto" }}>
                <table className="ev-table">
                  <thead><tr><th>Text</th><th>URL</th><th>Scope</th></tr></thead>
                  <tbody>
                    {(showAllLinks ? finalLinks : finalLinks.slice(0, 30)).map((lnk, i) => {
                      const safe = resolveSafeHttpUrl(lnk.href, "");
                      return (
                        <tr key={i}>
                          <td>{lnk.text || "(no label)"}</td>
                          <td style={{ wordBreak: "break-all" }}>{safe ? <a href={safe} target="_blank" rel="noreferrer">{safe}</a> : lnk.href}</td>
                          <td>{lnk.internal ? "Internal" : "External"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {finalLinks.length > 30 && (
                <button type="button" className="ps-btn-dark" style={{ marginTop: 10 }} onClick={() => setShowAllLinks((v) => !v)}>
                  {showAllLinks ? "Show first 30" : `Show all ${finalLinks.length}`}
                </button>
              )}
            </section>
          )}
        </>
      )}

      {activeTab === "network" && (
        <>
          <section className="rp-bpi-card" aria-label="Network summary">
            <h3 className="rp-bpi-card-title">Resources &amp; timings</h3>
            <dl className="rp-bpi-dl">
              <dt>HTTP status</dt><dd>{metrics.httpStatus ?? "Not measured"}</dd>
              <dt>TTFB</dt><dd>{value(metrics.ttfbMs, " ms")}</dd>
              <dt>Page load</dt><dd>{value(metrics.pageLoadTimeMs, " ms")}</dd>
              <dt>Total time</dt><dd>{value(metrics.totalTimeMs, " ms")}</dd>
              <dt>Resources loaded</dt><dd>{value(metrics.resourceCount)}</dd>
              <dt>Resources blocked</dt><dd>{value(metrics.blockedResourceCount)}</dd>
              <dt>Transferred</dt><dd>{metrics.transferredBytes != null ? formatBytes(metrics.transferredBytes) : "Not measured"}</dd>
            </dl>
          </section>

          {(tech.blockedResources || []).length > 0 && (
            <section className="rp-bpi-card" aria-label="Blocked subresources">
              <h3 className="rp-bpi-card-title">Blocked subresources ({tech.blockedResources.length})</h3>
              <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4, fontSize: 12.5 }}>
                {(showAllBlocked ? tech.blockedResources : tech.blockedResources.slice(0, 20)).map((item, i) => (
                  <li key={i} style={{ wordBreak: "break-all" }}><code>{item}</code></li>
                ))}
              </ul>
              {tech.blockedResources.length > 20 && (
                <button type="button" className="ps-btn-dark" style={{ marginTop: 10 }} onClick={() => setShowAllBlocked((v) => !v)}>
                  {showAllBlocked ? "Show first 20" : `Show all ${tech.blockedResources.length}`}
                </button>
              )}
            </section>
          )}

          {headerEntries.length > 0 && (
            <section className="rp-bpi-card" aria-label="Response headers">
              <h3 className="rp-bpi-card-title">Allowlisted response headers</h3>
              <div style={{ overflowX: "auto" }}>
                <table className="ev-table">
                  <thead><tr><th>Header</th><th>Value</th></tr></thead>
                  <tbody>
                    {headerEntries.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td style={{ wordBreak: "break-all" }}>{v}</td></tr>)}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {activeTab === "evidence" && (
        <>
          <div className="rp-bpi-two">
            <section className="rp-bpi-card" aria-label="Provenance and hashes">
              <h3 className="rp-bpi-card-title">Provenance &amp; integrity</h3>
              <dl className="rp-bpi-dl">
                <dt>Task ID</dt><dd><code>{taskId}</code></dd>
                <dt>Requested region</dt><dd>{task?.targetRegion || "Not specified"}</dd>
                <dt>Observed exit</dt><dd>{detail?.nodeRegion || task?.assignedNodeId?.region || "Not recorded"}</dd>
                <dt>Executed</dt><dd>{browser.executedAt ? new Date(browser.executedAt).toLocaleString() : "Not recorded"}</dd>
                <dt>Screenshot SHA-256</dt>
                <dd style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}>
                  {screenshot?.sha256 || "Not captured"}
                </dd>
              </dl>
            </section>

            <section className="rp-bpi-card" aria-label="Cost">
              <h3 className="rp-bpi-card-title">Cost</h3>
              <dl className="rp-bpi-dl">
                <dt>Task cost</dt><dd>{billing?.estimatedCost ?? task?.estimatedCost ?? 0} credits</dd>
                {billingRows.map((tx, idx) => (
                  <div key={tx._id ?? idx} style={{ display: "contents" }}>
                    <dt>{tx.description}</dt>
                    <dd style={{ color: tx.type === "credit" ? "var(--ps-emerald)" : "var(--ps-accent-rose)" }}>
                      {tx.type === "credit" ? "+" : "-"}{tx.amount} credits
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>

          <EvidenceDetails
            title="Raw browser inspection payload (JSON)"
            dataTitle="Browser inspection record"
            data={{ browser, metrics, accessibilityReport, extractedText: view.text || null }}
            methodNotes={execSummary?.limitations || []}
          />
        </>
      )}
    </div>
  );
}

function PrivateScreenshot({ taskId, screenshot, title }) {
  const [state, setState] = useState({ loading: true, url: "", error: "" });
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    axiosInstance.get(browserScreenshotPath(taskId, screenshot.artifactId), { responseType: "blob" })
      .then(async ({ data }) => {
        if (!(data instanceof Blob) || data.type !== "image/png" || data.size !== screenshot.sizeBytes) {
          throw new Error("Screenshot response did not match its registered PNG metadata.");
        }
        const bytes = new Uint8Array(await data.arrayBuffer());
        if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47 ||
            bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a) {
          throw new Error("Screenshot file is not a valid PNG.");
        }
        if (globalThis.crypto?.subtle) {
          const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
          const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
          if (hex !== screenshot.sha256) throw new Error("Screenshot integrity check failed.");
        }
        objectUrl = URL.createObjectURL(data);
        if (active) setState({ loading: false, url: objectUrl, error: "" });
        else URL.revokeObjectURL(objectUrl);
      })
      .catch((failure) => {
        const status = failure.response?.status;
        if (active) setState({ loading: false, url: "", error: status === 403
          ? "This screenshot is not available to this account."
          : (status === 404 || status === 410)
            ? "Screenshot artifact expired past its retention window or is no longer stored."
            : "Screenshot preview is unavailable. Refresh the task and try again." });
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [taskId, screenshot.artifactId, screenshot.sha256, screenshot.sizeBytes]);

  const download = () => {
    if (!state.url) return;
    const link = document.createElement("a");
    link.href = state.url;
    link.download = `netshare-page-${taskId}.png`;
    link.click();
  };

  if (state.loading) return <div className="ps-public-fetch-state" role="status">Loading private screenshot…</div>;
  if (state.error) return <div className="ps-public-fetch-state is-invalid" role="status">{state.error}</div>;
  return <>
    <div className="ps-no-print" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
      <button type="button" className="ps-btn-dark" onClick={download}><Download size={14} /> Download PNG</button>
      <button type="button" className="ps-btn-dark" onClick={() => setFullscreenOpen(true)}><Maximize2 size={14} /> Fullscreen Inspect</button>
    </div>
    <img
      className="ps-browser-screenshot-image"
      style={{ cursor: "zoom-in", maxHeight: 540, objectFit: "contain", width: "100%" }}
      onClick={() => setFullscreenOpen(true)}
      src={state.url}
      alt={`Screenshot of ${title || "inspected page"}`}
    />
    {fullscreenOpen && (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Fullscreen browser screenshot inspection"
        onClick={() => setFullscreenOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 1000,
          background: "rgba(0, 0, 0, 0.88)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: 20,
        }}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: "95vw", maxHeight: "90vh", display: "flex", flexDirection: "column", gap: 10 }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span style={{ color: "var(--ps-text-primary)", fontSize: 13 }}>{title || "Rendered Screenshot"}</span>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="ps-btn-dark" onClick={download}><Download size={14} /> Download PNG</button>
              <button type="button" className="ps-btn-white" onClick={() => setFullscreenOpen(false)}><X size={14} /> Close</button>
            </div>
          </div>
          <img
            src={state.url}
            alt={`Fullscreen screenshot of ${title || "inspected page"}`}
            style={{ maxWidth: "95vw", maxHeight: "82vh", objectFit: "contain", borderRadius: 8, border: "1px solid var(--ps-border-subtle)" }}
          />
        </div>
      </div>
    )}
  </>;
}
