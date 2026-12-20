import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  BookOpen,
  Code2,
  Copy,
  Check,
  Download,
  ExternalLink,
  Eye,
  FileText,
  ImageOff,
  ListTree,
  Search,
  ShieldAlert,
  Sun,
  Moon,
} from "lucide-react";
import {
  extractPublicDocument,
  inspectPreviewHtml,
  publicFetchDownload,
  sanitizeHtmlForPreview,
} from "./publicDataFetchView";
import JsonStructuredViewer from "../../components/client/JsonStructuredViewer";
import { downloadCsv } from "./monitorExport";

function JsonDatasetPreview({ rawText, query, taskId, sourceUrl, executedAt }) {
  const analysis = useMemo(() => {
    let parsed;
    try {
      parsed = JSON.parse(rawText || "");
    } catch {
      return null;
    }
    let rows = null;
    let pathLabel = "root";
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
      rows = parsed;
    } else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v) && v.length > 0 && v.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
          rows = v;
          pathLabel = k;
          break;
        }
      }
    }
    if (!rows || rows.length === 0) return null;

    const fieldSet = new Set();
    for (const row of rows.slice(0, 200)) {
      Object.keys(row).forEach((k) => fieldSet.add(k));
    }
    const fields = [...fieldSet].slice(0, 12);
    const seen = new Set();
    let duplicates = 0;
    let missingCells = 0;
    for (const row of rows) {
      const sig = JSON.stringify(row);
      if (seen.has(sig)) duplicates += 1;
      else seen.add(sig);
      for (const f of fields) {
        const v = row[f];
        if (v === null || v === undefined || v === "") missingCells += 1;
      }
    }
    const totalCells = rows.length * Math.max(1, fields.length);
    const completenessPct = Math.round(((totalCells - missingCells) / Math.max(1, totalCells)) * 100);
    return { rows, pathLabel, fields, duplicates, missingCells, completenessPct };
  }, [rawText]);

  if (!analysis) return null;
  const q = String(query || "").trim().toLowerCase();
  const visible = q
    ? analysis.rows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
    : analysis.rows;

  const formatCell = (val) => {
    if (val === null || val === undefined || val === "") return "—";
    if (typeof val === "object") {
      const s = JSON.stringify(val);
      return s.length > 60 ? `${s.slice(0, 57)}…` : s;
    }
    const s = String(val);
    return s.length > 80 ? `${s.slice(0, 77)}…` : s;
  };

  const handleExportDatasetCsv = () => {
    downloadCsv(
      `netshare-dataset-${taskId || "fetch"}.csv`,
      analysis.fields,
      analysis.rows.map((r) => analysis.fields.map((f) => (typeof r[f] === "object" && r[f] !== null ? JSON.stringify(r[f]) : (r[f] ?? ""))))
    );
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <div className="ns-vis-severity-strip" style={{ alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <span className="ns-vis-sev-pill tone-good"><strong>{analysis.rows.length}</strong> Records ({analysis.pathLabel})</span>
          <span className="ns-vis-sev-pill tone-neutral"><strong>{analysis.fields.length}</strong> Fields</span>
          <span className={`ns-vis-sev-pill tone-${analysis.completenessPct >= 90 ? "good" : "warn"}`}><strong>{analysis.completenessPct}%</strong> Complete</span>
          {analysis.missingCells > 0 && <span className="ns-vis-sev-pill tone-warn"><strong>{analysis.missingCells}</strong> Missing values</span>}
          {analysis.duplicates > 0 && <span className="ns-vis-sev-pill tone-warn"><strong>{analysis.duplicates}</strong> Duplicates</span>}
        </div>
        <button type="button" className="ps-btn-dark" style={{ height: 30, fontSize: 12 }} onClick={handleExportDatasetCsv}>
          <Download size={13} /> Export Dataset CSV
        </button>
      </div>
      {(sourceUrl || executedAt) && (
        <div style={{ fontSize: 11.5, color: "var(--ps-text-muted)", marginBottom: 8 }}>
          {sourceUrl ? <>Source: {sourceUrl}</> : null}
          {sourceUrl && executedAt ? " · " : null}
          {executedAt ? <>Extracted: {executedAt}</> : null}
        </div>
      )}
      <div className="ps-pf-table-wrap" style={{ maxHeight: 380, overflow: "auto" }}>
        <table className="ps-pf-table">
          <thead>
            <tr>
              <th>#</th>
              {analysis.fields.map((f) => <th key={f}>{f}</th>)}
            </tr>
          </thead>
          <tbody>
            {visible.slice(0, 50).map((row, idx) => (
              <tr key={idx}>
                <td>{idx + 1}</td>
                {analysis.fields.map((f) => <td key={f}>{formatCell(row[f])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visible.length > 50 && (
        <p className="ns-vis-note" style={{ marginTop: 6 }}>
          Showing first 50 of {visible.length} matching records. Export CSV to download the full dataset.
        </p>
      )}
    </div>
  );
}

const FONT_SIZES = [
  { key: "sm", label: "S" },
  { key: "md", label: "M" },
  { key: "lg", label: "L" },
  { key: "xl", label: "XL" },
];

const WIDTH_MODES = [
  { key: "narrow", label: "Narrow" },
  { key: "standard", label: "Balanced" },
  { key: "wide", label: "Wide" },
];

const THEME_MODES = [
  { key: "dark", label: "Dark", Icon: Moon },
  { key: "light", label: "Light", Icon: Sun },
  { key: "sepia", label: "Sepia", Icon: BookOpen },
];

function HighlightedText({ text, query }) {
  const value = String(text || "");
  if (!query) return value;
  const lower = value.toLowerCase();
  const qLower = query.toLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < value.length) {
    const idx = lower.indexOf(qLower, cursor);
    if (idx < 0) {
      parts.push(value.slice(cursor));
      break;
    }
    if (idx > cursor) parts.push(value.slice(cursor, idx));
    parts.push(
      <mark key={`${idx}`} className="ps-pf-highlight">
        {value.slice(idx, idx + query.length)}
      </mark>
    );
    cursor = idx + query.length;
  }
  return parts;
}

function InlineRuns({ runs, fallbackText, query }) {
  if (!Array.isArray(runs) || runs.length === 0) {
    return <HighlightedText text={fallbackText} query={query} />;
  }
  return runs.map((run, idx) => {
    const key = `${idx}-${run.kind}`;
    const body = <HighlightedText text={run.text} query={query} />;
    if (run.kind === "strong") return <strong key={key}>{body}</strong>;
    if (run.kind === "em") return <em key={key}>{body}</em>;
    if (run.kind === "code") return <code key={key} className="ps-pf-inline-code">{body}</code>;
    if (run.kind === "link" && run.href) {
      return (
        <a key={key} className="ps-pf-inline-link" href={run.href} target="_blank" rel="noopener noreferrer">
          {body}
        </a>
      );
    }
    return <span key={key}>{body}</span>;
  });
}

function ReaderList({ block, query }) {
  const Tag = block.type === "ol" ? "ol" : "ul";
  const items = Array.isArray(block.items) ? block.items : [];
  return (
    <Tag className="ps-pf-list" start={block.type === "ol" && block.start > 1 ? block.start : undefined}>
      {items.map((item, idx) => (
        <li key={idx}>
          <span>
            <InlineRuns runs={item.runs} fallbackText={item.text} query={query} />
          </span>
          {Array.isArray(item.children) && item.children.map((sub, sIdx) => (
            <ReaderList key={sIdx} block={sub} query={query} />
          ))}
        </li>
      ))}
    </Tag>
  );
}

function ReaderImage({ block }) {
  const [broken, setBroken] = useState(false);
  const isAvatar = /(?:avatar|gravatar|profile[-_]?pic|author[-_]?photo|headshot)/i.test(
    `${block.alt || ""} ${block.caption || ""} ${block.src || ""}`
  );
  if (broken || !block.src) {
    return (
      <figure className="ps-pf-figure is-broken">
        <div className="ps-pf-img-fallback">
          <ImageOff size={18} />
          <div>
            <strong>Image could not be loaded</strong>
            <span>{block.alt || block.caption || block.src}</span>
          </div>
        </div>
      </figure>
    );
  }
  return (
    <figure className={`ps-pf-figure ${isAvatar ? "is-avatar" : ""}`}>
      <img
        src={block.src}
        alt={block.alt || "Article illustration"}
        loading="eager"
        referrerPolicy="no-referrer"
        onLoad={(e) => { if (e.currentTarget.naturalWidth === 0) setBroken(true); }}
        onError={() => setBroken(true)}
      />
      {(block.caption || block.alt) && (
        <figcaption>{block.caption || block.alt}</figcaption>
      )}
    </figure>
  );
}

function ReaderBlock({ block, query }) {
  if (block.type === "h1") {
    return <h2 id={block.anchorId} className="ps-pf-h1"><InlineRuns runs={block.runs} fallbackText={block.text} query={query} /></h2>;
  }
  if (block.type === "h2") {
    return <h3 id={block.anchorId} className="ps-pf-h2"><InlineRuns runs={block.runs} fallbackText={block.text} query={query} /></h3>;
  }
  if (block.type === "h3" || block.type === "h4") {
    return <h4 id={block.anchorId} className="ps-pf-h3"><InlineRuns runs={block.runs} fallbackText={block.text} query={query} /></h4>;
  }
  if (block.type === "blockquote") {
    return (
      <blockquote className="ps-pf-quote" cite={block.cite || undefined}>
        <InlineRuns runs={block.runs} fallbackText={block.text} query={query} />
      </blockquote>
    );
  }
  if (block.type === "pre") {
    return (
      <div className="ps-pf-code-wrap">
        {block.language && <span className="ps-pf-code-lang">{block.language}</span>}
        <pre className="ps-pf-code"><HighlightedText text={block.text} query={query} /></pre>
      </div>
    );
  }
  if (block.type === "ul" || block.type === "ol") {
    return <ReaderList block={block} query={query} />;
  }
  if (block.type === "li") {
    return <div className="ps-pf-li"><span>•</span><span><HighlightedText text={block.text} query={query} /></span></div>;
  }
  if (block.type === "table") {
    return (
      <figure className="ps-pf-table-figure">
        {block.caption && <figcaption className="ps-pf-table-caption">{block.caption}</figcaption>}
        <div className="ps-pf-table-wrap">
          <table className="ps-pf-table">
            {block.headers?.length > 0 && (
              <thead>
                {block.headers.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <th key={cIdx}><InlineRuns runs={cell.runs} fallbackText={cell.text} query={query} /></th>
                    ))}
                  </tr>
                ))}
              </thead>
            )}
            <tbody>
              {(block.rows || []).map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}><InlineRuns runs={cell.runs} fallbackText={cell.text} query={query} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
    );
  }
  if (block.type === "image") {
    return <ReaderImage block={block} />;
  }
  if (block.type === "card") {
    return (
      <article id={block.anchorId} className="ps-pf-post-card">
        <h3 className="ps-pf-post-card-title">
          <a href={block.href} target="_blank" rel="noopener noreferrer">
            <HighlightedText text={block.title} query={query} />
          </a>
        </h3>
        {block.meta && (
          <div className="ps-pf-post-card-meta">
            <HighlightedText text={block.meta} query={query} />
          </div>
        )}
        {block.excerpt && (
          <p className="ps-pf-post-card-excerpt">
            <HighlightedText text={block.excerpt} query={query} />
          </p>
        )}
        <a className="ps-pf-post-card-cta" href={block.href} target="_blank" rel="noopener noreferrer">
          <span>{block.cta || "Read more"}</span> <ExternalLink size={12} />
        </a>
      </article>
    );
  }
  if (block.type === "hr") {
    return <hr className="ps-pf-hr" />;
  }
  return <p className="ps-pf-p"><InlineRuns runs={block.runs} fallbackText={block.text} query={query} /></p>;
}

const val = (item) =>
  item === null || item === undefined || item === ""
    ? "Not measured"
    : String(item);

const formatBytesHuman = (bytes) => {
  if (bytes == null) return "Not measured";
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB (${bytes.toLocaleString()} bytes)`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes.toLocaleString()} bytes)`;
};

export default function PublicFetchViewer({
  task,
  taskId,
  detail,
  publicFetch,
  onError,
}) {
  const isHtml = publicFetch?.mediaType === "text/html";
  const isJson = publicFetch?.mediaType === "application/json";
  const [viewMode, setViewMode] = useState(isHtml ? "reader" : isJson ? "formatted" : "reader");
  const [searchTerm, setSearchTerm] = useState("");
  const [copiedMode, setCopiedMode] = useState("");
  const [readerTheme, setReaderTheme] = useState("light");
  const [fontSize, setFontSize] = useState("md");
  const [readingWidth, setReadingWidth] = useState("standard");
  const [showToc, setShowToc] = useState(false);
  const [loadedPreviewHtml, setLoadedPreviewHtml] = useState("");
  const readerContainerRef = useRef(null);

  const activeMode = useMemo(() => {
    if (isHtml && ["reader", "preview", "source"].includes(viewMode)) return viewMode;
    if (isJson && ["formatted", "source"].includes(viewMode)) return viewMode;
    if (!isHtml && !isJson && ["reader", "source"].includes(viewMode)) return viewMode;
    return isHtml ? "reader" : isJson ? "formatted" : "reader";
  }, [isHtml, isJson, viewMode]);

  const isReady = publicFetch?.state === "ready";
  const pfContent = publicFetch?.content || "";
  const pfContentType = publicFetch?.contentType || "";
  const pfTargetUrl = publicFetch?.finalUrl || task?.targetUrl || "";

  const doc = useMemo(() => {
    if (!isReady) return null;
    return extractPublicDocument(pfContent, pfContentType, pfTargetUrl);
  }, [isReady, pfContent, pfContentType, pfTargetUrl]);

  const previewInspection = useMemo(() => {
    if (!isHtml || activeMode !== "preview" || !isReady) {
      return { renderable: false, sanitizedHtml: "", renderableTextLength: 0 };
    }
    return inspectPreviewHtml(pfContent);
  }, [isHtml, activeMode, isReady, pfContent]);

  const previewHtml = useMemo(() => {
    if (!isHtml || activeMode !== "preview" || !isReady || !previewInspection.renderable) return "";
    return sanitizeHtmlForPreview(pfContent, pfTargetUrl);
  }, [isHtml, activeMode, isReady, pfContent, pfTargetUrl, previewInspection.renderable]);

  const normalizedQuery = searchTerm.trim().toLowerCase();

  const filteredBlocks = useMemo(() => {
    if (!doc || doc.kind !== "html") return [];
    if (!normalizedQuery) return doc.blocks;
    return doc.blocks.filter((b) => b.text.toLowerCase().includes(normalizedQuery));
  }, [doc, normalizedQuery]);

  const filteredTextLines = useMemo(() => {
    if (!doc || doc.kind !== "text") return [];
    if (!normalizedQuery) return doc.paragraphs || doc.lines;
    return (doc.paragraphs || doc.lines).filter((line) =>
      line.toLowerCase().includes(normalizedQuery),
    );
  }, [doc, normalizedQuery]);

  const filteredSource = useMemo(() => {
    if (!isReady) return "";
    if (!normalizedQuery) return pfContent;
    return pfContent
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().includes(normalizedQuery))
      .join("\n");
  }, [isReady, pfContent, normalizedQuery]);

  const handleCopy = async (text, modeKey) => {
    try {
      await navigator.clipboard.writeText(text || "");
      setCopiedMode(modeKey);
      onError?.("");
      window.setTimeout(() => setCopiedMode(""), 1800);
    } catch {
      onError?.("Could not copy response content. Check clipboard permissions.");
    }
  };

  const handleDownload = () => {
    const file = publicFetchDownload(publicFetch.contentType, taskId);
    const url = URL.createObjectURL(new Blob([publicFetch.content], { type: file.mimeType }));
    const link = document.createElement("a");
    link.href = url;
    link.download = file.filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadText = () => {
    if (!doc?.plainText) return;
    const url = URL.createObjectURL(new Blob([doc.plainText], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `netshare-task-${String(taskId || "result")}-reader.txt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadMarkdown = () => {
    const title = doc?.title || publicFetch.finalUrl || "NetShare Collected Document";
    const body = doc?.plainText || publicFetch.content || "";
    const links = Array.isArray(doc?.links) ? doc.links : [];
    const md = [
      `# ${title}`,
      ``,
      `- Source URL: ${publicFetch.finalUrl || task?.targetUrl || ""}`,
      `- Content Type: ${publicFetch.contentType || "unknown"}`,
      `- Captured: ${publicFetch.executedAt || ""}`,
      ``,
      `## Extracted Content`,
      body,
      ...(links.length ? ["", `## Extracted Links (${links.length})`, ...links.map(l => `- [${l.label || l.text || l.url}](${l.url})`)] : []),
    ].join("\n");
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `netshare-task-${String(taskId || "result")}.md`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const scrollToHeading = (anchorId) => {
    const rootEl = readerContainerRef.current;
    if (!rootEl || !anchorId) return;
    const target = rootEl.querySelector(`#${CSS.escape(anchorId)}`);
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <section className="ps-card ps-public-fetch-card" aria-labelledby="public-fetch-title">
      <div className="ps-card-header-clean">
        <div>
          <h2 className="ps-card-title" id="public-fetch-title">
            {isHtml ? "Rendered Page & Blog Content" : isJson ? "Structured JSON Response" : "Public Response Content"}
          </h2>
          <span className="ps-meta-label">
            STORED NODE RESPONSE · UP TO 1 MiB · SANITIZED READER &amp; SOURCE
          </span>
        </div>
        {publicFetch.state === "ready" && (
          <div className="ps-public-fetch-actions">
            {isHtml && doc?.plainText && (
              <button
                type="button"
                className="ps-btn-dark"
                onClick={() => handleCopy(doc.plainText, "reader")}
              >
                {copiedMode === "reader" ? <Check size={14} style={{ color: "#10b981" }} /> : <Copy size={14} />}
                <span>{copiedMode === "reader" ? "Copied text" : "Copy article text"}</span>
              </button>
            )}
            <button
              type="button"
              className="ps-btn-dark"
              onClick={() => handleCopy(publicFetch.content, "raw")}
            >
              {copiedMode === "raw" ? <Check size={14} style={{ color: "#10b981" }} /> : <Copy size={14} />}
              <span>{copiedMode === "raw" ? "Copied raw" : isHtml ? "Copy HTML" : "Copy content"}</span>
            </button>
            <button type="button" className="ps-btn-accent" onClick={handleDownload}>
              <Download size={14} /> <span>{isHtml ? "Download HTML" : "Download"}</span>
            </button>
            {isHtml && doc?.plainText && (
              <button type="button" className="ps-btn-dark" onClick={handleDownloadText}>
                <Download size={14} /> <span>Reader .txt</span>
              </button>
            )}
            <button type="button" className="ps-btn-dark" onClick={handleDownloadMarkdown}>
              <FileText size={14} /> <span>Export .md</span>
            </button>
          </div>
        )}
      </div>

      <details className="ns-report-advanced" style={{ marginTop: 14 }}>
        <summary>Fetch timing &amp; connection metadata</summary>
        <div className="ps-public-fetch-metadata" style={{ marginTop: 10 }}>
          <div><span>HTTP status</span><strong>{val(publicFetch.httpStatus)}</strong></div>
          <div><span>Content type</span><strong>{val(publicFetch.contentType)}</strong></div>
          <div><span>Response size</span><strong>{formatBytesHuman(publicFetch.responseSizeBytes)}</strong></div>
          <div><span>Target region</span><strong>{val(task.targetRegion)}</strong></div>
          <div><span>Node region</span><strong>{val(publicFetch.nodeRegion || detail.nodeRegion || task.assignedNodeId?.region)}</strong></div>
          <div><span>Executed</span><strong>{val(publicFetch.executedAt)}</strong></div>
          <div><span>Time to first byte</span><strong>{publicFetch.ttfbMs == null ? "Not measured" : `${publicFetch.ttfbMs} ms`}</strong></div>
          <div><span>Total response time</span><strong>{publicFetch.totalTimeMs == null ? "Not measured" : `${publicFetch.totalTimeMs} ms`}</strong></div>
          <div className="ps-public-fetch-url"><span>Final URL</span><strong>{val(publicFetch.finalUrl)}</strong></div>
        </div>
      </details>

      {publicFetch.state === "ready" ? (
        <>
          <div className="ps-pf-toolbar">
            <div className="ps-pf-tabs" role="tablist" aria-label="Content presentation mode">
              {isHtml ? (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "reader"}
                    className={`ps-pf-tab ${activeMode === "reader" ? "is-active" : ""}`}
                    onClick={() => setViewMode("reader")}
                  >
                    <BookOpen size={14} /> <span>Reader View</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "preview"}
                    className={`ps-pf-tab ${activeMode === "preview" ? "is-active" : ""}`}
                    onClick={() => setViewMode("preview")}
                  >
                    <Eye size={14} /> <span>Visual Preview</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "source"}
                    className={`ps-pf-tab ${activeMode === "source" ? "is-active" : ""}`}
                    onClick={() => setViewMode("source")}
                  >
                    <Code2 size={14} /> <span>HTML Source</span>
                  </button>
                </>
              ) : isJson ? (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "formatted"}
                    className={`ps-pf-tab ${activeMode === "formatted" ? "is-active" : ""}`}
                    onClick={() => setViewMode("formatted")}
                  >
                    <FileText size={14} /> <span>Formatted JSON</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "source"}
                    className={`ps-pf-tab ${activeMode === "source" ? "is-active" : ""}`}
                    onClick={() => setViewMode("source")}
                  >
                    <Code2 size={14} /> <span>Raw Source</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "reader"}
                    className={`ps-pf-tab ${activeMode === "reader" ? "is-active" : ""}`}
                    onClick={() => setViewMode("reader")}
                  >
                    <BookOpen size={14} /> <span>Readable View</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "source"}
                    className={`ps-pf-tab ${activeMode === "source" ? "is-active" : ""}`}
                    onClick={() => setViewMode("source")}
                  >
                    <Code2 size={14} /> <span>Raw Source</span>
                  </button>
                </>
              )}
            </div>

            {activeMode !== "preview" && (
              <div className="ps-pf-search">
                <Search size={14} />
                <input
                  type="search"
                  placeholder="Filter content by keyword..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  aria-label="Filter fetched response"
                />
              </div>
            )}
          </div>

          {isHtml && activeMode === "reader" && doc && (
            <div className="ps-pf-reader-controls" aria-label="Reader appearance settings">
              <div className="ps-pf-ctrl-group" role="group" aria-label="Reading theme">
                {THEME_MODES.map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    className={`ps-pf-ctrl-btn ${readerTheme === key ? "is-active" : ""}`}
                    onClick={() => setReaderTheme(key)}
                    aria-pressed={readerTheme === key}
                  >
                    <Icon size={13} /> <span>{label}</span>
                  </button>
                ))}
              </div>
              <div className="ps-pf-ctrl-group" role="group" aria-label="Font size">
                {FONT_SIZES.map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    className={`ps-pf-ctrl-btn ${fontSize === key ? "is-active" : ""}`}
                    onClick={() => setFontSize(key)}
                    aria-pressed={fontSize === key}
                  >
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <div className="ps-pf-ctrl-group" role="group" aria-label="Reading width">
                {WIDTH_MODES.map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    className={`ps-pf-ctrl-btn ${readingWidth === key ? "is-active" : ""}`}
                    onClick={() => setReadingWidth(key)}
                    aria-pressed={readingWidth === key}
                  >
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              {doc.toc?.length >= 3 && (
                <button
                  type="button"
                  className={`ps-pf-ctrl-btn ${showToc ? "is-active" : ""}`}
                  onClick={() => setShowToc((prev) => !prev)}
                  aria-expanded={showToc}
                >
                  <ListTree size={13} /> <span>Outline ({doc.toc.length})</span>
                </button>
              )}
            </div>
          )}

          {isHtml && activeMode === "reader" && doc && (
            <div
              ref={readerContainerRef}
              className={`ps-pf-reader is-theme-${readerTheme} is-size-${fontSize} is-width-${readingWidth}`}
            >
              {doc.isLikelyJsShell && (
                <div className="ps-pf-reader-notice" role="status">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>Limited Static HTML Extracted</strong>
                    <p>{doc.shellNotice}</p>
                  </div>
                </div>
              )}

              <header className="ps-pf-article-head">
                <div className="ps-pf-eyebrow">
                  {doc.siteName && <span className="ps-pf-pill">{doc.siteName}</span>}
                  <span>{doc.wordCount.toLocaleString()} words</span>
                  <span>~{doc.readingMinutes} min read</span>
                  <span>{doc.headingCount} headings</span>
                  {doc.tableCount > 0 && <span>{doc.tableCount} tables</span>}
                  {doc.imageCount > 0 && <span>{doc.imageCount} images</span>}
                  <span>{doc.links.length} links</span>
                </div>
                <h1 className="ps-pf-article-title">{doc.title}</h1>
                {doc.description && (
                  <p className="ps-pf-article-deck">{doc.description}</p>
                )}
                {(doc.author || doc.publishedAt) && (
                  <div className="ps-pf-byline">
                    {doc.author && <span>By {doc.author}</span>}
                    {doc.publishedAt && <span>Published: {doc.publishedAt}</span>}
                  </div>
                )}
              </header>

              {showToc && doc.toc?.length > 0 && (
                <nav className="ps-pf-toc" aria-label="Document outline">
                  <strong>Contents</strong>
                  <ul>
                    {doc.toc.map((heading) => (
                      <li key={heading.id} className={`is-${heading.level}`}>
                        <button type="button" onClick={() => scrollToHeading(heading.id)}>
                          {heading.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}

              <article className="ps-pf-prose" aria-label="Cleaned article content">
                {filteredBlocks.length === 0 ? (
                  <p className="ps-pf-empty-filter">
                    {normalizedQuery
                      ? `No sections match "${searchTerm}".`
                      : "No readable article blocks were found in this HTML response. Switch to HTML Source to inspect the raw markup."}
                  </p>
                ) : (
                  filteredBlocks.map((block) => (
                    <ReaderBlock key={block.id} block={block} query={searchTerm.trim()} />
                  ))
                )}
              </article>

              {doc.links.length > 0 && (
                <details className="ps-pf-links-box">
                  <summary>Extracted Page Links ({doc.links.length})</summary>
                  <ul>
                    {doc.links.map((item, idx) => (
                      <li key={`${item.url}-${idx}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <a href={item.url} target="_blank" rel="noopener noreferrer">
                          <ExternalLink size={12} />
                          <span>{item.label}</span>
                          <small>{item.url}</small>
                        </a>
                        <div style={{ display: "flex", gap: 6 }}>
                          <Link
                            to={`/client/submit-task?targetUrl=${encodeURIComponent(item.url)}&serviceType=PUBLIC_DATA_FETCH`}
                            className="ps-pf-btn"
                            style={{ fontSize: 11, textDecoration: "none" }}
                          >
                            Fetch via NetShare
                          </Link>
                          <Link
                            to={`/client/intelligence/new?startUrl=${encodeURIComponent(item.url)}`}
                            className="ps-pf-btn"
                            style={{ fontSize: 11, textDecoration: "none" }}
                          >
                            Open in AI
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {isHtml && activeMode === "preview" && (
            <div className="ps-pf-preview-wrap">
              <div className="ps-pf-preview-bar">
                <span>Sandboxed Visual HTML Preview · Scripts, Frames &amp; Event Handlers Stripped</span>
                <code>{publicFetch.finalUrl}</code>
              </div>
              <div className="ps-pf-preview-disclaimer" role="note">
                <ShieldAlert size={15} />
                <span>
                  Static sandboxed snapshot only (<code>sandbox=""</code>). JavaScript execution, cookies, external scripts, and restricted cross-origin assets are disabled for safety, so layout may differ from a live browser. Use <strong>Reader View</strong> for clean text extraction.
                </span>
              </div>
              {previewInspection.renderable ? (
                <div className="ps-pf-preview-stage">
                  {loadedPreviewHtml !== previewHtml && (
                    <div className="ps-pf-preview-loading" aria-live="polite">
                      Loading sandboxed visual snapshot &amp; static stylesheets…
                    </div>
                  )}
                  <iframe
                    key={previewHtml.length}
                    title="Sanitized fetched page preview"
                    className="ps-pf-preview-frame"
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={previewHtml}
                    onLoad={() => setLoadedPreviewHtml(previewHtml)}
                  />
                </div>
              ) : (
                <div className="ps-pf-preview-fallback" role="status">
                  <strong>Visual Preview Unavailable for This HTML</strong>
                  <p>
                    {doc?.shellNotice ||
                      "The fetched document does not contain renderable static HTML markup after stripping scripts and unsafe tags."}
                  </p>
                  <div className="ps-public-fetch-actions">
                    <button type="button" className="ps-btn-white" onClick={() => setViewMode("reader")}>
                      Open Reader View
                    </button>
                    <button type="button" className="ps-btn-dark" onClick={() => setViewMode("source")}>
                      Inspect HTML Source
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!isHtml && !isJson && activeMode === "reader" && doc && (
            <div className="ps-pf-reader">
              <div className="ps-pf-eyebrow" style={{ marginBottom: 14 }}>
                <span className="ps-pf-pill">TEXT / MARKDOWN</span>
                <span>{doc.wordCount.toLocaleString()} words</span>
                <span>{doc.lines?.length ?? 0} lines</span>
              </div>
              <div className="ps-pf-prose">
                {filteredTextLines.map((para, idx) => (
                  <p key={idx} className="ps-pf-p">{para}</p>
                ))}
              </div>
            </div>
          )}

          {isJson && activeMode === "formatted" && (
            <div style={{ marginTop: 8 }}>
              <JsonDatasetPreview
                rawText={publicFetch.content}
                query={searchTerm}
                taskId={taskId}
                sourceUrl={publicFetch.finalUrl || task?.targetUrl || ""}
                executedAt={publicFetch.executedAt || ""}
              />
              {doc?.kind === "json" && (
                <div className="ps-pf-eyebrow" style={{ marginBottom: 12 }}>
                  <span className="ps-pf-pill">JSON ({doc.rootType})</span>
                  <span>{doc.itemCount} {doc.rootType === "array" ? "items" : "top-level keys"}</span>
                  {doc.previewKeys.length > 0 && (
                    <span>Keys: {doc.previewKeys.join(", ")}</span>
                  )}
                </div>
              )}
              <JsonStructuredViewer
                rawText={publicFetch.content}
                title="Structured JSON View"
                advancedLabel="Advanced Details (Raw JSON Source)"
              />
            </div>
          )}

          {activeMode === "source" && (
            <div>
              <details open>
                <summary style={{ cursor: "pointer", fontSize: 12.5, color: "var(--ps-text-muted)", marginBottom: 8 }}>
                  Advanced Details (Raw Source Text)
                </summary>
                <pre className="ps-public-fetch-content" aria-label="Fetched response text">
                  {filteredSource}
                </pre>
              </details>
            </div>
          )}

        </>
      ) : (
        <div className={`ps-public-fetch-state is-${publicFetch.state}`} role="status">
          <strong>
            {publicFetch.state === "failed"
              ? "Fetch failed"
              : publicFetch.state === "missing"
                ? "No stored response"
                : publicFetch.state === "oversized"
                  ? "Response rejected"
                  : publicFetch.state === "empty"
                    ? "Empty response"
                    : "Response unavailable"}
          </strong>
          <span>{publicFetch.error || "The node did not return a readable response."}</span>
        </div>
      )}
    </section>
  );
}
