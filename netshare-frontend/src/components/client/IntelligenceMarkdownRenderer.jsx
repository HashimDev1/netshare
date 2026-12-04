import { useMemo, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { parseInlineTokens, parseMarkdownBlocks } from "../../pages/client/intelligenceMarkdown";

function InlineSegments({ text }) {
  const tokens = useMemo(() => parseInlineTokens(text), [text]);
  return (
    <>
      {tokens.map((t, idx) => {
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
        if (t.type === "bold") return <strong key={idx}>{t.value}</strong>;
        if (t.type === "italic") return <em key={idx}>{t.value}</em>;
        if (t.type === "code") return <code key={idx} className="ns-ai-inline-code">{t.value}</code>;
        return <span key={idx}>{t.value}</span>;
      })}
    </>
  );
}

function CodeBlock({ lang, code }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="ns-ai-code-wrap">
      <div className="ns-ai-code-bar">
        <span>{lang || "text"}</span>
        <button type="button" className="ns-ai-code-copy" onClick={handleCopy}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="ns-ai-code-pre"><code>{code}</code></pre>
    </div>
  );
}

export function ChartSpecCard({ chart }) {
  if (!chart || !Array.isArray(chart.items) || chart.items.length === 0) return null;
  const maxVal = Math.max(1, ...chart.items.map((x) => Math.abs(Number(x.value || 0))));
  return (
    <div className="ns-ai-chart-card">
      <div className="ns-ai-chart-head">
        <strong>{chart.title || "Comparison Chart"}</strong>
        {chart.unit && <span className="ns-ai-chip">{chart.unit}</span>}
      </div>
      <div className="ns-ai-chart-bars">
        {chart.items.map((item, idx) => {
          const val = Number(item.value || 0);
          const pct = Math.max(6, Math.min(100, Math.round((Math.abs(val) / maxVal) * 100)));
          return (
            <div key={idx} className="ns-ai-bar-row">
              <div className="ns-ai-bar-label" title={item.label}>
                <span>{item.label}</span>
                <span className="ns-ai-bar-val">{val.toLocaleString()}{chart.unit ? ` ${chart.unit}` : ""}</span>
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
}

export default function IntelligenceMarkdownRenderer({ content }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return (
    <div className="ns-ai-md">
      {blocks.map((block, idx) => {
        if (block.type === "heading") {
          const Tag = block.level === 1 ? "h2" : block.level === 2 ? "h3" : "h4";
          return <Tag key={idx} className="ns-ai-md-h"><InlineSegments text={block.text} /></Tag>;
        }
        if (block.type === "paragraph") {
          return <p key={idx} className="ns-ai-md-p"><InlineSegments text={block.text} /></p>;
        }
        if (block.type === "blockquote") {
          return <blockquote key={idx} className="ns-ai-md-quote"><InlineSegments text={block.text} /></blockquote>;
        }
        if (block.type === "code") {
          return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
        }
        if (block.type === "ul") {
          return (
            <ul key={idx} className="ns-ai-md-list">
              {block.items.map((it, j) => <li key={j}><InlineSegments text={it} /></li>)}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={idx} className="ns-ai-md-list">
              {block.items.map((it, j) => <li key={j}><InlineSegments text={it} /></li>)}
            </ol>
          );
        }
        if (block.type === "table") {
          return (
            <div key={idx} className="ns-ai-md-table-wrap">
              <table className="ns-ai-md-table">
                <thead>
                  <tr>
                    {block.headers.map((h, j) => <th key={j}><InlineSegments text={h} /></th>)}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {block.headers.map((_, cIdx) => (
                        <td key={cIdx}><InlineSegments text={row[cIdx] ?? ""} /></td>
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
}
