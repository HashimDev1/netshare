/**
 * ResultVerdict: the banner at the top of a result, stating the conclusion first.
 *
 * Props:
 *   tone         'good' | 'warn' | 'bad' | 'neutral' (default 'neutral'); sets the accent
 *                colour from results/tones.js
 *   headline     short verdict, e.g. "Reachable and fast" or "3 accessibility problems found"
 *   explanation  one sentence explaining the verdict (optional)
 *   score        optional props object for ScoreBadge shown on the left, e.g.
 *                { value: 'B', label: 'Grade' } or { value: 82, label: 'Score' }.
 *                The badge colours itself from its own value (not the verdict tone).
 *                Without it, a tone icon is shown instead.
 *   grade        optional short grade shown as a small badge before the headline (e.g. 'B')
 *   chips        optional array of short context strings (region, device, date) shown as chips
 *   as           heading element for the headline (default 'h2')
 *   children     optional extra content under the explanation (e.g. context chips)
 *
 * Callers must build headline/explanation from values in the API response only.
 */
import "./results.css";
import ScoreBadge from "./ScoreBadge";
import ToneIcon from "./ToneIcon";
import { normalizeTone, toneStyle } from "./tones";

export default function ResultVerdict({
  tone = "neutral", headline, explanation = null, score = null, grade = null, chips = null, as: Heading = "h2", children = null,
}) {
  const chipList = (Array.isArray(chips) ? chips : []).filter(Boolean);
  const safeTone = normalizeTone(tone);
  if (!headline) return null;
  return (
    <section className="ns-res-verdict" style={toneStyle(safeTone, 8)} aria-label="Result verdict">
      {score ? (
        <ScoreBadge size="md" {...score} />
      ) : (
        <span className="ns-res-verdict-icon">
          <ToneIcon tone={safeTone} size={22} />
        </span>
      )}
      <div className="ns-res-verdict-body">
        <Heading className="ns-res-verdict-headline">
          {grade && <span className="ns-res-verdict-grade">{grade}</span>}
          {headline}
        </Heading>
        {explanation && <p className="ns-res-verdict-explanation">{explanation}</p>}
        {chipList.length > 0 && (
          <ul className="ns-res-chips">{chipList.map((chip) => <li key={chip} className="ns-res-tag">{chip}</li>)}</ul>
        )}
        {children}
      </div>
    </section>
  );
}
