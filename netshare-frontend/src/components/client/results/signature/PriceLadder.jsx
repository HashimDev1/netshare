/**
 * PriceLadder: sellers on a vertical ladder, highest price on top. The space between rungs follows the
 * price difference, with a minimum so that close prices stay readable.
 *
 * Props:
 *   items        array of { id, label, value, isYou?, isCheapest?, note? }; note e.g. "Out of stock"
 *   formatValue  (value) => string, e.g. a price with its currency
 *   title        heading
 *   youLabel     tag for isYou (default "You")
 *   height       preferred height of the price range in px (default 200)
 *
 * All values must be in one currency. Items without a price are listed below the ladder.
 */
import "./signature.css";
import { toneStyle } from "../tones";
import { ladderPositions } from "./signatureMath";

const RUNG_HEIGHT = 44;

const toneOf = (item) => {
  if (item.isCheapest) return "good";
  return item.isYou ? "warn" : "neutral";
};

export default function PriceLadder({ items = [], formatValue = (value) => String(value), title = null, youLabel = "You", height = 200 }) {
  const { rungs, missing, height: used } = ladderPositions(items, { height, minGap: RUNG_HEIGHT + 4 });
  return (
    <section className="ns-sig-ladder" aria-label={title || "Prices from highest to lowest"}>
      {title && <h3 className="ns-sig-heading">{title}</h3>}
      {rungs.length === 0 ? (
        <p className="ns-sig-note">No prices were recorded yet.</p>
      ) : (
        <ol style={{ height: used + RUNG_HEIGHT }}>
          {rungs.map((item, index) => (
            <li key={item.id ?? index} className={item.isYou ? "is-you" : undefined} style={{ ...toneStyle(toneOf(item)), top: item.offset }}>
              <span className="ns-sig-dot" aria-hidden="true" />
              <span className="ns-sig-ladder-name">
                {item.label}
                {item.isYou && <em>{youLabel}</em>}
                {item.isCheapest && <em>Cheapest</em>}
                {item.note && <small>{item.note}</small>}
              </span>
              <strong>{formatValue(item.value)}</strong>
            </li>
          ))}
        </ol>
      )}
      {missing.length > 0 && rungs.length > 0 && (
        <p className="ns-sig-note">No price recorded: {missing.map((item) => item.label).filter(Boolean).join(", ")}.</p>
      )}
    </section>
  );
}
