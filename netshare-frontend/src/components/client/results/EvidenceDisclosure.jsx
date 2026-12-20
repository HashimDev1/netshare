/**
 * EvidenceDisclosure: one collapsed "Technical evidence" section that holds raw data,
 * method notes and limitations, so disclaimers stop competing with the results.
 *
 * Props:
 *   title        summary text (default "Technical evidence")
 *   data         raw object/array shown through JsonStructuredViewer (optional)
 *   rawText      raw string payload for JsonStructuredViewer (optional)
 *   dataTitle    JsonStructuredViewer title (default "Raw result data")
 *   methodNotes  string or string[] describing how the measurement was taken
 *   limitations  string or string[] of what the measurement does not cover
 *   defaultOpen  start expanded (default false: collapsed)
 *   children     any extra evidence content, rendered last
 *
 * Renders nothing when there is no evidence, notes, limitations or children.
 */
import "./results.css";
import JsonStructuredViewer from "../JsonStructuredViewer";

const toList = (value) => (Array.isArray(value) ? value : value ? [value] : []).filter(Boolean);

function NoteBlock({ heading, items }) {
  if (!items.length) return null;
  return (
    <div>
      <h4 className="ns-res-evidence-heading">{heading}</h4>
      {items.length === 1 ? (
        <p className="ns-res-evidence-text">{items[0]}</p>
      ) : (
        <ul className="ns-res-evidence-list">
          {items.map((item, index) => <li key={index}>{item}</li>)}
        </ul>
      )}
    </div>
  );
}

export default function EvidenceDisclosure({
  title = "Technical evidence",
  data = null,
  rawText = null,
  dataTitle = "Raw result data",
  methodNotes = null,
  limitations = null,
  defaultOpen = false,
  children = null,
}) {
  const notes = toList(methodNotes);
  const limits = toList(limitations);
  const hasData = data !== null && data !== undefined;
  const hasRaw = typeof rawText === "string" && rawText.length > 0;
  if (!hasData && !hasRaw && !notes.length && !limits.length && !children) return null;

  return (
    <details className="ns-res-evidence" open={defaultOpen}>
      <summary>{title}</summary>
      <div className="ns-res-evidence-body">
        <NoteBlock heading="How this was measured" items={notes} />
        <NoteBlock heading="Limitations" items={limits} />
        {(hasData || hasRaw) && (
          <JsonStructuredViewer title={dataTitle} data={hasData ? data : undefined} rawText={hasRaw ? rawText : null} />
        )}
        {children}
      </div>
    </details>
  );
}
