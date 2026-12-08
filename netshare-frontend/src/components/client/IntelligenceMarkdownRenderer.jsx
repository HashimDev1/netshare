import { memo, useMemo, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { parseInlineTokens, parseMarkdownBlocks } from "../../pages/client/intelligenceMarkdown";

const InlineSegments = memo(function InlineSegments({ text, onCitationClick }) {
  const tokens = useMemo(() => parseInlineTokens(text), [text]);
  return (
    <>
      {tokens.map((t, idx) => {
        if (t.type === "image") {
          return (
            <img
              key={idx}
              src={t.url}
              alt={t.alt}
              loading="lazy"
              referrerPolicy="no-referrer"
              style={{ maxWidth: "100%", borderRadius: 8, margin: "6px 0", display: "block" }}
            />
          );
        }
        if (t.type === "link") {
          return (
            <a
              key={idx}
              href={t.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ns-ai-md-link"
            >
              {t.label}
              <ExternalLink size={11} style={{ marginLeft: 3, verticalAlign: "middle" }} />
            </a>
          );
        }
        if (t.type === "citation") {
          return onCitationClick ? (
            <button
              key={idx}
              type="button"
              className="ns-ai-citation-pill"
              style={{ margin: "0 2px", padding: "1px 6px", fontSize: "0.72rem", cursor: "pointer" }}
              onClick={() => onCitationClick(t.ref)}
              title={`Inspect source reference ${t.ref}`}
            >
              [{t.ref}]
            </button>
          ) : (
            <span key={idx} className="ns-ai-chip" style={{ fontSize: "0.72rem", margin: "0 2px" }}>[{t.ref}]</span>
          );
        }
        if (t.type === "strike") return <del key={idx}>{t.value}</del>;
        if (t.type === "bold") return <strong key={idx}>{t.value}</strong>;
        if (t.type === "italic") return <em key={idx}>{t.value}</em>;
        if (t.type === "code") return <code key={idx} className="ns-ai-inline-code">{t.value}</code>;
        return <span key={idx}>{t.value}</span>;
      })}
    </>
  );
});

const CodeBlock = memo(function CodeBlock({ lang, code }) {
  const [copied, setCopied] = useState(false);
  const lineCount = String(code || "").split("\n").length;
  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const blockContent = <pre className="ns-ai-code-pre"><code>{code}</code></pre>;
  return (
    <div className="ns-ai-code-wrap">
      <div className="ns-ai-code-bar">
        <span>{lang || "text"} ({lineCount} lines)</span>
        <button type="button" className="ns-ai-code-copy" onClick={handleCopy}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {lineCount > 35 ? (
        <details>
          <summary style={{ cursor: "pointer", padding: "6px 10px", fontSize: "0.78rem", color: "#94a3b8" }}>
            Expand code block ({lineCount} lines)
          </summary>
          {blockContent}
        </details>
      ) : (
        blockContent
      )}
    </div>
  );
});

export const ChartSpecCard = memo(function ChartSpecCard({ chart, spec }) {
  const activeChart = chart || spec;
  if (!activeChart || !Array.isArray(activeChart.items) || activeChart.items.length === 0) return null;
  const maxVal = Math.max(1, ...activeChart.items.map((x) => Math.abs(Number(x.value || 0))));
  return (
    <div className="ns-ai-chart-card">
      <div className="ns-ai-chart-head">
        <strong>{activeChart.title || "Comparison Chart"}</strong>
        {activeChart.unit && <span className="ns-ai-chip">{activeChart.unit}</span>}
      </div>
      <div className="ns-ai-chart-bars">
        {activeChart.items.map((item, idx) => {
          const val = Number(item.value || 0);
          const pct = Math.max(6, Math.min(100, Math.round((Math.abs(val) / maxVal) * 100)));
          return (
            <div key={idx} className="ns-ai-bar-row">
              <div className="ns-ai-bar-label" title={item.label}>
                <span>{item.label}</span>
                <span className="ns-ai-bar-val">{val.toLocaleString()}{activeChart.unit ? ` ${activeChart.unit}` : ""}</span>
              </div>
              <div className="ns-ai-bar-track">
                <div className="ns-ai-bar-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

const IntelligenceMarkdownRenderer = memo(function IntelligenceMarkdownRenderer({ content, onCitationClick = null }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return (
    <div className="ns-ai-md">
      {blocks.map((block, idx) => {
        if (block.type === "heading") {
          const Tag = block.level === 1 ? "h2" : block.level === 2 ? "h3" : "h4";
          return <Tag key={idx} className="ns-ai-md-h"><InlineSegments text={block.text} onCitationClick={onCitationClick} /></Tag>;
        }
        if (block.type === "paragraph") {
          return <p key={idx} className="ns-ai-md-p"><InlineSegments text={block.text} onCitationClick={onCitationClick} /></p>;
        }
        if (block.type === "hr") {
          return <hr key={idx} style={{ border: "none", borderTop: "1px solid var(--ns-border)", margin: "10px 0" }} />;
        }
        if (block.type === "blockquote") {
          return <blockquote key={idx} className="ns-ai-md-quote"><InlineSegments text={block.text} onCitationClick={onCitationClick} /></blockquote>;
        }
        if (block.type === "code") {
          return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
        }
        if (block.type === "ul") {
          const rows = Array.isArray(block.structuredItems) && block.structuredItems.length
            ? block.structuredItems
            : (block.items || []).map(it => ({ text: it, checked: null, children: [] }));
          return (
            <ul key={idx} className="ns-ai-md-list">
              {rows.map((it, j) => (
                <li key={j}>
                  {it.checked !== null && (
                    <input type="checkbox" readOnly checked={it.checked} aria-label="Task status" style={{ marginRight: 6 }} />
                  )}
                  <InlineSegments text={it.text} onCitationClick={onCitationClick} />
                  {Array.isArray(it.children) && it.children.length > 0 && (
                    <ul className="ns-ai-md-list" style={{ marginTop: 4 }}>
                      {it.children.map((ch, k) => (
                        <li key={k}>
                          {ch.checked !== null && (
                            <input type="checkbox" readOnly checked={ch.checked} aria-label="Subtask status" style={{ marginRight: 6 }} />
                          )}
                          <InlineSegments text={ch.text} onCitationClick={onCitationClick} />
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={idx} className="ns-ai-md-list">
              {block.items.map((it, j) => <li key={j}><InlineSegments text={it} onCitationClick={onCitationClick} /></li>)}
            </ol>
          );
        }
        if (block.type === "table") {
          return (
            <div key={idx} className="ns-ai-md-table-wrap">
              <table className="ns-ai-md-table">
                <thead>
                  <tr>
                    {block.headers.map((h, j) => <th key={j}><InlineSegments text={h} onCitationClick={onCitationClick} /></th>)}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {block.headers.map((_, cIdx) => (
                        <td key={cIdx}><InlineSegments text={row[cIdx] ?? ""} onCitationClick={onCitationClick} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
});

export default IntelligenceMarkdownRenderer;
