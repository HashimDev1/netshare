import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Printer,
  Search,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import axiosInstance from "../../api/axiosInstance";
import {
  browserScreenshotPath,
  buildBrowserInspectionSummary,
  buildStructuredInspectionModel,
  prepareBrowserPageInspectResult,
} from "./browserPageInspectView.js";
import { downloadCsv, downloadJson, triggerBlobDownload } from "./monitorExport.js";
import { resolveSafeHttpUrl } from "./readerHtmlParser.js";
import ServiceAiInsightCard from "../../components/client/ServiceAiInsightCard";

const value = (item, suffix = "") => (item == null || item === "" ? "Not measured" : `${item}${suffix}`);

const SECTIONS = [
  { id: "all", label: "All Sections" },
  { id: "overview", label: "Overview" },
  { id: "preview", label: "Page Preview" },
  { id: "content", label: "Content" },
  { id: "structure", label: "Page Structure" },
  { id: "seo", label: "SEO & Metadata" },
  { id: "technical", label: "Technical Info" },
  { id: "evidence", label: "Evidence & Export" },
];

export default function BrowserPageInspectResult({ taskId, result, success, detail, task, accessibilityReport = null }) {
  const view = prepareBrowserPageInspectResult(result, success);
  const [activeTab, setActiveTab] = useState("all");
  const [contentQuery, setContentQuery] = useState("");
  const [copiedNotice, setCopiedNotice] = useState("");
  const [showAllHeadings, setShowAllHeadings] = useState(false);
  const [showAllLinks, setShowAllLinks] = useState(false);
  const [showAllImages, setShowAllImages] = useState(false);
  const [showAllBlocked, setShowAllBlocked] = useState(false);
  const [compareTaskId, setCompareTaskId] = useState("");
  const [comparisonData, setComparisonData] = useState(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);

  const screenshot = view.state === "ready" ? view.screenshot : null;
  const browser = useMemo(() => view.browser || {}, [view.browser]);
  const metrics = view.metrics || {};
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

  const show = (sectionId) => activeTab === "all" || activeTab === sectionId;

  const handleCopyText = async () => {
    const fallbackParagraphs = (inspection?.content?.paragraphs || []).map((p) => (typeof p === "string" ? p : p?.text || "")).join("\n\n");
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

  const handleExportJson = () => {
    downloadJson(`page-inspection-${taskId}.json`, {
      taskId,
      targetUrl: task?.targetUrl || browser.finalUrl,
      targetRegion: task?.targetRegion || "",
      executedAt: browser.executedAt || null,
      metrics,
      inspection,
    });
  };

  const handleExportCsv = () => {
    const ov = inspection?.overview || {};
    const seo = inspection?.seo || {};
    const tech = inspection?.technical || {};
    const st = inspection?.structure || {};
    const ct = inspection?.content || {};
    const headingsCount = ct.headings?.length || 0;
    const paragraphsCount = ct.paragraphs?.length || 0;
    const linksCount = st.totalLinks ?? ((st.internalLinks?.length || 0) + (st.externalLinks?.length || 0) || st.navLinks?.length || 0);
    const imagesCount = ct.images?.length || st.images?.length || 0;
    const tablesCount = ct.tables?.length || st.tables?.length || 0;
    downloadCsv(
      `page-inspection-${taskId}.csv`,
      ["Metric", "Value"],
      [
        ["Task ID", taskId],
        ["Title", ov.pageTitle || ov.title || browser.pageTitle || ""],
        ["Final URL", ov.finalUrl || browser.finalUrl || ""],
        ["HTTP Status", metrics.httpStatus ?? ""],
        ["Content-Type", tech.contentType || ov.contentType || ""],
        ["Word Count", ov.wordCount ?? ""],
        ["Headings", headingsCount],
        ["Paragraphs", paragraphsCount],
        ["Links", linksCount],
        ["Images", imagesCount],
        ["Tables", tablesCount],
        ["TTFB (ms)", metrics.ttfbMs ?? ""],
        ["Page Load (ms)", metrics.pageLoadTimeMs ?? ""],
        ["Total Time (ms)", metrics.totalTimeMs ?? ""],
        ["Transferred Bytes", metrics.transferredBytes ?? ""],
        ["Resources Loaded", metrics.resourceCount ?? ""],
        ["Resources Blocked", metrics.blockedResourceCount ?? ""],
        ["Canonical URL", seo.canonicalUrl || ""],
        ["Meta Description", seo.metaDescription || ""],
        ["Robots Meta", seo.robotsMeta || ""],
        ["Language", seo.language || ""],
      ]
    );
  };

  const handleExportMarkdown = () => {
    const ov = inspection?.overview || {};
    const seo = inspection?.seo || {};
    const st = inspection?.structure || {};
    const ct = inspection?.content || {};
    const linksCount = st.totalLinks ?? ((st.internalLinks?.length || 0) + (st.externalLinks?.length || 0) || st.navLinks?.length || 0);
    const lines = [
      `# Page Inspection Report — ${ov.pageTitle || ov.title || browser.pageTitle || "Untitled Page"}`,
      "",
      `- **Final URL:** ${ov.finalUrl || browser.finalUrl}`,
      `- **HTTP Status:** ${metrics.httpStatus ?? "Not measured"}`,
      `- **Target Region:** ${task?.targetRegion || ov.targetRegion || "Unspecified"}`,
      `- **Node Region:** ${detail?.nodeRegion || ov.nodeRegion || task?.assignedNodeId?.region || "Unspecified"}`,
      `- **TTFB / Load / Total:** ${metrics.ttfbMs ?? "n/a"}ms / ${metrics.pageLoadTimeMs ?? "n/a"}ms / ${metrics.totalTimeMs ?? "n/a"}ms`,
      `- **Word Count:** ${ov.wordCount ?? 0} | **Headings:** ${ct.headings?.length ?? 0} | **Links:** ${linksCount}`,
      "",
      "## SEO & Metadata",
      `- **Meta Description:** ${seo.metaDescription || "None"}`,
      `- **Canonical URL:** ${seo.canonicalUrl || "None"}`,
      `- **Robots:** ${seo.robotsMeta || "Unspecified"} | **Language:** ${seo.language || "Unspecified"}`,
      "",
      "## Headings",
      ...(ct.headings || []).map((h) => `- **${String(h.level || h.tag || "H").toUpperCase()}:** ${h.text}`),
      "",
      "## Extracted Content",
      ...(ct.paragraphs || []).map((p) => (typeof p === "string" ? p : p?.text || "")),
    ];
    triggerBlobDownload(`page-inspection-${taskId}.md`, lines.join("\n"), "text/markdown;charset=utf-8");
  };

  const filteredHeadings = useMemo(() => {
    const list = inspection?.content?.headings || [];
    const q = contentQuery.trim().toLowerCase();
    return q ? list.filter((h) => String(h.text || "").toLowerCase().includes(q)) : list;
  }, [inspection, contentQuery]);

  const filteredParagraphs = useMemo(() => {
    const list = (inspection?.content?.paragraphs || []).map((p) => (typeof p === "string" ? { headingRef: "", text: p } : p));
    const q = contentQuery.trim().toLowerCase();
    return q ? list.filter((p) => String(p.text || "").toLowerCase().includes(q)) : list;
  }, [inspection, contentQuery]);

  const ov = inspection?.overview || {};
  const seo = inspection?.seo || {};
  const tech = inspection?.technical || {};
  const content = inspection?.content || {};
  const structure = useMemo(() => inspection?.structure || {}, [inspection?.structure]);
  const allLinks = useMemo(() => {
    const internal = (structure.internalLinks || []).map((l) => ({ text: l.label || l.text, href: l.url || l.href, internal: true }));
    const external = (structure.externalLinks || []).map((l) => ({ text: l.label || l.text, href: l.url || l.href, internal: false }));
    if (internal.length + external.length > 0) return [...internal, ...external];
    return (structure.navLinks || []).map((l) => ({ text: l.label || l.text, href: l.url || l.href, internal: l.internal ?? false }));
  }, [structure]);
  const allImages = content.images || structure.images || [];
  const allTables = content.tables || structure.tables || [];
  const ogEntries = Object.entries(seo.openGraph || {});
  const twEntries = Object.entries(seo.twitterCard || seo.twitter || {});
  const headerEntries = Object.entries(tech.responseHeaders || {});

  return (
    <section className="ps-card ps-browser-result-card" aria-labelledby="browser-result-title">
      <div className="ps-card-header-clean">
        <div>
          <h2 className="ps-card-title" id="browser-result-title">Page Inspection Report</h2>
          <span style={{ fontSize: 12.5, color: "var(--ps-text-secondary)" }}>Captured page structure, metadata, and extracted content.</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {view.state === "ready" && (
            <div className="ps-no-print" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button type="button" className="ps-btn-dark" onClick={handleExportJson}><Download size={13} /> JSON</button>
              <button type="button" className="ps-btn-dark" onClick={handleExportCsv}><Download size={13} /> CSV</button>
              <button type="button" className="ps-btn-dark" onClick={handleExportMarkdown}><FileText size={13} /> MD</button>
              <button type="button" className="ps-btn-dark" onClick={() => window.print()}><Printer size={13} /> Print</button>
            </div>
          )}
          <span className={`ps-badge ${view.state === "ready" ? "completed" : "failed"}`}>
            {view.state === "ready" ? "Inspection Verified" : view.state === "failed" ? "Execution failed" : "Result unavailable"}
          </span>
        </div>
      </div>

      {view.state !== "ready" ? (
        <div className={`ps-public-fetch-state is-${view.state}`} role="status">
          <strong>{view.state === "failed" ? "Page inspection failed" : view.state === "missing" ? "No stored inspection" : "Result could not be displayed"}</strong>
          <span>{view.error}</span>
          {detailError && <span>{String(detailError)}</span>}
        </div>
      ) : (
        <>
          <div className="ps-bpi-hero">
            <div>
              <h3 className="ps-browser-page-title" style={{ marginBottom: 4 }}>{ov.pageTitle || ov.title || browser.pageTitle || "Untitled page"}</h3>
              <a href={browser.finalUrl} target="_blank" rel="noreferrer" className="ps-bpi-final-url">
                <Globe size={13} /> {browser.finalUrl} <ExternalLink size={12} />
              </a>
              {execSummary && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, fontSize: 12, color: "var(--ps-text-secondary)" }}>
                  <span><strong>Environment:</strong> {execSummary.deviceLabel}</span>
                  <span>·</span>
                  <span><strong>Region:</strong> {execSummary.exitRegion}</span>
                </div>
              )}
            </div>
            <div className="ps-bpi-kpis">
              <div className="ps-bpi-kpi"><span>HTTP</span><strong style={{ color: metrics.httpStatus < 400 ? "var(--ps-emerald)" : "var(--ps-accent-rose)" }}>{value(metrics.httpStatus)}</strong></div>
              <div className="ps-bpi-kpi"><span>Load Time</span><strong>{value(metrics.pageLoadTimeMs, " ms")}</strong></div>
              <div className="ps-bpi-kpi"><span>Overflow</span><strong style={{ color: execSummary?.overflowDetected ? "var(--ps-amber)" : "var(--ps-emerald)" }}>{execSummary?.overflowDetected ? `${execSummary.overflowPx}px` : "None"}</strong></div>
              <div className="ps-bpi-kpi"><span>Resources</span><strong>{value(metrics.resourceCount)} ({metrics.blockedResourceCount ?? 0} blocked)</strong></div>
            </div>
          </div>

          {execSummary && (
            <div style={{ border: "1px solid var(--ps-border-subtle)", background: "var(--ps-card-bg-elevated)", borderRadius: 10, padding: "12px 14px", marginBottom: 14 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ps-text-primary)", marginBottom: execSummary.findings.length ? 8 : 4 }}>
                {execSummary.conclusion}
              </div>
              {execSummary.findings.length > 0 && (
                <ul className="ps-bpi-ul" style={{ margin: "6px 0", fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                  {execSummary.findings.map((f, idx) => (
                    <li key={idx}>
                      <AlertTriangle size={12} style={{ marginRight: 5, verticalAlign: "middle", color: f.severity === "error" ? "var(--ps-accent-rose)" : "var(--ps-amber)" }} />
                      {f.message || String(f)}
                    </li>
                  ))}
                </ul>
              )}
              {execSummary.recommendations.length > 0 && (
                <div style={{ fontSize: 12.5, color: "var(--ps-text-secondary)", marginTop: 6 }}>
                  <strong style={{ color: "var(--ps-text-primary)" }}>Recommended Actions:</strong> {execSummary.recommendations.slice(0, 3).join(" · ")}
                </div>
              )}
              <div style={{ fontSize: 11.5, color: "var(--ps-text-muted)", marginTop: 6 }}>
                Limitations: {execSummary.limitations.join(" ")}
              </div>
            </div>
          )}

          {peerInspections.length > 0 && (
            <div className="ps-no-print" style={{ border: "1px solid var(--ps-border-subtle)", borderRadius: 10, padding: "10px 14px", marginBottom: 14 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ps-text-primary)" }}>Compare against another capture</span>
                <select
                  className="ps-select"
                  style={{ maxWidth: 360 }}
                  value={compareTaskId}
                  onChange={(e) => handleSelectCompareTask(e.target.value)}
                >
                  <option value="">Select another capture for {browser.finalUrl || "this site"}…</option>
                  {peerInspections.map((peer) => (
                    <option key={peer.taskId} value={peer.taskId}>
                      {peer.viewport ? `${peer.viewport.width}×${peer.viewport.height}` : "Viewport"} · {peer.targetRegion || "Node"} · {peer.executedAt ? new Date(peer.executedAt).toLocaleDateString() : peer.taskId.slice(-6)}
                    </option>
                  ))}
                </select>
              </div>
              {comparisonLoading && <div style={{ fontSize: 12, color: "var(--ps-text-muted)", marginTop: 8 }}>Comparing captures…</div>}
              {comparisonData && !comparisonLoading && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8, marginTop: 10, fontSize: 12.5 }}>
                  <div><span style={{ color: "var(--ps-text-muted)" }}>HTTP Status:</span> <strong>{comparisonData.baseline?.httpStatus ?? "—"}</strong> → <strong>{comparisonData.comparison?.httpStatus ?? "—"}</strong></div>
                  <div><span style={{ color: "var(--ps-text-muted)" }}>Load delta:</span> <strong>{comparisonData.deltas?.pageLoadTimeDiffMs != null ? `${comparisonData.deltas.pageLoadTimeDiffMs > 0 ? "+" : ""}${comparisonData.deltas.pageLoadTimeDiffMs} ms` : "—"}</strong></div>
                  <div><span style={{ color: "var(--ps-text-muted)" }}>Viewport changed:</span> <strong>{comparisonData.deltas?.viewportChanged ? "Yes" : "No"}</strong></div>
                  <div><span style={{ color: "var(--ps-text-muted)" }}>Resource delta:</span> <strong>{comparisonData.deltas?.resourceCountDiff != null ? `${comparisonData.deltas.resourceCountDiff > 0 ? "+" : ""}${comparisonData.deltas.resourceCountDiff}` : "—"}</strong></div>
                </div>
              )}
            </div>
          )}

          {/* 7-Section Pill Navigation */}
          <div className="ps-bpi-tabs ps-no-print" role="tablist" aria-label="Inspection sections">
            {SECTIONS.map((sec) => (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={activeTab === sec.id}
                className={`ps-bpi-tab ${activeTab === sec.id ? "active" : ""}`}
                onClick={() => setActiveTab(sec.id)}
              >
                {sec.label}
              </button>
            ))}
          </div>

          {detailError && (
            <div className="ps-browser-error" role="status">
              <strong>Execution note</strong>
              <span>{String(detailError)}</span>
            </div>
          )}

          <ServiceAiInsightCard
            serviceType="BROWSER_PAGE_INSPECT"
            targetId={taskId}
            title="AI Page Inspection Summary"
            placeholder="Ask about this page's headings, SEO health, links, warnings, or unextracted elements..."
          />

          {/* SIDE-BY-SIDE: Visual Viewport Screenshot + Structured Overview & Content */}
          {(activeTab === "all" || activeTab === "overview" || activeTab === "preview") && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: 18, alignItems: "start" }}>
              {show("preview") && (
                <div className="ps-bpi-section">
                  <div className="ps-bpi-sec-head">
                    <h4><ImageIcon size={15} /> Visual Viewport Preview</h4>
                    <span>{browser.viewport?.width || 1280} × {browser.viewport?.height || 720} px</span>
                  </div>
                  <div className="ps-browser-screenshot">
                    {screenshot ? (
                      <PrivateScreenshot key={screenshot.artifactId} taskId={taskId} screenshot={screenshot} title={browser.pageTitle} />
                    ) : (
                      <div className="ps-public-fetch-state">
                        <strong>Screenshot was not captured for this inspection</strong>
                        <span>Only structured DOM/HTML text and metadata were stored for this task.</span>
                      </div>
                    )}
                  </div>
                  <p style={{ margin: "10px 0 0", fontSize: 12, color: "#94a3b8", lineHeight: 1.5 }}>
                    Note: The screenshot shows only the visible viewport captured at inspection time and is not a complete representation of off-screen or interactive webpage states.
                  </p>
                </div>
              )}

              {show("overview") && (
                <div className="ps-bpi-section">
                  <div className="ps-bpi-sec-head">
                    <h4><Layers size={15} /> Page Overview &amp; Structure Summary</h4>
                    <span>{ov.domain || "Public host"} · {tech.contentType || ov.contentType || "text/html"}</span>
                  </div>
                  <div className="ps-public-fetch-metadata">
                    <div><span>Page URL</span><strong style={{ wordBreak: "break-all" }}>{browser.finalUrl}</strong></div>
                    <div><span>Meta description</span><strong>{seo.metaDescription || "Not extracted / absent"}</strong></div>
                    <div><span>HTTP response</span><strong>{value(metrics.httpStatus)}</strong></div>
                    <div><span>Content type</span><strong>{tech.contentType || ov.contentType || "text/html"}</strong></div>
                    <div><span>Words / Reading time</span><strong>{ov.wordCount ?? 0} words{ov.readingMinutes ? ` (~${ov.readingMinutes} min)` : ""}</strong></div>
                    <div><span>Headings / Paragraphs</span><strong>{content.headings?.length || 0} / {content.paragraphs?.length || 0}</strong></div>
                    <div><span>Links (Internal / External)</span><strong>{(structure.internalLinks?.length || 0)} / {(structure.externalLinks?.length || 0)} (Total {allLinks.length})</strong></div>
                    <div><span>Images / Tables</span><strong>{allImages.length} images / {allTables.length} tables</strong></div>
                    <div><span>Collection Region</span><strong>{value(task?.targetRegion)} (exit: {value(detail?.nodeRegion || task?.assignedNodeId?.region)})</strong></div>
                    <div><span>Collected timestamp</span><strong>{value(browser.executedAt ? new Date(browser.executedAt).toLocaleString() : null)}</strong></div>
                  </div>
                  {(content.headings?.length || 0) > 0 && (
                    <div className="ps-bpi-headings-box" style={{ marginTop: 12 }}>
                      <span className="ps-meta-label">Top Heading Hierarchy ({content.headings.length})</span>
                      <div className="ps-bpi-headings-list" style={{ marginTop: 6 }}>
                        {content.headings.slice(0, 8).map((h, i) => {
                          const tag = String(h.level || h.tag || "h2").toLowerCase();
                          return (
                            <div key={i} className={`ps-bpi-h-item tag-${tag}`}>
                              <span className="ps-bpi-htag">{tag.toUpperCase()}</span>
                              <span>{h.text}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SECTION 3: Content */}
          {show("content") && (
            <div className="ps-bpi-section">
              <div className="ps-bpi-sec-head">
                <h4><FileText size={15} /> 3. Extracted Readable Content</h4>
                <div className="ps-no-print" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <div className="ps-bpi-search">
                    <Search size={13} />
                    <input
                      type="search"
                      placeholder="Filter headings or text..."
                      value={contentQuery}
                      onChange={(e) => setContentQuery(e.target.value)}
                    />
                  </div>
                  <button type="button" className="ps-btn-dark" onClick={handleCopyText}>
                    <Copy size={13} /> {copiedNotice || "Copy clean text"}
                  </button>
                </div>
              </div>

              {filteredHeadings.length > 0 && (
                <div className="ps-bpi-headings-box">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span className="ps-meta-label">Document Outline ({filteredHeadings.length})</span>
                    {filteredHeadings.length > 30 && (
                      <button type="button" className="ps-btn-dark" style={{ padding: "2px 8px", fontSize: 11.5 }} onClick={() => setShowAllHeadings(v => !v)}>
                        {showAllHeadings ? "Show 30" : `Show all ${filteredHeadings.length}`}
                      </button>
                    )}
                  </div>
                  <div className="ps-bpi-headings-list">
                    {(showAllHeadings ? filteredHeadings : filteredHeadings.slice(0, 30)).map((h, i) => {
                      const tag = String(h.level || h.tag || "h2").toLowerCase();
                      return (
                        <div key={i} className={`ps-bpi-h-item tag-${tag}`}>
                          <span className="ps-bpi-htag">{tag.toUpperCase()}</span>
                          <span>{h.text}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {filteredParagraphs.length > 0 ? (
                <div className="ps-bpi-article">
                  {filteredParagraphs.map((para, i) => (
                    <p key={i}>
                      {para.headingRef && filteredParagraphs.length > 3 && <small style={{ display: "block", color: "#64748b", fontSize: 11 }}>{para.headingRef}</small>}
                      {para.text}
                    </p>
                  ))}
                </div>
              ) : (
                <div className="ps-public-fetch-state" role="status">
                  <strong>{contentQuery ? "No matching text passages found" : "No visible DOM text extracted"}</strong>
                  <span>
                    {metrics.blockedResourceCount > 0
                      ? `Initial DOM had ${metrics.blockedResourceCount} blocked subresource(s) under read-only sandbox rules.`
                      : "The inspected page produced no extracted visible paragraphs matching the filter."}
                  </span>
                </div>
              )}

              {(inspection?.content?.lists || []).length > 0 && (
                <div className="ps-bpi-lists">
                  <span className="ps-meta-label">Extracted Lists ({inspection.content.lists.length})</span>
                  <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                    {inspection.content.lists.slice(0, 6).map((lst, idx) => (
                      <ul key={idx} className="ps-bpi-ul">
                        {(lst.items || []).slice(0, 10).map((li, j) => (
                          <li key={j}>{li}</li>
                        ))}
                      </ul>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SECTION 4: Page Structure */}
          {show("structure") && (
            <div className="ps-bpi-section">
              <div className="ps-bpi-sec-head">
                <h4><Layers size={15} /> 4. Page Structure (Links, Images &amp; Tables)</h4>
                <span>
                  {allLinks.length} links · {allImages.length} images · {allTables.length} tables · {structure.sections?.length || 0} sections
                </span>
              </div>

              {allLinks.length > 0 ? (
                <div className="ev-table-scroll" style={{ marginBottom: 14 }}>
                  <table className="ev-table">
                    <thead>
                      <tr><th>Anchor Label</th><th>Destination URL</th><th>Scope</th></tr>
                    </thead>
                    <tbody>
                      {(showAllLinks ? allLinks : allLinks.slice(0, 35)).map((lnk, i) => {
                        const safeHref = resolveSafeHttpUrl(lnk.href, "");
                        return (
                          <tr key={i}>
                            <td>{lnk.text || "(no label)"}</td>
                            <td style={{ wordBreak: "break-all" }}>
                              {safeHref ? <a href={safeHref} target="_blank" rel="noreferrer">{safeHref}</a> : <span>{lnk.href}</span>}
                            </td>
                            <td><span className={`ps-badge ${lnk.internal ? "completed" : ""}`}>{lnk.internal ? "Internal" : "External"}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {allLinks.length > 35 && (
                    <div style={{ padding: "8px 10px" }}>
                      <button type="button" className="ps-btn-dark" onClick={() => setShowAllLinks(v => !v)}>
                        {showAllLinks ? "Show first 35 links" : `Show all ${allLinks.length} links`}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="ps-public-fetch-state" style={{ marginBottom: 12 }}>No anchor links extracted in page structure snapshot.</div>
              )}

              {allImages.length > 0 && (
                <div className="ev-table-scroll" style={{ marginBottom: 14 }}>
                  <table className="ev-table">
                    <thead>
                      <tr><th>Image Alt Text</th><th>Source URL</th><th>Dimensions</th></tr>
                    </thead>
                    <tbody>
                      {(showAllImages ? allImages : allImages.slice(0, 20)).map((img, i) => (
                        <tr key={i}>
                          <td>{img.alt || <em style={{ color: "#fbbf24" }}>Missing alt</em>}</td>
                          <td style={{ wordBreak: "break-all" }}>{img.src}</td>
                          <td>{img.width || img.height ? `${img.width || "?"} × ${img.height || "?"}` : "Auto"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {allImages.length > 20 && (
                    <div style={{ padding: "8px 10px" }}>
                      <button type="button" className="ps-btn-dark" onClick={() => setShowAllImages(v => !v)}>
                        {showAllImages ? "Show first 20 images" : `Show all ${allImages.length} images`}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {allTables.length > 0 && (
                <div style={{ display: "grid", gap: 12 }}>
                  {allTables.slice(0, 4).map((tbl, idx) => (
                    <div key={idx} className="ev-table-scroll">
                      <table className="ev-table">
                        {tbl.headers?.length > 0 && (
                          <thead>
                            <tr>{tbl.headers.map((h, hi) => <th key={hi}>{h}</th>)}</tr>
                          </thead>
                        )}
                        <tbody>
                          {(tbl.rows || []).slice(0, 12).map((row, ri) => (
                            <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SECTION 5: SEO & Metadata */}
          {show("seo") && (
            <div className="ps-bpi-section">
              <div className="ps-bpi-sec-head">
                <h4><ShieldCheck size={15} /> 5. SEO &amp; Metadata</h4>
                <span>{seo.language ? `Lang: ${seo.language}` : "Metadata profile"}</span>
              </div>
              <div className="ev-table-scroll">
                <table className="ev-table">
                  <tbody>
                    <tr><th>Page Title</th><td>{seo.title || ov.pageTitle || browser.pageTitle || "Not present"}</td></tr>
                    <tr><th>Meta Description</th><td>{seo.metaDescription || "Not present"}</td></tr>
                    <tr><th>Canonical URL</th><td style={{ wordBreak: "break-all" }}>{seo.canonicalUrl || "Not specified"}</td></tr>
                    <tr><th>Robots Directive</th><td>{seo.robotsMeta || "Not specified (default index/follow)"}</td></tr>
                    <tr><th>HTML Language</th><td>{seo.language || "Not declared"}</td></tr>
                    <tr><th>Headings (H1 / H2 / H3)</th><td>{seo.h1Count ?? 0} / {seo.h2Count ?? 0} / {seo.h3Count ?? 0}</td></tr>
                    <tr><th>Structured Data (JSON-LD)</th><td>{(seo.structuredData || seo.structuredDataTypes || []).map((sd) => (typeof sd === "string" ? sd : sd?.type)).filter(Boolean).join(", ") || "None detected"}</td></tr>
                  </tbody>
                </table>
              </div>

              {(seo.issues?.length > 0 || seo.recommendations?.length > 0) && (
                <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
                  {seo.issues?.length > 0 && (
                    <div className="ps-browser-error" role="status">
                      <strong>SEO Findings ({seo.issues.length})</strong>
                      <span>{seo.issues.join(" · ")}</span>
                    </div>
                  )}
                  {seo.recommendations?.length > 0 && (
                    <div className="ps-bpi-headings-box">
                      <span className="ps-meta-label">SEO Recommendations</span>
                      <ul className="ps-bpi-ul" style={{ marginTop: 6 }}>
                        {seo.recommendations.map((rec, i) => <li key={i}>{rec}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {(ogEntries.length > 0 || twEntries.length > 0) && (
                <div className="ps-bpi-og-grid">
                  {ogEntries.length > 0 && (
                    <div className="ev-table-scroll">
                      <table className="ev-table">
                        <thead><tr><th colSpan={2}>Open Graph Tags</th></tr></thead>
                        <tbody>
                          {ogEntries.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td style={{ wordBreak: "break-all" }}>{v}</td></tr>)}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {twEntries.length > 0 && (
                    <div className="ev-table-scroll">
                      <table className="ev-table">
                        <thead><tr><th colSpan={2}>Twitter Card Tags</th></tr></thead>
                        <tbody>
                          {twEntries.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td style={{ wordBreak: "break-all" }}>{v}</td></tr>)}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SECTION 6: Technical Information */}
          {show("technical") && (
            <div className="ps-bpi-section">
              <div className="ps-bpi-sec-head">
                <h4><Terminal size={15} /> 6. Technical Information &amp; Security Policy</h4>
                <span>HTTP {metrics.httpStatus ?? "—"} · {value(metrics.totalTimeMs, " ms")}</span>
              </div>
              <div className="ps-public-fetch-metadata">
                <div><span>TTFB Latency</span><strong>{value(metrics.ttfbMs, " ms")}</strong></div>
                <div><span>DOM / Page Load</span><strong>{value(metrics.pageLoadTimeMs, " ms")}</strong></div>
                <div><span>Total Execution</span><strong>{value(metrics.totalTimeMs, " ms")}</strong></div>
                <div><span>Transferred Bytes</span><strong>{value(metrics.transferredBytes, " bytes")}</strong></div>
                <div><span>Rendered Text Bytes</span><strong>{value(browser.textSizeBytes, " bytes")}</strong></div>
                <div><span>Resources Loaded / Blocked</span><strong>{value(metrics.resourceCount)} / {value(metrics.blockedResourceCount)}</strong></div>
              </div>

              {(tech.redirectHistory || []).length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <span className="ps-meta-label">Redirect Hop Chain ({tech.redirectHistory.length})</span>
                  <ol className="ps-bpi-redirects">
                    {tech.redirectHistory.map((hop, idx) => (
                      <li key={idx}><strong>HTTP {hop.statusCode || hop.status || "3xx"}</strong> → <code>{hop.url || hop.from || ""}</code></li>
                    ))}
                  </ol>
                </div>
              )}

              {headerEntries.length > 0 && (
                <div className="ev-table-scroll" style={{ marginTop: 12 }}>
                  <table className="ev-table">
                    <thead><tr><th>Allowlisted Response Header</th><th>Value</th></tr></thead>
                    <tbody>
                      {headerEntries.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td style={{ wordBreak: "break-all" }}>{v}</td></tr>)}
                    </tbody>
                  </table>
                </div>
              )}

              {(tech.blockedResources || []).length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <span className="ps-meta-label">Sandboxed / Blocked Subresources ({tech.blockedResources.length})</span>
                  <ul className="ps-bpi-blocked-list">
                    {(showAllBlocked ? tech.blockedResources : tech.blockedResources.slice(0, 16)).map((item, i) => <li key={i}><code>{item}</code></li>)}
                  </ul>
                  {tech.blockedResources.length > 16 && (
                    <button type="button" className="ps-btn-dark" style={{ marginTop: 6 }} onClick={() => setShowAllBlocked(v => !v)}>
                      {showAllBlocked ? "Show first 16" : `Show all ${tech.blockedResources.length} blocked resources`}
                    </button>
                  )}
                </div>
              )}

              {(tech.warnings || []).length > 0 && (
                <div className="ps-bpi-headings-box" style={{ marginTop: 12 }}>
                  <span className="ps-meta-label">Technical Sandbox Diagnostics</span>
                  <ul className="ps-bpi-ul" style={{ marginTop: 6 }}>
                    {tech.warnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                </div>
              )}

              {accessibilityReport && Array.isArray(accessibilityReport.checks) && (
                <div className="ps-bpi-headings-box" style={{ marginTop: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
                    <span className="ps-meta-label" style={{ margin: 0 }}>
                      Browser Accessibility Audit ({accessibilityReport.overview?.testingMethod === "browser_axe_core" ? "axe-core rendered DOM" : "Static + Layout"})
                    </span>
                    <span style={{ fontSize: 12.5, color: "var(--ps-text-secondary)" }}>
                      {accessibilityReport.overview?.counts?.failedChecks ?? 0} failed ·{" "}
                      {accessibilityReport.overview?.counts?.needsReviewChecks ?? 0} needs review ·{" "}
                      {accessibilityReport.overview?.counts?.passedChecks ?? 0} passed
                    </span>
                  </div>
                  <p style={{ margin: "0 0 10px", fontSize: 13, color: "var(--ps-text-secondary)" }}>
                    {accessibilityReport.overview?.headline}
                  </p>
                  {accessibilityReport.findings?.length > 0 && (
                    <div style={{ display: "grid", gap: 8 }}>
                      {accessibilityReport.findings.slice(0, 8).map((f) => (
                        <div
                          key={f.ruleId}
                          style={{
                            padding: "8px 10px",
                            borderRadius: 6,
                            border: "1px solid var(--ps-border-subtle)",
                            background: "rgba(255,255,255,0.02)",
                            fontSize: 12.5,
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                            <strong>{f.title}</strong>
                            <span style={{ color: f.outcome === "failed" ? "#fda4af" : "#fcd34d" }}>
                              {f.outcome === "failed" ? "Failed" : "Needs review"}
                              {f.impact ? ` · ${f.impact}` : ""}
                              {f.affectedCount > 0 ? ` · ${f.affectedCount}` : ""}
                            </span>
                          </div>
                          <div style={{ marginTop: 4, color: "var(--ps-text-muted)" }}>{f.explanation}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(Array.isArray(browser.browserErrors) && browser.browserErrors.length > 0 || browser.timingBreakdown) && (
                <details className="ps-pf-links-box" style={{ marginTop: 12 }}>
                  <summary>
                    Browser Errors &amp; Network Timing Breakdown ({Array.isArray(browser.browserErrors) ? browser.browserErrors.length : 0} recorded error(s))
                  </summary>
                  {browser.timingBreakdown && (
                    <div className="ps-public-fetch-metadata" style={{ marginTop: 10 }}>
                      <div><span>TCP Connect</span><strong>{value(browser.timingBreakdown.tcpConnectMs, " ms")}</strong></div>
                      <div><span>TLS Handshake</span><strong>{value(browser.timingBreakdown.tlsHandshakeMs, " ms")}</strong></div>
                      <div><span>TTFB</span><strong>{value(browser.timingBreakdown.ttfbMs ?? metrics.ttfbMs, " ms")}</strong></div>
                      <div><span>Page Load</span><strong>{value(browser.timingBreakdown.pageLoadTimeMs ?? metrics.pageLoadTimeMs, " ms")}</strong></div>
                    </div>
                  )}
                  {Array.isArray(browser.browserErrors) && browser.browserErrors.length > 0 && (
                    <div className="ev-table-scroll" style={{ marginTop: 10 }}>
                      <table className="ev-table">
                        <thead><tr><th>Category</th><th>Message</th><th>URL</th></tr></thead>
                        <tbody>
                          {browser.browserErrors.slice(0, 25).map((errItem, idx) => (
                            <tr key={idx}>
                              <td><code>{errItem.category || "error"}</code></td>
                              <td>{errItem.message || "Recorded error"}</td>
                              <td style={{ wordBreak: "break-all" }}>{errItem.url || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>
              )}
            </div>
          )}

          {/* SECTION 7: Evidence & Export */}
          {show("evidence") && (
            <div className="ps-bpi-section">
              <div className="ps-bpi-sec-head">
                <h4><Download size={15} /> Evidence Provenance &amp; Export</h4>
                <span>Read-only integrity verified</span>
              </div>
              <p style={{ fontSize: 13, color: "#94a3b8", marginBottom: 12 }}>
                Collected via NetShare distributed inspection targeting <strong>{value(task?.targetRegion)}</strong> (exit observed: <strong>{value(detail?.nodeRegion || task?.assignedNodeId?.region)}</strong>) on <strong>{value(browser.executedAt ? new Date(browser.executedAt).toLocaleString() : null)}</strong>.
              </p>
              <div className="ps-no-print" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
                <button type="button" className="ps-btn-white" onClick={handleExportJson}><Download size={14} /> Export Structured JSON</button>
                <button type="button" className="ps-btn-dark" onClick={handleExportCsv}><Download size={14} /> Export Summary CSV</button>
                <button type="button" className="ps-btn-dark" onClick={handleExportMarkdown}><FileText size={14} /> Export Markdown Report</button>
                <button type="button" className="ps-btn-dark" onClick={() => window.print()}><Printer size={14} /> Print / Save PDF</button>
              </div>
              <details className="ps-pf-links-box">
                <summary>Advanced Technical Details (Source Identifiers &amp; Raw Extracted Text)</summary>
                <div style={{ fontSize: 12, color: "#94a3b8", margin: "8px 0" }}>
                  Task Ref: <code>{taskId}</code> · Masked Node: <code>{browser.sourceNodeId ? `node…${String(browser.sourceNodeId).slice(-6)}` : "Not recorded"}</code>
                  {screenshot ? ` · Screenshot SHA-256: ${screenshot.sha256}` : ""}
                </div>
                <pre className="ps-public-fetch-content ps-browser-text" style={{ marginTop: 8 }}>
                  {view.text || "No raw text recorded."}
                </pre>
              </details>
            </div>
          )}
        </>
      )}
    </section>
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
