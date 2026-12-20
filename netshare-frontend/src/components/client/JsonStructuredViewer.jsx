/**
 * Renders structured JSON objects/arrays as readable cards/key-value tables
 * for commercial client views, moving raw JSON text inside an optional Advanced Details accordion.
 */
function formatValue(val) {
  if (val === null || val === undefined || val === "") return "Not recorded";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (Array.isArray(val)) return `${val.length} item${val.length === 1 ? "" : "s"}`;
  if (typeof val === "object") return `${Object.keys(val).length} field(s)`;
  return String(val);
}

function humanizeKey(key) {
  return String(key || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, c => c.toUpperCase());
}

export default function JsonStructuredViewer({ data, title = "Structured Data", rawText = null, advancedLabel = "Advanced Details (Raw JSON)" }) {
  let parsed = data;
  if (parsed === undefined && typeof rawText === "string") {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  const renderStructuredNode = (node, depth = 0) => {
    if (node === null || node === undefined) {
      return <span style={{ color: "#94a3b8" }}>No value recorded</span>;
    }
    if (Array.isArray(node)) {
      if (node.length === 0) return <span style={{ color: "#94a3b8" }}>Empty list (0 items)</span>;
      const allObjects = node.every(item => item && typeof item === "object" && !Array.isArray(item));
      if (allObjects) {
        const columns = [...new Set(node.slice(0, 20).flatMap(item => Object.keys(item)))].slice(0, 8);
        return (
          <div className="ev-table-scroll">
            {node.length > 50 && (
              <div style={{ fontSize: 12, color: "#94a3b8", padding: "6px 10px" }}>
                Showing first 50 of {node.length} records (open Raw JSON below for complete items).
              </div>
            )}
            <table className="ev-table">
              <thead>
                <tr>{columns.map(col => <th key={col}>{humanizeKey(col)}</th>)}</tr>
              </thead>
              <tbody>
                {node.slice(0, 50).map((row, idx) => (
                  <tr key={idx}>
                    {columns.map(col => <td key={col} style={{ wordBreak: "break-word" }}>{formatValue(row[col])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      return (
        <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
          {node.slice(0, 50).map((item, idx) => (
            <li key={idx} style={{ fontSize: 13 }}>{typeof item === "object" ? renderStructuredNode(item, depth + 1) : formatValue(item)}</li>
          ))}
        </ul>
      );
    }

    if (typeof node === "object") {
      const entries = Object.entries(node).filter(([, v]) => v !== undefined);
      if (entries.length === 0) return <span style={{ color: "#94a3b8" }}>No structured fields</span>;
      const scalars = entries.filter(([, v]) => v === null || typeof v !== "object");
      const nested = entries.filter(([, v]) => v !== null && typeof v === "object");
      return (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, minWidth: 0 }}>
          {scalars.length > 0 && (
            <div className="ev-table-scroll">
              <table className="ev-table">
                <tbody>
                  {scalars.map(([k, v]) => (
                    <tr key={k}>
                      <th style={{ width: "32%" }}>{humanizeKey(k)}</th>
                      <td style={{ wordBreak: "break-word" }}>{formatValue(v)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {depth < 2 && nested.map(([k, v]) => (
            <div key={k} style={{ background: "rgba(15, 23, 42, 0.45)", border: "1px solid rgba(148, 163, 184, 0.16)", borderRadius: 10, padding: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#7dd3fc", marginBottom: 6, textTransform: "uppercase" }}>{humanizeKey(k)}</div>
              {renderStructuredNode(v, depth + 1)}
            </div>
          ))}
        </div>
      );
    }

    return <span style={{ fontSize: 13.5, wordBreak: "break-word" }}>{String(node)}</span>;
  };

  const fallbackRaw = rawText || (parsed !== undefined ? JSON.stringify(parsed, null, 2) : "");

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12, minWidth: 0 }}>
      {title && <strong style={{ fontSize: 13.5, color: "#e2e8f0" }}>{title}</strong>}
      {parsed !== null && parsed !== undefined ? renderStructuredNode(parsed) : (
        <div className="ps-public-fetch-state" style={{ padding: 10, borderRadius: 8, background: "rgba(15,23,42,0.5)", fontSize: 13, color: "#94a3b8" }}>
          Payload is not valid JSON; expand Advanced Details below to view raw response.
        </div>
      )}
      {fallbackRaw && (
        <details style={{ marginTop: 4 }}>
          <summary style={{ cursor: "pointer", fontSize: 12.5, color: "#94a3b8" }}>{advancedLabel}</summary>
          <pre className="ps-public-fetch-content" style={{ marginTop: 8, overflowX: "auto", padding: 10, borderRadius: 8, background: "#090d16", color: "#e2e8f0", fontSize: 12 }}>{fallbackRaw}</pre>
        </details>
      )}
    </div>
  );
}
