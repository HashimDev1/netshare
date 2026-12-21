import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Check, LoaderCircle, RefreshCw } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { useSocket } from "../../../context/socketState";
import { formatCountdown } from "../live/liveInsights";
import { money, monitorPath, shortUrl } from "../needsYou/decisionView";
import { buyAdvice, describeSelling, earnings, placeText, proofNotice, sellAdvice, shopRows, targetNote, toInput, toMinor, toPercent } from "./priceDecisionView";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "./PriceDecision.css";

const CHECKING = "Checking your page now.";
const timeOf = (value) => new Date(value ?? NaN).getTime();

const addShopPath = (product) => `/client/ecommerce-monitors/new?${new URLSearchParams({ ...(product.projectId ? { projectId: product.projectId } : {}), productGroupName: product.name, targetRegion: product.region })}`;

function Eyebrow({ words, product }) {
  return <p className="ny-eyebrow"><span className="ny-tag">{words.label}</span>{product.name}</p>;
}

function Shops({ data, base, baseText, heading, now }) {
  const { product } = data;
  return (
    <section className="ny-do">
      <h2>All shops</h2>
      <table className="ny-table">
        <thead><tr><th scope="col">Shop</th><th scope="col">{product.delivered ? "With delivery" : "Price"}</th><th scope="col">{heading}</th><th scope="col">Stock</th></tr></thead>
        <tbody>
          {shopRows(data, base, now, baseText).map((shop) => (
            <tr key={shop.monitorId} className={`${shop.isMine ? "is-this" : ""} ${!shop.recent || shop.stock === false ? "pd-out" : ""}`}>
              <th scope="row"><Link to={monitorPath("ecommerce", shop.monitorId)}>{shop.seller}</Link>{shop.isMine && <small>Your shop</small>}</th>
              <td><b>{shop.price == null ? "None" : money(shop.price, product)}</b></td>
              <td>{shop.gapText}</td>
              <td>{shop.stockText}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ny-aside">{product.delivered ? "" : "Delivery cost is not included, because not every shop states it. "}<Link to={addShopPath(product)}>Add another shop</Link></p>
    </section>
  );
}

function Notice({ notice }) {
  return notice && <p className={`ny-notice is-${notice.tone} pd-notice`} role="status">{notice.text}</p>;
}

function Choose({ data, advice, cost, onPick }) {
  const { product } = data;
  const { options, chosen, own, now, floor } = advice;
  const earned = earnings(chosen.price, now, cost, product);
  return (
    <section className="ny-do">
      <h2>Your price from now on</h2>
      <p className="pd-price"><strong>{money(chosen.price, product)}</strong><span>{placeText(chosen.price, advice)}</span></p>
      {earned && <p className="pd-earn">{earned.text}{earned.volume && ` ${earned.volume}`}</p>}
      {chosen.held && <p className="pd-earn">Going lower would break your profit rule.</p>}
      <div className="pd-options" role="radiogroup" aria-label="Your price from now on">
        {options.map((option) => (
          <label key={option.id}>
            <input type="radio" name="pd-option" checked={option.id === chosen.id} onChange={() => onPick(option.id)} />
            <span>{option.name}{option.held && <small>Stops at your lowest price</small>}</span>
            <b>{money(option.price, product)}</b>
          </label>
        ))}
      </div>
      {floor != null && now < floor && <p className="ny-aside">Your price now, {money(now, product)}, is below your lowest price.</p>}
      {own.fee > 0 && <p className="ny-aside">This is the price on your page. Your delivery cost of {money(own.fee, product)} comes on top.</p>}
    </section>
  );
}

function Rules({ data, advice, draft, onDraft, onSave, busy }) {
  const { product, shops, plan } = data;
  const digits = product.fractionDigits;
  const badCost = draft.cost.trim() !== "" && toMinor(draft.cost, digits) == null;
  const badMargin = draft.margin.trim() !== "" && toPercent(draft.margin) == null;
  const saveCost = () => { if (!badCost) onSave({ costMinorUnits: toMinor(draft.cost, digits) }); };
  const saveMargin = () => { if (!badMargin) onSave({ marginPercent: toPercent(draft.margin) }); };
  const enter = (save) => (event) => { if (event.key === "Enter") save(); };
  return (
    <aside className="in-side pd-side" aria-label="Your rules">
      <section>
        <h2>Your rules</h2>
        <label>Your shop
          <select value={plan?.monitorId || ""} disabled={busy} onChange={(event) => onSave({ ownMonitorId: event.target.value || null })}>
            <option value="">None of these</option>
            {shops.map((shop) => <option key={shop.monitorId} value={shop.monitorId}>{shop.seller}</option>)}
          </select>
        </label>
        <label>What one costs you ({product.currency})
          <input type="text" inputMode="decimal" autoComplete="off" value={draft.cost} aria-invalid={badCost} onChange={(event) => onDraft({ cost: event.target.value })} onBlur={saveCost} onKeyDown={enter(saveCost)} />
        </label>
        <label>Lowest profit you accept (%)
          <input type="text" inputMode="decimal" autoComplete="off" value={draft.margin} aria-invalid={badMargin} onChange={(event) => onDraft({ margin: event.target.value })} onBlur={saveMargin} onKeyDown={enter(saveMargin)} />
        </label>
        <small role="status">{badCost ? "Enter the cost as a number, such as 15500." : badMargin ? "Enter a number from 0 to 90."
          : advice.floor != null ? `NetShare never suggests less than ${money(advice.floor, product)}.` : "With your cost, NetShare shows what you earn and never suggests a price below it."}</small>
      </section>
    </aside>
  );
}

function PickShop({ data, busy, onSave }) {
  return (
    <section className="ny-do">
      <div className="pd-pick">
        {data.shops.map((shop) => (
          <button key={shop.monitorId} type="button" disabled={busy} onClick={() => onSave({ ownMonitorId: shop.monitorId })}>
            <span><b>{shop.seller}</b><small>{shortUrl(shop.url)}</small></span>{shop.price != null && <b>{money(shop.price, data.product)}</b>}
          </button>
        ))}
      </div>
      <p className="ny-aside">Your shop isn&apos;t here? <Link to={addShopPath(data.product)}>Add your product page</Link></p>
    </section>
  );
}

/** The scrolling page and its fixed row of actions. */
function Frame({ top, footer, children }) {
  return (
    <>
      <div className="in-scroll">{top}{children}</div>
      {footer && <footer className="ny-actions">{footer}</footer>}
    </>
  );
}

function Selling({ data, now, busy, top, onSave, onPrice, onCheck }) {
  const { product, plan, proof } = data;
  const digits = product.fractionDigits;
  const [draft, setDraft] = useState(() => ({ cost: toInput(plan?.costMinorUnits, digits), margin: plan?.marginPercent == null ? "" : String(plan.marginPercent), strategy: plan?.strategy || null }));
  const cost = toMinor(draft.cost, digits);
  const advice = sellAdvice(data, { cost, marginPercent: toPercent(draft.margin), strategy: draft.strategy });
  const words = describeSelling(data, advice);
  const waiting = proof?.state === "waiting";
  const change = (patch) => setDraft((was) => ({ ...was, ...patch }));
  const pick = (strategy) => { change({ strategy }); onSave({ strategy }); };
  return (
    <Frame top={top} footer={(waiting || advice.chosen) && <SellActions data={data} advice={advice} now={now} busy={busy} onPrice={onPrice} onCheck={onCheck} />}>
      <div className="in-page">
        <article className={`in-main is-${words.tone}`} aria-labelledby="pd-title">
          <Eyebrow words={words} product={product} />
          <h1 id="pd-title">{words.title}</h1>
          <p className="ny-lead">{words.lead}</p>
          <Notice notice={proofNotice(proof, product, now)} />
          {advice.state === "pick" ? <PickShop data={data} busy={busy} onSave={onSave} />
            : waiting ? (
              <section className="ny-do">
                <h2>Your new price</h2>
                <p className="pd-price"><strong>{money(proof.price, product)}</strong><span>Waiting for a check of your page</span></p>
              </section>
            ) : advice.chosen && <Choose data={data} advice={advice} cost={cost} onPick={pick} />}
          {advice.state !== "pick" && <Shops data={data} base={advice.own} heading="Compared with you" now={now} />}
        </article>
        {advice.state !== "pick" && <Rules data={data} advice={advice} draft={draft} onDraft={change} onSave={onSave} busy={busy} />}
      </div>
    </Frame>
  );
}

function Range({ data, advice }) {
  const { range, product } = data;
  if (advice.position == null) return null;
  return (
    <figure className="pd-range">
      <div role="img" aria-label={`${money(advice.best.price - advice.best.fee, product)} now, between ${money(range.low.price, product)} and ${money(range.high.price, product)}`}><i style={{ left: `${advice.position}%` }} /></div>
      <figcaption><span>Lowest {money(range.low.price, product)}</span><span>Highest {money(range.high.price, product)}</span></figcaption>
      {product.delivered && <p className="ny-aside">These prices are without delivery.</p>}
    </figure>
  );
}

function Target({ data, advice, busy, onSave }) {
  const { product, target } = data;
  const [text, setText] = useState(() => toInput(target, product.fractionDigits));
  const wanted = toMinor(text, product.fractionDigits);
  const wrong = text.trim() !== "" && wanted == null;
  const saved = target != null && wanted === target;
  const reached = wanted != null && advice.best && advice.best.price - advice.best.fee <= wanted;
  return (
    <aside className="in-side pd-side" aria-label="Price alert">
      <form onSubmit={(event) => { event.preventDefault(); if (wanted != null) onSave(wanted); }}>
        <h2>Tell me when it is worth it</h2>
        <label>Price I would pay ({product.currency})
          <input type="text" inputMode="decimal" autoComplete="off" value={text} aria-invalid={wrong} onChange={(event) => setText(event.target.value)} />
        </label>
        <small role="status">{wrong ? "Enter the price as a number, such as 17500." : targetNote(wanted, data, advice)}</small>
        <div className="pd-buttons">
          <button type="submit" className="ps-btn-dark" disabled={busy || wanted == null || saved || reached}>{saved ? <><Check size={15} />Alert is on</> : "Alert me at this price"}</button>
          {target != null && <button type="button" className="ps-btn-dark" disabled={busy} onClick={() => { setText(""); onSave(null); }}>Switch off</button>}
        </div>
      </form>
    </aside>
  );
}

function Buying({ data, now, busy, top, onTarget }) {
  const advice = buyAdvice(data, now);
  const open = advice.best && <a className="ps-btn-white" href={advice.best.url} target="_blank" rel="noopener noreferrer">Open {advice.best.seller}<ArrowUpRight size={15} /></a>;
  return (
    <Frame top={top} footer={open}>
      <div className="in-page">
        <article className={`in-main is-${advice.tone}`} aria-labelledby="pd-title">
          <Eyebrow words={advice} product={data.product} />
          <h1 id="pd-title">{advice.title}</h1>
          <p className="ny-lead">{advice.lead}</p>
          <Range data={data} advice={advice} />
          <Shops data={data} base={advice.best} baseText="Best price" heading="Difference" now={now} />
        </article>
        <Target data={data} advice={advice} busy={busy} onSave={onTarget} />
      </div>
    </Frame>
  );
}

function SellActions({ data, advice, now, busy, onPrice, onCheck }) {
  const { product, proof } = data;
  const { own, chosen } = advice;
  if (proof?.state === "waiting") {
    const next = timeOf(own.nextCheckAt) > now ? `Next check in ${formatCountdown(timeOf(own.nextCheckAt) - now)}.` : "";
    return (
      <>
        <p role="status">{own.checking ? <><LoaderCircle className="ny-spin" size={15} />Checking now if buyers see {money(proof.price, product)}</> : own.watching ? `${next} It shows whether buyers see your new price.`.trim() : "Your page is not being checked. Resume its monitor to confirm the price."}</p>
        {own.watching && !own.checking && <button type="button" className="ps-btn-dark" disabled={busy} onClick={onCheck}><RefreshCw size={15} />Check now</button>}
        <button type="button" className="ps-btn-dark" disabled={busy} onClick={() => onPrice(own.price - own.fee, "Your old price is kept.")}>I didn&apos;t change it</button>
      </>
    );
  }
  const keep = chosen.price === advice.now;
  return (
    <>
      <button type="button" className="ps-btn-white" disabled={busy} onClick={() => onPrice(chosen.price, keep ? "Kept. NetShare tells you when a shop moves." : null)}>
        {busy ? <LoaderCircle className="ny-spin" size={15} /> : <Check size={15} />}{keep ? `Keep ${money(chosen.price, product)}` : `I changed it to ${money(chosen.price, product)}`}
      </button>
      {!keep && <p className="pd-hint">Change it in your shop first. NetShare then checks that buyers see it.</p>}
    </>
  );
}

const MODES = [["sell", "I sell this"], ["buy", "I want to buy this"]];

export default function PriceDecision() {
  const { id } = useParams();
  const { socket, isConnected: connected } = useSocket() || {};
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);
  const base = `/ecommerce-monitors/${id}/decision`;

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const res = await axiosInstance.get(base);
      if (mine !== request.current) return;
      setData(res.data);
      setNow(Date.now());
      setError("");
      if (res.data.proof?.state !== "waiting") setMessage((was) => (was === CHECKING ? "" : was));
    } catch (err) {
      if (mine === request.current) setError(err.response?.status === 404 ? "This monitor doesn't exist, or it was deleted." : err.response?.data?.message || "The prices could not be loaded. Check your connection.");
    }
  }, [base]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);
  useEffect(() => {
    if (!socket) return undefined;
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 400); };
    const events = ["monitor:updated", "decisions:updated", "connect"];
    events.forEach((name) => socket.on(name, refresh));
    return () => { clearTimeout(timer); events.forEach((name) => socket.off(name, refresh)); };
  }, [socket, load]);
  const waiting = data?.proof?.state === "waiting";
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), waiting ? 1000 : 30_000);
    const poll = setInterval(() => { if (!document.hidden) void load(); }, waiting ? 10_000 : connected ? 120_000 : 20_000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [waiting, connected, load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  const act = async (work, done) => {
    setBusy(true);
    setMessage("");
    try {
      const { data: next } = await work();
      // An answer that is still on its way is older than this one.
      request.current += 1;
      setData(next);
      setNow(Date.now());
      setMessage(done(next));
    } catch (err) {
      setMessage(err.response?.data?.message || "That didn't work. Try again.");
      void load();
    } finally { setBusy(false); }
  };
  const savePlan = (input) => act(() => axiosInstance.put(`${base}/plan`, input), () => "");
  const saveTarget = (priceMinorUnits) => act(() => axiosInstance.put(`${base}/target`, { priceMinorUnits }),
    () => (priceMinorUnits == null ? "The alert is off." : `NetShare tells you at ${money(priceMinorUnits, data.product)} or less.`));
  const savePrice = (priceMinorUnits, done) => act(() => axiosInstance.post(`${base}/price`, { priceMinorUnits }),
    (next) => done || (next.checkStarted ? CHECKING : "The next check of your page confirms it."));
  const checkNow = () => act(async () => {
    await axiosInstance.post(`/ecommerce-monitors/${data.plan.monitorId}/check-now`);
    return axiosInstance.get(base);
  }, () => CHECKING);

  const asked = params.get("as");
  const mode = ["sell", "buy"].includes(asked) ? asked : data?.plan ? "sell" : "buy";
  const top = (
    <div className="pd-top">
      <Link className="in-back" to={monitorPath("ecommerce", id)}><ArrowLeft size={16} />Price history</Link>
      {data && (
        <div className="pd-mode" role="group" aria-label="What you want to do">
          {MODES.map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setParams({ as: value }, { replace: true })}>{label}</button>)}
        </div>
      )}
    </div>
  );
  return (
    <ClientLayout pageTitle="Price decision" pageSubtitle="E-commerce monitoring" fullBleed>
      <div className="in ny pd">
        <p className="ny-toast" role="status">{message}</p>
        {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
        {!data ? <Frame top={top}>{!error && <p className="ny-lead" role="status">Loading the prices</p>}</Frame>
          : mode === "sell" ? <Selling key="sell" data={data} now={now} busy={busy} top={top} onSave={savePlan} onPrice={savePrice} onCheck={checkNow} />
            : <Buying key="buy" data={data} now={now} busy={busy} top={top} onTarget={saveTarget} />}
      </div>
    </ClientLayout>
  );
}
