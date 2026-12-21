import { useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy } from "lucide-react";
import {
  computeDiffStats,
  formatUnifiedDiffText,
  splitKeywordHighlights,
} from "../../contentChangeMonitorView";

function HighlightedText({ text, keywords }) {
  const parts = splitKeywordHighlights(text, keywords);
  return parts.map((part, idx) =>
    part.matched ? (
      <mark key={idx} className="rp-content-mark">{part.text}</mark>
    ) : (
      <span key={idx}>{part.text}</span>
    )
  );
}

/** Unchanged neighbour line, so an edit can be found on the page. */
function ContextLine({ text }) {
  return (
    <div className="rp-content-diff-c">
      <span className="rp-content-diff-prefix" aria-hidden="true"> </span>
      <span>{text}</span>
    </div>
  );
}

const shownBefore = (hunks, idx) => {
  const previous = hunks[idx - 1];
  return Boolean(previous) && [previous.after, previous.contextAfter].includes(hunks[idx].contextBefore);
};

/**
 * Text-only diff viewer for Content Change Monitoring (no screenshots stored).
 * Supports Unified / Side-by-side toggle, Previous / Next navigation, safe
 * regex-escaped keyword highlights, and Copy diff.
 */
export default function ContentDiffViewer({ diffHunks = [], matchedKeywords = [], onCopy = null }) {
  const hunks = Array.isArray(diffHunks) ? diffHunks : [];
  const [mode, setMode] = useState("unified");
  const [activeIndex, setActiveIndex] = useState(0);
  const [copied, setCopied] = useState(false);

  if (!hunks.length) {
    return (
      <p className="ns-res-empty" style={{ margin: 0 }}>
        No line-level text differences were recorded for this change.
      </p>
    );
  }

  const safeIndex = Math.min(Math.max(0, activeIndex), hunks.length - 1);
  const stats = computeDiffStats(hunks);

  const handleStep = (delta) => {
    const next = (safeIndex + delta + hunks.length) % hunks.length;
    setActiveIndex(next);
    const el = document.getElementById(`rp-content-hunk-${next}`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const handleCopyDiff = async () => {
    const text = formatUnifiedDiffText(hunks);
    if (!text) return;
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    if (typeof onCopy === "function") onCopy(text);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="rp-content-diff-wrap">
      <div className="rp-content-diff-bar">
        <div className="rp-content-diff-stats">
          <strong>What changed</strong>
          <span>+{stats.addedLines} / −{stats.removedLines} lines · {hunks.length} change{hunks.length === 1 ? "" : "s"}</span>
        </div>
        <div className="rp-content-diff-controls">
          <div className="rp-content-mode-group" role="group" aria-label="Diff view mode">
            <button
              type="button"
              aria-pressed={mode === "unified"}
              className={`rp-content-mode-btn ${mode === "unified" ? "is-active" : ""}`}
              onClick={() => setMode("unified")}
            >
              Unified
            </button>
            <button
              type="button"
              aria-pressed={mode === "side"}
              className={`rp-content-mode-btn ${mode === "side" ? "is-active" : ""}`}
              onClick={() => setMode("side")}
            >
              Side by side
            </button>
          </div>
          {hunks.length > 1 && (
            <>
              <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => handleStep(-1)}>
                <ArrowUp size={13} /> Previous
              </button>
              <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={() => handleStep(1)}>
                <ArrowDown size={13} /> Next change
              </button>
            </>
          )}
          <button type="button" className="ps-btn-dark" style={{ height: 32, fontSize: 12 }} onClick={handleCopyDiff}>
            {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy diff"}
          </button>
        </div>
      </div>

      {mode === "unified" ? (
        <div className="rp-content-diff">
          {hunks.map((hunk, idx) => (
            <div key={idx} id={`rp-content-hunk-${idx}`} className={idx === safeIndex && hunks.length > 1 ? "is-active-hunk" : undefined}>
              <div className="rp-content-diff-h">
                {hunk.section ? `${hunk.section} · change` : "Change"} {idx + 1} of {hunks.length}
              </div>
              {hunk.contextBefore && !shownBefore(hunks, idx) && <ContextLine text={hunk.contextBefore} />}
              {hunk.before && (
                <div className="rp-content-diff-r">
                  <span className="rp-content-diff-prefix" aria-hidden="true">−</span>
                  <span><HighlightedText text={hunk.before} keywords={matchedKeywords} /></span>
                </div>
              )}
              {hunk.after && (
                <div className="rp-content-diff-a">
                  <span className="rp-content-diff-prefix" aria-hidden="true">+</span>
                  <span><HighlightedText text={hunk.after} keywords={matchedKeywords} /></span>
                </div>
              )}
              {hunk.contextAfter && hunk.contextAfter !== hunks[idx + 1]?.after && <ContextLine text={hunk.contextAfter} />}
            </div>
          ))}
        </div>
      ) : (
        <div className="rp-content-sbs">
          {hunks.map((hunk, idx) => (
            <div key={idx} id={`rp-content-hunk-${idx}`} className={`rp-content-sbs-row ${idx === safeIndex && hunks.length > 1 ? "is-active-hunk" : ""}`}>
              <div className="rp-content-sbs-cell is-before">
                <span className="rp-content-sbs-label">Before{hunk.section ? ` · ${hunk.section}` : ""}</span>
                {hunk.before ? (
                  <div className="rp-content-diff-r"><HighlightedText text={hunk.before} keywords={matchedKeywords} /></div>
                ) : (
                  <span className="rp-content-sbs-empty">(Added)</span>
                )}
              </div>
              <div className="rp-content-sbs-cell is-after">
                <span className="rp-content-sbs-label">After{hunk.section ? ` · ${hunk.section}` : ""}</span>
                {hunk.after ? (
                  <div className="rp-content-diff-a"><HighlightedText text={hunk.after} keywords={matchedKeywords} /></div>
                ) : (
                  <span className="rp-content-sbs-empty">(Removed)</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="rp-content-diff-note">
        Text comparison of the two stored page snapshots. Changes in dates, counters, spacing and layout are left out.
      </p>
    </div>
  );
}
