/**
 * SignatureStage: the one-screen result layout. Everything a client needs first is visible at 1280x800:
 * title, signature visual, one-line verdict and finding pills. The rest belongs in DetailsDrawer.
 *
 * Props:
 *   eyebrow   service · target · where it ran (string, or an array that is joined with " · ")
 *   title     page heading
 *   actions   the existing action row (PDF, CSV, Re-run, Ask AI) plus DetailsButton
 *   visual    the signature visual (left; first on narrow screens after the title)
 *   verdict   { seal?, lead, sub? }: lead is one plain sentence
 *   side      extra node under the verdict (gauges, ladder, ring...)
 *   pills     array of { tone, label, drawerSection? | onClick? }
 *   footnote  scope note (string or node)
 *
 * Images inside `visual` should respect the CSS variable --ns-sig-visual-max (PhoneFrame, BrowserFrame and
 * BeforeAfterSlider do), which is what keeps the first screen free of scrolling.
 */
import "./signature.css";
import FindingPill from "./FindingPill";

export default function SignatureStage({ eyebrow = null, title, actions = null, visual = null, verdict = null, side = null, pills = [], footnote = null }) {
  const eyebrowText = Array.isArray(eyebrow) ? eyebrow.filter(Boolean).join(" · ") : eyebrow;
  const pillList = (Array.isArray(pills) ? pills : []).filter((pill) => pill?.label);
  return (
    <article className="ns-sig-stage">
      <header className="ns-sig-head">
        <div className="ns-sig-head-text">
          {eyebrowText && <p className="ns-sig-eyebrow">{eyebrowText}</p>}
          <h1 className="ns-sig-title">{title}</h1>
        </div>
        {actions && <div className="ns-sig-actions">{actions}</div>}
      </header>
      <div className={`ns-sig-grid${visual ? "" : " has-no-visual"}`}>
        {visual && <div className="ns-sig-visual">{visual}</div>}
        <div className="ns-sig-side">
          {verdict?.lead && (
            <section className="ns-sig-verdict" aria-label="Verdict">
              {verdict.seal}
              <div className="ns-sig-verdict-text">
                <h2 className="ns-sig-lead">{verdict.lead}</h2>
                {verdict.sub && <p className="ns-sig-sub">{verdict.sub}</p>}
              </div>
            </section>
          )}
          {side && <div className="ns-sig-side-extra">{side}</div>}
          {pillList.length > 0 && (
            <ul className="ns-sig-pills" aria-label="Findings">
              {pillList.map((pill, index) => <li key={pill.id ?? `${index}-${pill.label}`}><FindingPill {...pill} /></li>)}
            </ul>
          )}
        </div>
      </div>
      {footnote && <p className="ns-sig-footnote">{footnote}</p>}
    </article>
  );
}
