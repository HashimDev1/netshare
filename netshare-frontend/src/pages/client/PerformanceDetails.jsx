/**
 * PerformanceDetails: performance_testing evidence panel used by ResultEvidence
 * (monitor pages and the node participant evidence view).
 *
 * Props: task, evidence, demo (labels charts as sample data).
 *
 * The client task page uses PerformanceTaskReport instead. Only fields returned by the
 * API are shown; NetShare measures HTTP/socket timings, never LCP/CLS/INP.
 */
import TrendStat from "../../components/client/results/TrendStat";
import EvidenceDisclosure from "../../components/client/results/EvidenceDisclosure";
import EvidenceChart from "./EvidenceChart";
import { displayDate } from "./resultFormatting";
import { formatMs, isMeasured } from "./resultScoring";
import "./PerformanceDetails.css";

const formatBytes = (value) => {
  if (!isMeasured(value) || value < 0) return "Not measured";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
};

const PHASE_COLUMNS = [
  ["dnsLookupMs", "DNS"],
  ["tcpConnectMs", "TCP"],
  ["tlsHandshakeMs", "TLS"],
  ["contentDownloadMs", "Download"],
];

export function PerformanceDetails({ task, evidence, demo = false }) {
  const metrics = evidence?.metrics || {};
  const rows = Array.isArray(evidence?.executions) ? evidence.executions : [];
  const sampleCount = Number.isInteger(metrics.latencySamples) ? metrics.latencySamples : 0;
  const ttfbSamples = Number.isInteger(metrics.ttfbSamples) ? metrics.ttfbSamples : rows.filter((r) => isMeasured(r.ttfbMs)).length;
  const phaseColumns = PHASE_COLUMNS.filter(([key]) => rows.some((r) => isMeasured(r[key])));
  const hasSocketPhases = ["averageDnsLookupMs", "averageTcpConnectMs", "averageTlsHandshakeMs", "averageContentDownloadMs"]
    .some((key) => metrics[key] != null);
  const source = evidence?.executionSource || task?.executionSource || "node";
  const runtime = source === "cloud" ? "NetShare Cloud" : source === "external" ? "external probe" : "Android";

  const methodNotes = [
    hasSocketPhases
      ? `Measures ${runtime} HTTP/socket timings (DNS, TCP, TLS, TTFB, download) — does not represent browser page load or Web Vitals.`
      : `Measures ${runtime} HTTP request timings — does not isolate DNS/TCP/TLS sockets separately or browser Web Vitals (LCP/CLS/INP).`,
    "Time to first byte is measured from the start of the request, so it includes DNS, TCP and TLS time.",
    ...(metrics.percentilesMeaningful ? [] : [`Percentiles (p95/p99) require at least 5 repeated observations (currently ${sampleCount}).`]),
  ];
  const limitations = [
    "Browser rendering (LCP, CLS, INP, paint) is not measured.",
    "Results reflect the network path from the executing node or probe at the time of the test.",
    "Root causes on the origin server require server-side logs or APM and are not inferred.",
  ];

  return (
    <div className="ns-perf-report">
      <section className="ev-panel">
        <div className="ev-panel-heading">
          <h2>Execution performance</h2>
          <span>
            Throughput: {isMeasured(metrics.throughputBytesPerSec) ? `${Math.round(metrics.throughputBytesPerSec).toLocaleString()} B/s` : "Not measured"}
            {" · "}Transferred: {formatBytes(metrics.transferredBytes)}
          </span>
        </div>
        {sampleCount >= 2 ? (
          <div className="ns-perf-chart-stack">
            <div>
              <TrendStat values={rows.map((r) => r.latencyMs)} label="Response time across runs" />
              <EvidenceChart rows={rows} demo={demo} />
            </div>
            {ttfbSamples >= 2 && (
              <div>
                <TrendStat values={rows.map((r) => r.ttfbMs)} label="Time to first byte across runs" />
                <EvidenceChart rows={rows} valueKey="ttfbMs" label="Time to first byte (TTFB)" demo={demo} />
              </div>
            )}
          </div>
        ) : (
          <p className="ev-note">Trend charts need at least 2 repeated requests (5+ for p95/p99).</p>
        )}
      </section>

      <section className="ev-panel">
        <div className="ev-panel-heading">
          <h2>Per-run results</h2>
          <span>{rows.length} {demo ? "sample" : "recorded"} {rows.length === 1 ? "run" : "runs"}</span>
        </div>
        {!rows.length ? (
          <p>No individual execution records were stored for this result.</p>
        ) : (
          <div className="ev-table-scroll">
            <table className="ev-table ns-perf-runs">
              <thead>
                <tr>
                  <th>Run</th><th>Outcome</th><th>HTTP</th><th>Latency</th><th>TTFB</th>
                  {phaseColumns.map(([key, label]) => <th key={key}>{label}</th>)}
                  <th>Size</th><th>Recorded</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const failed = row.success === false;
                  return (
                    <tr key={index} className={failed ? "is-failed" : undefined}>
                      <td>#{row.execution ?? index + 1}</td>
                      <td>
                        <span className={`ps-badge ${row.success === true ? "completed" : failed ? "failed" : ""}`}>
                          {row.success === true ? "Succeeded" : failed ? "Failed" : "Unknown"}
                        </span>
                        {failed && (row.failureCategory || row.error) && (
                          <span className="ns-perf-run-error">{row.failureCategory ? row.failureCategory.replace(/_/g, " ") : ""}{row.failureCategory && row.error ? " · " : ""}{row.error || ""}</span>
                        )}
                      </td>
                      <td>{row.statusCode === 0 ? "No response" : row.statusCode ?? "Not recorded"}</td>
                      <td>{formatMs(row.latencyMs)}</td>
                      <td>{formatMs(row.ttfbMs)}</td>
                      {phaseColumns.map(([key]) => <td key={key}>{formatMs(row[key])}</td>)}
                      <td>{formatBytes(row.responseSizeBytes)}</td>
                      <td>{displayDate(row.completedAt || row.startedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <EvidenceDisclosure
        methodNotes={methodNotes}
        limitations={limitations}
        data={{ metrics, executions: rows, networkCounters: evidence?.tun || null }}
        dataTitle="Raw performance metrics and execution records"
      />
    </div>
  );
}
