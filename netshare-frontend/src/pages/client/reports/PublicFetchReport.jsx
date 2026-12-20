/** PUBLIC_DATA_FETCH / INTELLIGENCE_DOCUMENT_FETCH task report (Track A). Moved unchanged from TaskDetails.jsx. */
import { preparePublicFetchResult } from "../publicDataFetchView.js";
import PublicFetchViewer from "../PublicFetchViewer.jsx";
import StandardTaskShell from "./shared/StandardTaskShell";
import { REPORT_TITLES, formatBytesShort, formatContentTypeShort, presentationBasics } from "./shared/reportContext";
import "./PublicFetchReport.css";

const buildPublicFetchPresentation = ({ ctx, data, publicFetch }) => {
  const { task, result, detail, evMetrics, isTerminal, isDone, isFailed, httpStatus, regionDisplay } =
    presentationBasics({ ctx, data, publicFetch });
  const serviceType = task?.serviceType;
  const rawFetch = result?.publicFetch || result?.intelligenceFetch || {};
  const sizeBytes = rawFetch.responseSizeBytes ?? evMetrics.transferredBytes ?? null;
  const cType = formatContentTypeShort(rawFetch.contentType || publicFetch?.contentType);
  const tone = !isDone ? (isFailed ? "bad" : "warn") : (httpStatus >= 400 ? "bad" : "good");
  const pageTitle = publicFetch?.extracted?.title || detail?.title || task?.targetUrl;
  return {
    reportTitle: REPORT_TITLES[serviceType],
    statusLabel: isDone ? "Collected" : isFailed ? "Failed" : "Collecting",
    statusTone: tone,
    executiveHeadline: isDone ? (pageTitle && pageTitle !== task?.targetUrl ? pageTitle : "Public page content collected") : isFailed ? "Content retrieval failed" : "Collection in progress",
    executiveSummary: isDone
      ? `Retrieved ${formatBytesShort(sizeBytes)} (${cType}) from ${regionDisplay} in ${result?.latencyMs ?? "—"} ms.`
      : (task?.resultSummary?.message || "Waiting for public document payload."),
    metrics: [
      { label: "HTTP response", value: httpStatus ? `HTTP ${httpStatus}` : isTerminal ? "No response" : "Pending", tone: httpStatus >= 200 && httpStatus < 400 ? "good" : httpStatus ? "bad" : "neutral" },
      { label: "Response time", value: result?.latencyMs != null ? `${result.latencyMs} ms` : "Not measured" },
      { label: "Payload size", value: formatBytesShort(sizeBytes) },
      { label: "Format", value: cType },
    ],
  };
};

export default function PublicFetchReport(props) {
  const { ctx, data, id, setActiveTab, setError } = props;
  const { task, result, detail } = ctx;
  const rawFetch = result?.publicFetch || result?.intelligenceFetch;
  const publicFetch = preparePublicFetchResult(rawFetch, detail, result?.success === true);

  const overview = ctx.hasCompletedResult ? (
    <section className="ns-report-section" aria-label="Content summary">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
        <h2 className="ns-report-h2" style={{ margin: 0 }}>Extracted Document Snapshot</h2>
        <button type="button" className="ps-btn-dark" onClick={() => setActiveTab("details")}>
          Open Full Reader &amp; Structured Tables
        </button>
      </div>
      <p className="ns-report-lead" style={{ marginBottom: 0 }}>
        {(publicFetch?.extracted?.plainText || publicFetch?.textContent || "Document retrieved. Open Detailed Results to inspect formatted text, links, and tables.").slice(0, 380)}
        {((publicFetch?.extracted?.plainText || publicFetch?.textContent || "").length > 380) ? "…" : ""}
      </p>
    </section>
  ) : null;

  return (
    <StandardTaskShell
      {...props}
      presentation={buildPublicFetchPresentation({ ctx, data, publicFetch })}
      overview={overview}
      details={result ? (
        <PublicFetchViewer task={task} taskId={id} detail={detail} publicFetch={publicFetch} onError={setError} />
      ) : null}
    />
  );
}
