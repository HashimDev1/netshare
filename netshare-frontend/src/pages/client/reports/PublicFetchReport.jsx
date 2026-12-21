/** PUBLIC_DATA_FETCH / INTELLIGENCE_DOCUMENT_FETCH task report (Track A): page outline to table, everything else in the Details drawer. */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, Copy, Download, Search } from "lucide-react";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import JsonStructuredViewer from "../../../components/client/JsonStructuredViewer";
import { BrowserFrame, DetailsButton } from "../../../components/client/results/signature";
import { clientBillingRows } from "../../../components/client/results/helpers";
import {
  buildFetchDatasets,
  extractPublicDocument,
  plainEnglishFetchFailure,
  preparePublicFetchResult,
} from "../publicDataFetchView.js";
import { downloadCsv, downloadJson } from "../monitorExport.js";
import PublicFetchViewer from "../PublicFetchViewer.jsx";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { REPORT_TITLES, formatBytesShort, formatContentTypeShort, formatService, presentationBasics } from "./shared/reportContext";
import SignatureReport from "./signature/SignatureReport";
import { buildFetchPills, buildFetchVerdict, datasetCountText, extractJsonLd, fieldFill, pickMainDataset, previewColumns } from "./signature/publicFetchSignature";
import { hostOf, runStatus, secondsText } from "./signature/text";
import "./PublicFetchReport.css";

const PREVIEW_ROWS = 6;
const OUTLINE_ITEMS = 3;

const safeLink = (url) => {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
};

const saveCsv = (dataset, id) => downloadCsv(
  `netshare-extracted-${dataset.id}-${id}.csv`,
  dataset.columns,
  dataset.rows.map((row) => dataset.columns.map((column) => row[column] ?? ""))
);
const saveJson = (dataset, id) => downloadJson(`netshare-${dataset.id}-${id}.json`, dataset.rows);

/** The page as an outline with the first items marked, and the same items as numbered table rows. */
function FetchLens({ dataset, url }) {
  const columns = previewColumns(dataset.columns);
  const rows = dataset.rows.slice(0, PREVIEW_ROWS);
  const more = dataset.rows.length - rows.length;
  const nameOf = (row) => columns.map((column) => row[column]).find((value) => String(value || "").trim()) || "(empty)";
  return (
    <div className="rp-fetch-lens">
      <figure className="ns-sig-frame">
        <div className="ns-sig-browser">
          <div className="ns-sig-browser-bar">
            <span aria-hidden="true"><i /><i /><i /></span>
            <p title={url}>{url}</p>
          </div>
          <div className="rp-fetch-page">
            <div className="rp-fetch-line" style={{ width: "60%" }} />
            <ol aria-label="First items found on the page">
              {dataset.rows.slice(0, OUTLINE_ITEMS).map((row, index) => (
                <li key={index} className="rp-fetch-block"><b>{index + 1}</b><span>{nameOf(row)}</span></li>
              ))}
            </ol>
            <div className="rp-fetch-line" style={{ width: "80%" }} />
            <div className="rp-fetch-line" style={{ width: "45%" }} />
          </div>
        </div>
        <figcaption className="ns-sig-small">Simplified outline of the page, not its real layout</figcaption>
      </figure>
      <ArrowRight className="rp-fetch-lens-arrow" size={28} aria-hidden="true" />
      <div className="rp-fetch-sheet">
        <table>
          <caption className="ns-sig-sr">First {rows.length} of {datasetCountText(dataset)}</caption>
          <thead><tr><th className="is-number" scope="col">#</th>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <td className="is-number">{index + 1}</td>
                {columns.map((column) => <td key={column} title={row[column] || undefined}>{row[column] || "—"}</td>)}
              </tr>
            ))}
            {more > 0 && <tr><td className="is-rest" colSpan={columns.length + 1}>{more.toLocaleString("en-US")} more {more === 1 ? "row" : "rows"} in Details</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DatasetTable({ dataset, rows }) {
  return (
    <div className="rp-fetch-table-wrap">
      <table className="rp-fetch-table">
        <thead><tr>{dataset.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {dataset.columns.map((column) => {
                const raw = row[column] ?? "";
                const href = column === "URL" || column === "Link" || column === "Image" ? safeLink(raw) : null;
                let cell = raw || "—";
                if (column === "Type") cell = <span className="rp-fetch-tag">{raw}</span>;
                else if (href) cell = <a href={href} target="_blank" rel="noopener noreferrer">{column === "Image" ? "View image" : raw}</a>;
                return <td key={column}>{cell}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Drawer: every extracted dataset with search, download and copy. */
function DatasetBrowser({ datasets, initialId, taskId, setError }) {
  const [selectedId, setSelectedId] = useState(initialId);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const active = datasets.find((dataset) => dataset.id === selectedId) || datasets[0];
  const query = search.trim().toLowerCase();
  const matching = query ? active.rows.filter((row) => Object.values(row).some((value) => String(value || "").toLowerCase().includes(query))) : active.rows;
  const button = { height: 32, fontSize: 12 };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(active.rows, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError?.("Could not copy dataset. Check clipboard permissions.");
    }
  };

  return (
    <div className="rp-fetch-stack">
      <div className="rp-fetch-found" role="group" aria-label="Extracted datasets">
        {datasets.map((dataset) => (
          <button
            key={dataset.id}
            type="button"
            className={`rp-fetch-tile${dataset.count === 0 ? " is-off" : ""}`}
            aria-pressed={active.id === dataset.id}
            onClick={() => { setSelectedId(dataset.id); setShowAll(false); setSearch(""); setCopied(false); }}
          >
            <b>{dataset.count}</b>
            <span>{dataset.label}</span>
          </button>
        ))}
      </div>
      <div className="rp-fetch-controls">
        <label className="rp-fetch-search">
          <Search size={13} aria-hidden="true" />
          <input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setShowAll(false); }} placeholder="Search rows…" aria-label={`Search ${active.label}`} />
        </label>
        <button type="button" className="ps-btn-dark" style={button} onClick={() => saveCsv(active, taskId)} disabled={active.rows.length === 0}><Download size={12} /> CSV</button>
        <button type="button" className="ps-btn-dark" style={button} onClick={() => saveJson(active, taskId)} disabled={active.rows.length === 0}>JSON</button>
        <button type="button" className="ps-btn-dark" style={button} onClick={copy} disabled={active.rows.length === 0}>
          {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {matching.length === 0 ? (
        <p className="rp-fetch-muted">{active.rows.length === 0 ? "No rows were extracted for this dataset." : `No rows match "${search}".`}</p>
      ) : (
        <DatasetTable dataset={active} rows={showAll ? matching : matching.slice(0, 25)} />
      )}
      {matching.length > 25 && (
        <div>
          <button type="button" className="ps-btn-dark" style={button} onClick={() => setShowAll((value) => !value)}>
            {showAll ? "Show first 25" : `Show all ${matching.length}`}
          </button>
        </div>
      )}
    </div>
  );
}

function FieldList({ dataset, pageFacts }) {
  return (
    <div className="rp-fetch-stack">
      {dataset && (
        <ul className="rp-fetch-fields">
          {fieldFill(dataset).fields.map((field) => (
            <li key={field.column}><strong>{field.column}</strong><span>filled in {field.filled} of {field.total} rows</span></li>
          ))}
        </ul>
      )}
      {pageFacts?.length > 0 && (
        <dl className="rp-fetch-dl rp-fetch-facts" aria-label="Page facts">
          {pageFacts.map((fact) => <div key={fact.label} style={{ display: "contents" }}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
        </dl>
      )}
    </div>
  );
}

export default function PublicFetchReport({ data, id, ctx, setError, onReload, onDownloadReport }) {
  const { task, result, detail, verifiedExitRegion, requestedRegion, executionSource, executionSourceLabel } = ctx;
  const basics = presentationBasics({ ctx, data });
  const { evMetrics, isDone, isFailed, httpStatus } = basics;
  const rawFetch = result?.publicFetch || result?.intelligenceFetch;
  const publicFetch = useMemo(() => preparePublicFetchResult(rawFetch, detail, result?.success === true), [rawFetch, detail, result?.success]);
  const isReady = publicFetch.state === "ready";
  const targetUrl = task?.targetUrl || "";
  const pageUrl = publicFetch.finalUrl || targetUrl;

  const doc = useMemo(
    () => (isReady ? extractPublicDocument(publicFetch.content, publicFetch.contentType, pageUrl) : null),
    [isReady, publicFetch.content, publicFetch.contentType, pageUrl]
  );
  const { datasets, pageFacts } = useMemo(
    () => (isReady && doc ? buildFetchDatasets({ doc, rawContent: publicFetch.content, mediaType: publicFetch.mediaType, finalUrl: publicFetch.finalUrl, targetUrl }) : { datasets: [], pageFacts: null }),
    [isReady, doc, publicFetch.content, publicFetch.mediaType, publicFetch.finalUrl, targetUrl]
  );
  const jsonLd = useMemo(() => (isReady && publicFetch.mediaType === "text/html" ? extractJsonLd(publicFetch.content) : { blocks: [], invalid: 0 }), [isReady, publicFetch.mediaType, publicFetch.content]);

  const [computedSha, setComputedSha] = useState(null);
  const storedSha = rawFetch?.documentArtifact?.sha256 || null;
  useEffect(() => {
    if (storedSha || !isReady || !window.crypto?.subtle) return undefined;
    let active = true;
    window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(publicFetch.content || ""))
      .then((buffer) => {
        if (active) setComputedSha([...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [storedSha, isReady, publicFetch.content]);

  const dataset = pickMainDataset(datasets);
  const links = datasets.find((item) => item.id === "links");
  const host = hostOf(pageUrl);
  const service = formatService(task.serviceType);
  const where = verifiedExitRegion || requestedRegion || "NetShare";
  const sizeBytes = rawFetch?.responseSizeBytes ?? evMetrics.transferredBytes ?? null;
  const contentType = formatContentTypeShort(rawFetch?.contentType || publicFetch.contentType);
  const totalTimeMs = rawFetch?.totalTimeMs ?? result?.latencyMs ?? null;
  const redirected = Boolean(publicFetch.finalUrl && targetUrl && publicFetch.finalUrl !== targetUrl);

  let verdict;
  if (isReady) verdict = buildFetchVerdict({ dataset, doc, host });
  else if (isDone || isFailed) verdict = { lead: `The data of ${host} could not be collected`, sub: plainEnglishFetchFailure({ httpStatus, error: publicFetch.error, fallback: task?.resultSummary?.message }) };
  else verdict = { lead: "The page is being collected", sub: "The extracted data appears here when the run is finished." };

  const pills = [
    ...buildFetchPills({ dataset, datasets, doc, error: publicFetch.error }),
    httpStatus ? {
      id: "response",
      tone: httpStatus < 400 ? "good" : "bad",
      label: [`HTTP ${httpStatus}`, sizeBytes > 0 ? `${formatBytesShort(sizeBytes)} ${contentType}` : null, secondsText(totalTimeMs)].filter(Boolean).join(" · "),
      drawerSection: "execution",
    } : null,
    redirected ? { id: "redirect", tone: "neutral", label: `Sent on to ${publicFetch.finalUrl.replace(/^https?:\/\//, "")}`, drawerSection: "execution" } : null,
  ].filter(Boolean);

  const billingRows = clientBillingRows(data?.billing?.transactions, { clientUserId: task?.clientId?._id ?? task?.clientId });
  const execution = (
    <div className="rp-fetch-stack">
      <dl className="rp-fetch-dl">
        <dt>Requested URL</dt><dd>{targetUrl}</dd>
        <dt>Final URL</dt><dd>{redirected ? publicFetch.finalUrl : "Same (no redirect)"}</dd>
        <dt>Verified exit country</dt><dd>{executionSource === "node" ? (verifiedExitRegion || "Not verified") : "Not applicable"}</dd>
        <dt>Device / runtime</dt><dd>{executionSourceLabel}</dd>
        <dt>HTTP status</dt><dd>{httpStatus ?? "Not measured"}</dd>
        <dt>Response time</dt><dd>{totalTimeMs != null ? `${totalTimeMs} ms` : "Not measured"}</dd>
        <dt>Size</dt><dd>{sizeBytes != null ? `${sizeBytes.toLocaleString()} bytes${publicFetch.mediaType ? `, ${publicFetch.mediaType}` : ""}` : "Not measured"}</dd>
        <dt>SHA-256 of content</dt><dd style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}>{storedSha || computedSha || "Not recorded"}</dd>
        <dt>Task cost</dt><dd>{data?.billing?.estimatedCost ?? task.estimatedCost ?? 0} credits</dd>
        {billingRows.map((tx, index) => (
          <div key={tx._id ?? index} style={{ display: "contents" }}>
            <dt>{tx.description}</dt>
            <dd style={{ color: tx.type === "credit" ? "var(--ps-emerald)" : "var(--ps-accent-rose)" }}>{tx.type === "credit" ? "+" : "-"}{tx.amount} credits</dd>
          </div>
        ))}
      </dl>
      <Link to="/client/wallet" className="rp-sig-open">View wallet</Link>
    </div>
  );

  return (
    <SignatureReport
      ctx={ctx}
      task={task}
      data={data}
      className="rp-fetch-sig"
      service="Public data"
      status={runStatus(basics)}
      stage={{
        title: `Data from ${host}`,
        actions: (
          <>
            <DetailsButton className="ps-btn-dark rp-sig-action" />
            <ReportHeaderActions
              task={task}
              id={id}
              ctx={ctx}
              onReload={onReload}
              onDownloadReport={onDownloadReport}
              extraFormats={["html", "md"]}
              showAssistantActions={ctx.hasCompletedResult}
              title={`${REPORT_TITLES[task.serviceType] || service}: ${targetUrl}`}
              objective={`Analyze extracted data for ${targetUrl} from ${where}.`}
              askAiPrompt={`Summarize the extracted content from ${targetUrl} and suggest follow-up research.`}
              onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
            />
          </>
        ),
        visual: dataset
          ? <FetchLens dataset={dataset} url={pageUrl} />
          : <BrowserFrame url={pageUrl} missingText={ctx.isTerminal ? "No rows were extracted on this run" : "Waiting for the page"} />,
        verdict,
        side: dataset ? (
          <div className="rp-fetch-downloads">
            <button type="button" className="ps-btn-white" onClick={() => saveCsv(dataset, id)}><Download size={14} aria-hidden="true" /> Download rows (CSV)</button>
            <button type="button" className="ps-btn-dark" onClick={() => saveJson(dataset, id)}>Rows as JSON</button>
          </div>
        ) : null,
        pills,
      }}
      footnote="JavaScript isn't run, so content that loads after the page opens may be missing. Use Browser Page Inspection for dynamic pages."
      sections={[
        { id: "table", title: "Full table", content: datasets.length > 0 ? <DatasetBrowser datasets={datasets} initialId={dataset?.id} taskId={id} setError={setError} /> : null },
        { id: "fields", title: "Fields and page facts", content: dataset || pageFacts?.length ? <FieldList dataset={dataset} pageFacts={pageFacts} /> : null },
        { id: "links", title: "Links", content: links?.rows.length > 0 ? <DatasetTable dataset={links} rows={links.rows} /> : null },
        {
          id: "jsonld",
          title: "Structured data (JSON-LD)",
          content: jsonLd.blocks.length || jsonLd.invalid ? (
            <div className="rp-fetch-stack">
              {jsonLd.blocks.length > 0 && <JsonStructuredViewer title="JSON-LD on the page" data={jsonLd.blocks} />}
              {jsonLd.invalid > 0 && <p className="rp-fetch-muted">{jsonLd.invalid} {jsonLd.invalid === 1 ? "block" : "blocks"} could not be read because the JSON is not valid.</p>}
            </div>
          ) : null,
        },
        { id: "text", title: "Page content", content: result ? <PublicFetchViewer task={task} taskId={id} detail={detail} publicFetch={publicFetch} onError={setError} /> : null },
        {
          id: "execution",
          title: "Execution details",
          content: execution,
          evidence: {
            title: "Raw response record (JSON)",
            dataTitle: "Stored fetch payload",
            data: {
              httpStatus: publicFetch.httpStatus,
              contentType: publicFetch.contentType,
              responseSizeBytes: publicFetch.responseSizeBytes,
              ttfbMs: publicFetch.ttfbMs,
              totalTimeMs: publicFetch.totalTimeMs,
              finalUrl: publicFetch.finalUrl,
              sha256: storedSha || computedSha || null,
              observedExitCountry: verifiedExitRegion,
            },
            methodNotes: [
              executionSource === "node" ? "Fetched by a real Android device in the requested country." : "Fetched via NetShare Cloud executor.",
              "Structured datasets are extracted strictly from the stored response body without inventing fields.",
            ],
            limitations: ["JavaScript isn't run, so content rendered after page load may be missing. Use Browser Page Inspection for dynamic pages."],
          },
        },
        {
          id: "ai",
          title: "AI insight and next steps",
          content: (
            <>
              <ServiceAiInsightCard
                compact
                title="AI summary"
                serviceType={String(task.serviceType || "").toUpperCase()}
                targetId={id}
                targetLabel={targetUrl}
                enabled={ctx.hasCompletedResult}
                disabledMessage={ctx.insightDisabledMessage}
              />
              <div className="rp-fetch-actions">
                <Link className="ps-btn-white" to={`/client/content-monitors/new?targetUrl=${encodeURIComponent(targetUrl)}`}>Monitor this page</Link>
                {dataset?.id === "list" && (
                  <Link className="ps-btn-dark" to={`/client/intelligence/new?startUrl=${encodeURIComponent(pageUrl)}`}>Fetch these {dataset.count} pages</Link>
                )}
              </div>
            </>
          ),
        },
      ]}
    />
  );
}
