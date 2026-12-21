/** PUBLIC_DATA_FETCH / INTELLIGENCE_DOCUMENT_FETCH task report (Track A). Matches public-data-fetch-mockup.html. */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Copy, Download, Search } from "lucide-react";
import ServiceResultShell from "../../../components/client/ServiceResultShell";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import ResultVerdict from "../../../components/client/results/ResultVerdict";
import EvidenceDetails from "../../../components/client/results/EvidenceDetails";
import { clientBillingRows } from "../../../components/client/results/helpers";
import {
  PUBLIC_FETCH_TABS,
  buildFetchDatasets,
  extractPublicDocument,
  plainEnglishFetchFailure,
  preparePublicFetchResult,
} from "../publicDataFetchView.js";
import { downloadCsv, downloadJson } from "../monitorExport.js";
import PublicFetchViewer from "../PublicFetchViewer.jsx";
import ExecutionProgress from "./shared/ExecutionProgress";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import {
  REPORT_TITLES,
  formatBytesShort,
  formatContentTypeShort,
  formatService,
  presentationBasics,
} from "./shared/reportContext";
import "./PublicFetchReport.css";

const fmtDateTime = (val) => {
  if (!val) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

const safeLink = (url) => {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
};

export default function PublicFetchReport({
  data,
  id,
  ctx,
  activeTab,
  setActiveTab,
  setError,
  onReload,
  onDownloadReport,
}) {
  const { task, result, detail, verifiedExitRegion, requestedRegion, executedTimestamp, executionSource, executionSourceLabel } = ctx;
  const { evMetrics, isTerminal, isDone, isFailed, httpStatus } = presentationBasics({ ctx, data });
  const rawFetch = result?.publicFetch || result?.intelligenceFetch;
  const publicFetch = useMemo(
    () => preparePublicFetchResult(rawFetch, detail, result?.success === true),
    [rawFetch, detail, result?.success]
  );

  const isReady = publicFetch.state === "ready";
  const taskTargetUrl = task?.targetUrl || "";
  const doc = useMemo(
    () => (isReady ? extractPublicDocument(publicFetch.content, publicFetch.contentType, publicFetch.finalUrl || taskTargetUrl) : null),
    [isReady, publicFetch.content, publicFetch.contentType, publicFetch.finalUrl, taskTargetUrl]
  );
  const { datasets, pageFacts } = useMemo(
    () => (isReady && doc ? buildFetchDatasets({ doc, rawContent: publicFetch.content, mediaType: publicFetch.mediaType, finalUrl: publicFetch.finalUrl, targetUrl: taskTargetUrl }) : { datasets: [], pageFacts: null }),
    [isReady, doc, publicFetch.content, publicFetch.mediaType, publicFetch.finalUrl, taskTargetUrl]
  );

  const [selectedDsId, setSelectedDsId] = useState(null);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const [computedSha, setComputedSha] = useState(null);

  const storedSha = rawFetch?.documentArtifact?.sha256 || null;
  useEffect(() => {
    if (storedSha || !isReady || typeof window === "undefined" || !window.crypto?.subtle) return;
    let active = true;
    const bytes = new TextEncoder().encode(publicFetch.content || "");
    window.crypto.subtle.digest("SHA-256", bytes)
      .then((buf) => {
        if (!active) return;
        const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
        setComputedSha(hex);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [storedSha, isReady, publicFetch.content]);

  const activeDs = datasets.find((d) => d.id === selectedDsId) || datasets.find((d) => d.count > 0) || datasets[0] || null;
  const currentTab = activeTab === "details" ? "page" : (PUBLIC_FETCH_TABS.some((t) => t.id === activeTab) ? activeTab : "data");

  const sizeBytes = rawFetch?.responseSizeBytes ?? evMetrics.transferredBytes ?? null;
  const cType = formatContentTypeShort(rawFetch?.contentType || publicFetch?.contentType);
  const totalTimeMs = rawFetch?.totalTimeMs ?? result?.latencyMs ?? null;
  const redirected = Boolean(publicFetch.finalUrl && task?.targetUrl && publicFetch.finalUrl !== task.targetUrl);
  const where = verifiedExitRegion || requestedRegion || "NetShare";
  const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 ? "bad" : "good");
  const statusLabel = isDone ? "Collected" : isFailed ? "Failed" : "Collecting";

  const bannerExplanation = isDone
    ? [
        httpStatus ? `HTTP ${httpStatus}` : null,
        sizeBytes != null ? `${formatBytesShort(sizeBytes)} ${cType}` : cType,
        totalTimeMs != null ? `${(totalTimeMs / 1000).toFixed(1)} s` : null,
        executedTimestamp ? fmtDateTime(executedTimestamp) : null,
        redirected ? `Redirected to ${publicFetch.finalUrl}` : "No redirect",
      ].filter(Boolean).join(" · ")
    : isFailed || (httpStatus != null && httpStatus >= 400)
      ? plainEnglishFetchFailure({ httpStatus, error: publicFetch.error, fallback: task?.resultSummary?.message })
      : (publicFetch.error || task?.resultSummary?.message || "Waiting for public document payload.");

  const filteredRows = useMemo(() => {
    if (!activeDs) return [];
    const q = search.trim().toLowerCase();
    if (!q) return activeDs.rows;
    return activeDs.rows.filter((row) => Object.values(row).some((v) => String(v || "").toLowerCase().includes(q)));
  }, [activeDs, search]);

  const visibleRows = showAll ? filteredRows : filteredRows.slice(0, 25);
  const listDs = datasets.find((d) => d.id === "list");

  const handleCopyDataset = async (ds) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(ds.rows, null, 2));
      setCopiedKey(ds.id);
      window.setTimeout(() => setCopiedKey(""), 1600);
    } catch {
      setError?.("Could not copy dataset. Check clipboard permissions.");
    }
  };

  const handleDownloadAllCsv = () => {
    if (!activeDs) return;
    downloadCsv(
      `netshare-extracted-${activeDs.id}-${id}.csv`,
      activeDs.columns,
      activeDs.rows.map((r) => activeDs.columns.map((c) => r[c] ?? ""))
    );
  };

  const billingRows = clientBillingRows(data?.billing?.transactions, { clientUserId: task?.clientId?._id ?? task?.clientId });
  const service = formatService(task.serviceType);

  return (
    <ServiceResultShell
      backTo="/client/tasks"
      backLabel="My Tasks"
      serviceTitle={service}
      reportTitle="Extracted data"
      targetTitle={task.targetUrl}
      targetUrl={task.targetUrl}
      statusLabel={statusLabel}
      statusTone={tone}
      lastExecutedLabel={executedTimestamp ? "Executed" : "Submitted"}
      lastExecutedAt={executedTimestamp ? fmtDateTime(executedTimestamp) : fmtDateTime(task.createdAt)}
      region={verifiedExitRegion || requestedRegion}
      regionLabel={verifiedExitRegion ? "Verified exit" : "Target region"}
      sourceSummary={executionSourceLabel}
      activeTab={currentTab}
      onTabChange={setActiveTab}
      tabs={PUBLIC_FETCH_TABS}
      headerActions={
        <ReportHeaderActions
          task={task}
          id={id}
          ctx={ctx}
          onReload={onReload}
          onDownloadReport={onDownloadReport}
          extraFormats={["html", "md"]}
          showAssistantActions={ctx.hasCompletedResult}
          title={`${REPORT_TITLES[task.serviceType] || service}: ${task.targetUrl}`}
          objective={`Analyze extracted data for ${task.targetUrl} from ${where}.`}
          askAiPrompt={`Summarize the extracted content from ${task.targetUrl} and suggest follow-up research.`}
          onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
        />
      }
      footnote="JavaScript isn't run, so content that loads after the page opens may be missing. Use Browser Page Inspection for dynamic pages."
    >
      {!isTerminal && currentTab === "data" && (
        <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />
      )}

      {currentTab === "data" && (
        <div className="rp-fetch-stack">
          <ResultVerdict
            tone={tone}
            headline={isDone ? `Collected and structured 1 page from ${where}` : isFailed ? "Content retrieval failed" : "Collection in progress"}
            explanation={bannerExplanation}
          />

          {isReady && datasets.length > 0 && (
            <>
              <div className="rp-fetch-found" role="group" aria-label="Extracted datasets">
                {datasets.map((ds) => {
                  const isActive = activeDs?.id === ds.id;
                  return (
                    <button
                      key={ds.id}
                      type="button"
                      className={`rp-fetch-tile${ds.count === 0 ? " is-off" : ""}`}
                      aria-pressed={isActive}
                      onClick={() => { setSelectedDsId(ds.id); setShowAll(false); setSearch(""); }}
                    >
                      <b>{ds.count}</b>
                      <span>{ds.label}</span>
                    </button>
                  );
                })}
              </div>

              {activeDs && (
                <section className="rp-fetch-card" aria-label={activeDs.label}>
                  <div className="rp-fetch-card-head">
                    <h3 className="rp-fetch-card-title">
                      {activeDs.label}
                      <span className="rp-fetch-badge">{activeDs.badge}</span>
                    </h3>
                    <div className="rp-fetch-controls">
                      <label className="rp-fetch-search">
                        <Search size={13} aria-hidden="true" />
                        <input
                          type="search"
                          value={search}
                          onChange={(e) => { setSearch(e.target.value); setShowAll(false); }}
                          placeholder="Search rows…"
                          aria-label={`Search ${activeDs.label}`}
                        />
                      </label>
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={handleDownloadAllCsv} disabled={activeDs.rows.length === 0}>
                        <Download size={12} /> CSV
                      </button>
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => downloadJson(`netshare-${activeDs.id}-${id}.json`, activeDs.rows)} disabled={activeDs.rows.length === 0}>
                        JSON
                      </button>
                      <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => handleCopyDataset(activeDs)} disabled={activeDs.rows.length === 0}>
                        {copiedKey === activeDs.id ? <Check size={12} /> : <Copy size={12} />}
                        {copiedKey === activeDs.id ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>

                  {visibleRows.length === 0 ? (
                    <p className="rp-fetch-muted">
                      {activeDs.rows.length === 0 ? "No rows were extracted for this dataset." : `No rows match "${search}".`}
                    </p>
                  ) : (
                    <>
                      <div className="rp-fetch-table-wrap">
                        <table className="rp-fetch-table">
                          <thead>
                            <tr>
                              {activeDs.columns.map((col) => <th key={col}>{col}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {visibleRows.map((row, rIdx) => (
                              <tr key={rIdx}>
                                {activeDs.columns.map((col) => {
                                  const raw = row[col] ?? "";
                                  const href = col === "URL" || col === "Link" || col === "Image" ? safeLink(raw) : null;
                                  return (
                                    <td key={col}>
                                      {col === "Type" ? (
                                        <span className="rp-fetch-tag">{raw}</span>
                                      ) : col === "Image" && href ? (
                                        <a href={href} target="_blank" rel="noopener noreferrer">View image</a>
                                      ) : href ? (
                                        <a href={href} target="_blank" rel="noopener noreferrer">{raw}</a>
                                      ) : (
                                        raw || "—"
                                      )}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {filteredRows.length > 25 && (
                        <div style={{ marginTop: 10 }}>
                          <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => setShowAll((v) => !v)}>
                            {showAll ? "Show first 25" : `Show all ${filteredRows.length}`}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}

              <div className="rp-fetch-two">
                <section className="rp-fetch-card" aria-label="Page facts">
                  <h3 className="rp-fetch-card-title" style={{ marginBottom: 12 }}>Page facts</h3>
                  {pageFacts && pageFacts.length > 0 ? (
                    <dl className="rp-fetch-dl rp-fetch-facts">
                      {pageFacts.map((fact) => (
                        <div key={fact.label} style={{ display: "contents" }}>
                          <dt>{fact.label}</dt>
                          <dd>{fact.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="rp-fetch-muted">No HTML page metadata was present in this response.</p>
                  )}
                </section>

                <section className="rp-fetch-card" aria-label="AI summary">
                  <ServiceAiInsightCard
                    compact
                    title="AI summary"
                    serviceType={String(task.serviceType || "").toUpperCase()}
                    targetId={id}
                    targetLabel={task.targetUrl}
                    enabled={ctx.hasCompletedResult}
                    disabledMessage={ctx.insightDisabledMessage}
                  />
                  <div className="rp-fetch-actions">
                    <Link className="ps-btn-white" to={`/client/content-monitors/new?targetUrl=${encodeURIComponent(task.targetUrl || "")}`}>
                      Monitor this page
                    </Link>
                    {listDs && listDs.count > 0 && (
                      <Link className="ps-btn-dark" to={`/client/intelligence/new?startUrl=${encodeURIComponent(publicFetch.finalUrl || task.targetUrl || "")}`}>
                        Fetch these {listDs.count} pages
                      </Link>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
        </div>
      )}

      {currentTab === "page" && (
        <div className="rp-fetch-stack">
          {result ? (
            <PublicFetchViewer task={task} taskId={id} detail={detail} publicFetch={publicFetch} onError={setError} />
          ) : (
            <section className="rp-fetch-card">
              <p className="rp-fetch-muted">No page content has been recorded yet.</p>
            </section>
          )}
        </div>
      )}

      {currentTab === "evidence" && (
        <div className="rp-fetch-stack">
          <div className="rp-fetch-two">
            <section className="rp-fetch-card" aria-label="Where and how this was fetched">
              <h3 className="rp-fetch-card-title" style={{ marginBottom: 12 }}>Where and how this was fetched</h3>
              <dl className="rp-fetch-dl">
                <dt>Requested URL</dt><dd>{task.targetUrl}</dd>
                <dt>Final URL</dt><dd>{redirected ? publicFetch.finalUrl : "Same (no redirect)"}</dd>
                <dt>Verified exit country</dt><dd>{executionSource === "node" ? (verifiedExitRegion || "Not verified") : "Not applicable"}</dd>
                <dt>Device / runtime</dt><dd>{executionSourceLabel}</dd>
                <dt>HTTP status</dt><dd>{httpStatus ?? "Not measured"}</dd>
                <dt>Response time</dt><dd>{totalTimeMs != null ? `${totalTimeMs} ms` : "Not measured"}</dd>
                <dt>Size</dt><dd>{sizeBytes != null ? `${sizeBytes.toLocaleString()} bytes${publicFetch.mediaType ? `, ${publicFetch.mediaType}` : ""}` : "Not measured"}</dd>
                <dt>SHA-256 of content</dt><dd style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}>{storedSha || computedSha || "Not recorded"}</dd>
              </dl>
            </section>

            <section className="rp-fetch-card" aria-label="Cost">
              <div className="rp-fetch-card-head">
                <h3 className="rp-fetch-card-title">Cost</h3>
                <Link to="/client/wallet" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ps-cyan)" }}>View wallet</Link>
              </div>
              <dl className="rp-fetch-dl">
                <dt>Task cost</dt><dd>{data?.billing?.estimatedCost ?? task.estimatedCost ?? 0} credits</dd>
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
            title="Raw response record (JSON)"
            dataTitle="Stored fetch payload"
            data={{
              httpStatus: publicFetch.httpStatus,
              contentType: publicFetch.contentType,
              responseSizeBytes: publicFetch.responseSizeBytes,
              ttfbMs: publicFetch.ttfbMs,
              totalTimeMs: publicFetch.totalTimeMs,
              finalUrl: publicFetch.finalUrl,
              sha256: storedSha || computedSha || null,
              observedExitCountry: verifiedExitRegion,
            }}
            methodNotes={[
              executionSource === "node"
                ? "Fetched by a real Android device in the requested country."
                : "Fetched via NetShare Cloud executor.",
              "Structured datasets are extracted strictly from the stored response body without inventing fields.",
            ]}
            limitations={[
              "JavaScript isn't run, so content rendered after page load may be missing. Use Browser Page Inspection for dynamic pages.",
            ]}
          />
        </div>
      )}
    </ServiceResultShell>
  );
}
