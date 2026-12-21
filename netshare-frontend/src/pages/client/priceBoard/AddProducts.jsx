import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Check, LoaderCircle, Search } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { money } from "../needsYou/decisionView";
import { DAYS, freeOffers, planCost, RHYTHMS } from "./priceBoardView";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "./priceBoard.css";

const linksOf = (text) => [...new Set(text.split(/[\s,]+/).map((link) => link.trim()).filter(Boolean).map((link) => (/^https?:\/\//i.test(link) ? link : `https://${link}`)))];
const count = (n, one) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

function Offer({ offer }) {
  if (!offer) return <td className="is-none">Not sold here</td>;
  const price = offer.priceMinorUnits == null ? `${offer.price}` : money(offer.priceMinorUnits, { currency: offer.currency, fractionDigits: 2 });
  return <td className={offer.inStock === false ? "is-out" : undefined}><a href={offer.url} target="_blank" rel="noopener noreferrer">{price}</a><small>{offer.watched ? "Watched already" : offer.inStock === false ? "Sold out" : offer.inStock ? "In stock" : ""}</small></td>;
}

function Results({ found, chosen, onChosen }) {
  const [search, setSearch] = useState("");
  const [shared, setShared] = useState(false);
  const { shops, products } = found;
  const read = shops.map((shop, index) => ({ ...shop, index })).filter((shop) => !shop.error);
  const severalShops = products.filter((product) => product.offers.length + product.alsoWatchedAt.length > 1).length;
  const query = search.trim().toLowerCase();
  const shown = products.filter((product) => (!shared || product.offers.length + product.alsoWatchedAt.length > 1) && (!query || product.name.toLowerCase().includes(query)));
  const free = shown.filter((product) => product.offers.some((offer) => !offer.watched));
  const all = free.length > 0 && free.every((product) => chosen.has(product.id));
  const toggle = (ids, on) => { const next = new Set(chosen); ids.forEach((id) => (on ? next.add(id) : next.delete(id))); onChosen(next); };
  return (
    <section className="ap-found" aria-labelledby="ap-found">
      <h2 id="ap-found">{count(products.length, "product")} found</h2>
      <ul className="ap-shops">{shops.map((shop) => <li key={shop.url} className={shop.error ? "is-bad" : "is-good"}><b>{shop.name}</b>{shop.error || `${count(shop.count, "product")} on ${count(shop.pages, "page")}${shop.more ? ". There are more pages." : ""}`}</li>)}</ul>
      <div className="pb-tools">
        <label className="pb-search"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Find in this list" aria-label="Find in this list" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        {severalShops > 0 && <div className="pb-filters" role="group" aria-label="Show"><button type="button" aria-pressed={!shared} onClick={() => setShared(false)}>All<span>{products.length}</span></button><button type="button" aria-pressed={shared} onClick={() => setShared(true)}>At several shops<span>{severalShops}</span></button></div>}
      </div>
      <div className="ap-table">
        <table>
          <thead><tr><th scope="col"><label><input type="checkbox" checked={all} disabled={!free.length} onChange={() => toggle(free.map((product) => product.id), !all)} />Product</label></th>{read.map((shop) => <th scope="col" key={shop.index}>{shop.name}</th>)}</tr></thead>
          <tbody>
            {shown.map((product) => {
              const open = product.offers.some((offer) => !offer.watched);
              return (
                <tr key={product.id} className={chosen.has(product.id) ? "is-chosen" : undefined}>
                  <th scope="row"><label><input type="checkbox" checked={chosen.has(product.id)} disabled={!open} onChange={(event) => toggle([product.id], event.target.checked)} /><span>{product.name}{product.alsoWatchedAt.length > 0 && <small>You also watch it at {product.alsoWatchedAt.slice(0, 3).join(", ")}</small>}</span></label></th>
                  {read.map((shop) => <Offer key={shop.index} offer={product.offers.find((offer) => offer.shop === shop.index)} />)}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && <p className="pb-empty">Nothing matches.</p>}
      </div>
    </section>
  );
}

export default function AddProducts() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [text, setText] = useState(() => params.get("url") || "");
  const [maxPages, setMaxPages] = useState(3);
  const [found, setFound] = useState(null);
  const [chosen, setChosen] = useState(new Set());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [rhythmId, setRhythmId] = useState("24h");
  const [days, setDays] = useState(7);
  const [balance, setBalance] = useState(null);
  const [seconds, setSeconds] = useState(0);
  const [requestKey, setRequestKey] = useState("");

  useEffect(() => { axiosInstance.get("/wallet").then((res) => setBalance(res.data?.wallet?.balance ?? null), () => {}); }, []);
  useEffect(() => {
    if (busy !== "scan") return undefined;
    const timer = setInterval(() => setSeconds((was) => was + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const links = linksOf(text);
  const scan = async (event) => {
    event.preventDefault();
    setBusy("scan"); setError(""); setSeconds(0); setFound(null);
    try {
      const { data } = await axiosInstance.post("/ecommerce-monitors/catalog/scan", { urls: links, maxPages }, { timeout: 90_000 });
      const products = data.products.map((product) => ({ ...product, id: product.offers[0].url }));
      setFound({ ...data, products });
      // Products that several shops sell are the useful ones, so they start chosen.
      setChosen(new Set(products.filter((product) => product.offers.length > 1 && product.offers.some((offer) => !offer.watched)).slice(0, 10).map((product) => product.id)));
      setRequestKey(`catalog-${crypto.randomUUID()}`);
    } catch (err) { setError(err.response?.data?.message || "The pages could not be read. Try again."); }
    setBusy("");
  };

  const picked = useMemo(() => freeOffers((found?.products || []).filter((product) => chosen.has(product.id))), [found, chosen]);
  const rhythm = RHYTHMS.find((entry) => entry.id === rhythmId);
  const cost = planCost({ pages: picked.length, rhythm, days, creditsPerCheck: found?.creditsPerCheck || 0 });
  const tooMany = found && picked.length > found.maxMonitors;
  const tooExpensive = balance != null && cost.credits > balance;
  const start = async () => {
    setBusy("start"); setError("");
    try {
      const title = found.shops.find((shop) => !shop.error)?.title;
      const { data } = await axiosInstance.post("/ecommerce-monitors/catalog/monitors", { items: picked.map(({ url, name }) => ({ url, name })), projectName: title, intervalMinutes: rhythm.minutes, checks: cost.checks }, { headers: { "Idempotency-Key": requestKey }, timeout: 90_000 });
      if (data.created.length) { navigate("/client/ecommerce-monitors"); return; }
      setError(data.failed[0]?.reason || "These pages are watched already.");
    } catch (err) { setError(err.response?.data?.message || "The monitors did not start. Try again."); }
    setBusy("");
  };

  return (
    <ClientLayout pageTitle="Add products" pageSubtitle="E-commerce monitoring" fullBleed>
      <div className="in ny ap">
        <div className="in-scroll">
          <Link className="in-back" to="/client/ecommerce-monitors"><ArrowLeft size={16} />Your products</Link>
          <header className="ap-head"><h1>Which products do you want to watch?</h1><p className="ny-lead">Paste the link of a category page. Add the same category of other shops to compare their prices.</p></header>
          <form className="ap-form" onSubmit={scan}>
            <label htmlFor="ap-links">Category links, one per line, up to 5 shops</label>
            <textarea id="ap-links" className="ps-input" rows={3} placeholder={"https://shop-one.com/earbuds\nhttps://shop-two.com/collections/earbuds"} value={text} onChange={(event) => setText(event.target.value)} />
            <div>
              <label>Read up to<select className="ps-select" value={maxPages} onChange={(event) => setMaxPages(Number(event.target.value))}>{[1, 3, 5, 10].map((value) => <option key={value} value={value}>{count(value, "page")} per shop</option>)}</select></label>
              <button type="submit" className={found ? "ps-btn-dark" : "ps-btn-white"} disabled={!links.length || links.length > 5 || busy !== ""}>{busy === "scan" ? <><LoaderCircle className="ny-spin" size={15} />Reading the pages, {seconds} s</> : <><Search size={15} />{found ? "Search again" : "Find products"}</>}</button>
              <span>Finding products is free. <Link to="/client/ecommerce-monitors/new">Add one product by its own link</Link></span>
            </div>
          </form>
          {error && <p className="ny-error" role="alert">{error}</p>}
          {found && (found.products.length ? <Results found={found} chosen={chosen} onChosen={setChosen} /> : <ul className="ap-shops">{found.shops.map((shop) => <li key={shop.url} className="is-bad"><b>{shop.name}</b>{shop.error}</li>)}</ul>)}
        </div>
        {found?.products.length > 0 && (
          <footer className="ny-actions ap-foot">
            <label>Check<select className="ps-select" value={rhythmId} onChange={(event) => setRhythmId(event.target.value)}>{RHYTHMS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label.toLowerCase()}</option>)}</select></label>
            <label>for<select className="ps-select" value={days} onChange={(event) => setDays(Number(event.target.value))}>{DAYS.filter((value) => value * rhythm.perDay <= 500).map((value) => <option key={value} value={value}>{count(value, "day")}</option>)}</select></label>
            <p className={tooExpensive || tooMany ? "is-warn" : undefined}>{!picked.length ? "Choose at least one product" : tooMany ? `Choose up to ${found.maxMonitors} pages at a time. You chose ${picked.length}.` : <><b>{cost.credits.toLocaleString("en-US")} credits</b> for {count(picked.length, "page")}, {count(cost.checks, "check")} each{tooExpensive ? `. You have ${balance.toLocaleString("en-US")}.` : ""}</>}</p>
            <button type="button" className="ps-btn-white" disabled={!picked.length || tooMany || tooExpensive || busy !== ""} onClick={start}>{busy === "start" ? <LoaderCircle className="ny-spin" size={15} /> : <Check size={15} />}Start watching</button>
          </footer>
        )}
      </div>
    </ClientLayout>
  );
}
