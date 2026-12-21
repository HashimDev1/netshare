import { useState } from "react";
import { compareWithOwn, monthlyDifference } from "./changeReviewView";

const KEY = "netshare_price_numbers";
const readAll = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

/** Turns a new price into the client's own money. Their number never leaves the browser. */
export default function PriceMeaning({ prices, monitorId, goal }) {
  const [picked, setPicked] = useState(0);
  const [saved, setSaved] = useState(readAll);
  const price = prices[picked];
  const mine = saved[monitorId] || {};
  const selling = mine.selling ?? goal === "competitor_pricing";
  const item = price.item || "this price";
  const field = `${selling ? "own" : "times"}:${item}`;
  const value = mine[field] || "";
  const result = (selling ? compareWithOwn : monthlyDifference)(price, value);
  const save = (change) => {
    const all = { ...saved, [monitorId]: { ...mine, ...change } };
    setSaved(all);
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* The number then lasts until the page is closed. */ }
  };
  return (
    <section className="ny-do cr-meaning">
      <h2>What it means for you</h2>
      {result && <p className="cr-result" role="status"><strong>{result.result}</strong><span>{result.note}</span></p>}
      <div className="cr-fields">
        {prices.length > 1 && (
          <label>Price
            <select value={picked} onChange={(event) => setPicked(Number(event.target.value))}>
              {prices.map((entry, index) => <option key={index} value={index}>{entry.item || `${entry.fromText} to ${entry.toText}`}</option>)}
            </select>
          </label>
        )}
        <label>{selling ? "Your own price" : "Times you pay it each month"}
          <input type="text" inputMode="decimal" autoComplete="off" placeholder={selling ? "For example 27" : "For example 120"} value={value} onChange={(event) => save({ [field]: event.target.value })} />
        </label>
      </div>
      <p className="ny-aside"><span>Your number stays in this browser.</span><button type="button" onClick={() => save({ selling: !selling })}>{selling ? "I pay this price myself" : "I sell this too"}</button></p>
    </section>
  );
}
