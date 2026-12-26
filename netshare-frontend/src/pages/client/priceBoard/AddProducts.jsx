import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Check, Download, LoaderCircle, Plus, Search } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { readLink, splitLinks } from "../pasteLink/linkView";
import PasteBar from "../pasteLink/PasteBar";
import Picture from "../pasteLink/Picture";
import { CATALOG_FILTERS, CATALOG_SORTS, catalogCsv, catalogView, DAYS, freeOffers, leadOffer, offerCash, planCost, reduction, RHYTHMS } from "./priceBoardView";
import useViewChoice from "./useViewChoice";
import ViewSwitch from "./ViewSwitch";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "./priceBoard.css";

const MAX_SHOPS = 5;
const PAGES = [1, 3, 5, 10];
const count = (n, one) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
const priceOf = (offer) => offerCash(offer) || offer.price;
const stockOf = (offer) => (offer.inStock === false ? "Sold out" : offer.inStock ? "In stock" : "");

function Offer({ offer }) {
  if (!offer) return <td className="is-none">Not sold here</td>;
  return <td className={offer.inStock === false ? "is-out" : undefined}><a href={offer.url} target="_blank" rel="noopener noreferrer">{priceOf(offer)}</a>{reduction(offer) != null && <s>{offerCash(offer, offer.oldPriceMinorUnits)}</s>}<small>{offer.watched ? "Watched already" : stockOf(offer)}</small></td>;
}

/** One product as a picture. The whole card chooses it; the price of each shop opens that shop. */
function Card({ product, shops, chosen, onToggle }) {
  const open = product.offers.some((offer) => !offer.watched);
  const lead = leadOffer(product);
  const off = reduction(lead);
  const several = product.offers.length > 1;
  return (
    <li className={`${chosen ? "is-chosen" : ""} ${open ? "" : "is-watched"}`}>
      <label>
        <span className="ap-photo"><Picture src={product.imageUrl} />
          <input type="checkbox" checked={chosen} disabled={!open} onChange={(event) => onToggle(event.target.checked)} />
          {!open ? <em>Watched already</em> : lead.inStock === false ? <em>Sold out</em> : off != null ? <em className="is-off">{off}% off</em> : null}
        </span>
        <b>{product.name}</b>
      </label>
      {several ? (
        <ul>{[...product.offers].sort((a, b) => Number(a !== lead) - Number(b !== lead)).map((offer) => <li key={offer.url} className={offer === lead ? "is-lead" : undefined}><a href={offer.url} target="_blank" rel="noopener noreferrer"><span>{shops[offer.shop].name}</span><strong>{priceOf(offer)}</strong></a></li>)}</ul>
      ) : (
        <a className="ap-price" href={lead.url} target="_blank" rel="noopener noreferrer" aria-label={`${priceOf(lead)}, open ${product.name} in the shop`}><strong>{priceOf(lead)}</strong>{off != null && <s>{offerCash(lead, lead.oldPriceMinorUnits)}</s>}<ArrowUpRight size={15} aria-hidden="true" /></a>
      )}
      {product.alsoWatchedAt.length > 0 && <small>You also watch it at {product.alsoWatchedAt.slice(0, 3).join(", ")}</small>}
    </li>
  );
}

function Results({ found, chosen, onChosen, onMore, busy }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("shop");
  const [view, setView] = useViewChoice("netshare.catalogView");
  const { shops, products } = found;
  const read = shops.map((shop, index) => ({ ...shop, index })).filter((shop) => !shop.error);
  const shown = useMemo(() => catalogView(products, { filter, sort, search }), [products, filter, sort, search]);
  const free = shown.filter((product) => product.offers.some((offer) => !offer.watched));
  const all = free.length > 0 && free.every((product) => chosen.has(product.id));
  const toggle = (ids, on) => { const next = new Set(chosen); ids.forEach((id) => (on ? next.add(id) : next.delete(id))); onChosen(next); };
  const save = () => {
    const picked = products.filter((product) => chosen.has(product.id));
    const url = URL.createObjectURL(new Blob([catalogCsv(picked.length ? picked : shown, shops)], { type: "text/csv;charset=utf-8" }));
    Object.assign(document.createElement("a"), { href: url, download: "netshare-products.csv" }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className="ap-found" aria-labelledby="ap-found">
      <h2 id="ap-found">{count(products.length, "product")} found</h2>
      <ul className="ap-shops">{shops.map((shop) => <li key={shop.url} className={shop.error ? "is-bad" : "is-good"}><b>{shop.name}</b>{shop.error || `${count(shop.count, "product")} on ${count(shop.pages, "page")}`}</li>)}</ul>
      {onMore && <p className="ap-more">{read.length > 1 ? "Some shops have" : "This shop has"} more pages. <button type="button" disabled={busy} onClick={onMore}>Read more pages</button></p>}
      <div className="pb-tools">
        <div className="pb-filters" role="group" aria-label="Show">
          {CATALOG_FILTERS.map((entry) => { const size = products.filter(entry.test).length; return (entry.id === "all" || (size > 0 && size < products.length) || entry.id === filter) && <button key={entry.id} type="button" aria-pressed={entry.id === filter} onClick={() => setFilter(entry.id)}>{entry.label}<span>{size}</span></button>; })}
        </div>
        <ViewSwitch value={view} onChange={setView} />
      </div>
      <div className="pb-tools ap-second">
        <label className="ap-all"><input type="checkbox" checked={all} disabled={!free.length} onChange={() => toggle(free.map((product) => product.id), !all)} />Choose all {free.length} shown</label>
        <label className="pb-search"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Find in this list" aria-label="Find in this list" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <select className="ps-select" aria-label="Order" value={sort} onChange={(event) => setSort(event.target.value)}>{CATALOG_SORTS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select>
        <button type="button" className="ps-btn-dark" disabled={!shown.length && !chosen.size} onClick={save}><Download size={15} aria-hidden="true" />{chosen.size ? `Download ${chosen.size} chosen (CSV)` : "Download list (CSV)"}</button>
      </div>
      {view === "pictures" ? (
        <ul className="ap-cards">{shown.map((product) => <Card key={product.id} product={product} shops={shops} chosen={chosen.has(product.id)} onToggle={(on) => toggle([product.id], on)} />)}</ul>
      ) : (
        <div className="ap-table">
          <table>
            <thead><tr><th scope="col">Product</th>{read.map((shop) => <th scope="col" key={shop.index}>{shop.name}</th>)}</tr></thead>
            <tbody>
              {shown.map((product) => {
                const open = product.offers.some((offer) => !offer.watched);
                return (
                  <tr key={product.id} className={chosen.has(product.id) ? "is-chosen" : undefined}>
                    <th scope="row"><label><input type="checkbox" checked={chosen.has(product.id)} disabled={!open} onChange={(event) => toggle([product.id], event.target.checked)} /><i><Picture src={product.imageUrl} /></i><span>{product.name}{product.alsoWatchedAt.length > 0 && <small>You also watch it at {product.alsoWatchedAt.slice(0, 3).join(", ")}</small>}</span></label></th>
                    {read.map((shop) => <Offer key={shop.index} offer={product.offers.find((offer) => offer.shop === shop.index)} />)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!shown.length && <p className="pb-empty">Nothing matches.</p>}
    </section>
  );
}

export default function AddProducts() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const asked = params.get("url") || "";
  const [links, setLinks] = useState([asked]);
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
  const request = useRef(0);

  useEffect(() => { axiosInstance.get("/wallet").then((res) => setBalance(res.data?.creditDeductionEnabled === false ? null : res.data?.wallet?.balance ?? null), () => {}); }, []);
  useEffect(() => {
    if (busy !== "scan") return undefined;
    const timer = setInterval(() => setSeconds((was) => was + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const scan = useCallback(async (urls, pages, keep = null) => {
    const mine = ++request.current;
    setBusy("scan"); setError(""); setSeconds(0);
    if (!keep) setFound(null);
    try {
      const { data } = await axiosInstance.post("/ecommerce-monitors/catalog/scan", { urls, maxPages: pages }, { timeout: 90_000 });
      if (mine !== request.current) return;
      const products = data.products.map((product) => ({ ...product, id: product.offers[0].url }));
      const pickable = products.filter((product) => product.offers.some((offer) => !offer.watched));
      setFound({ ...data, products, urls });
      // Products that several shops sell are the useful ones, so they start chosen. So does a single product.
      setChosen(new Set((keep ? pickable.filter((product) => keep.has(product.id)) : products.length === 1 ? pickable : pickable.filter((product) => product.offers.length > 1).slice(0, 10)).map((product) => product.id)));
      setRequestKey(`catalog-${crypto.randomUUID()}`);
    } catch (err) { if (mine === request.current) setError(err.response?.data?.message || "The pages could not be read. Try again."); }
    if (mine === request.current) setBusy("");
  }, []);
  // A link that comes from another page is read at once. Finding products is free.
  useEffect(() => {
    const url = readLink(asked);
    if (!url) return undefined;
    const first = setTimeout(() => void scan([url], 3), 0);
    return () => clearTimeout(first);
  }, [asked, scan]);

  const filled = links.map((link) => link.trim()).filter(Boolean);
  const submit = (event) => {
    event.preventDefault();
    const urls = [...new Set(filled.map(readLink))];
    if (urls.includes(null)) { setError("One of the links is not complete. Copy it from the address bar of your browser."); return; }
    void scan(urls, maxPages);
  };
  const setLink = (index, value) => setLinks((was) => was.map((link, at) => (at === index ? value : link)));
  const pasteLinks = (index, text) => setLinks((was) => [...was.slice(0, index), ...(splitLinks(text).length ? splitLinks(text) : [""]), ...was.slice(index + 1)].slice(0, MAX_SHOPS));
  const morePages = PAGES.find((pages) => pages > Math.max(maxPages, ...(found?.shops || []).filter((shop) => shop.more).map((shop) => shop.pages)));
  const canReadMore = found?.shops.some((shop) => shop.more) && morePages;

  const picked = useMemo(() => freeOffers((found?.products || []).filter((product) => chosen.has(product.id))), [found, chosen]);
  const rhythm = RHYTHMS.find((entry) => entry.id === rhythmId);
  const cost = planCost({ pages: picked.length, rhythm, days, creditsPerCheck: found?.creditsPerCheck || 0 });
  const tooMany = found && picked.length > found.maxMonitors;
  const tooExpensive = balance != null && cost.credits > balance;
  const start = async () => {
    setBusy("start"); setError("");
    try {
      const title = found.shops.find((shop) => !shop.error)?.title;
      const { data } = await axiosInstance.post("/ecommerce-monitors/catalog/monitors", { seenAt: found.scannedAt, items: picked.map(({ url, name, price, currency, inStock, imageUrl }) => ({ url, name, listing: { price, currency, inStock, imageUrl } })), projectName: title, intervalMinutes: rhythm.minutes, checks: cost.checks }, { headers: { "Idempotency-Key": requestKey }, timeout: 90_000 });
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
          <header className="ap-head"><h1>Paste a shop link</h1><p className="ny-lead">Use a category page or one product. You see every product with its price, and choose what to watch.</p></header>
          <form className="ap-form" onSubmit={submit}>
            {links.map((link, index) => (
              <PasteBar key={index} label={index ? `Shop ${index + 1} to compare with` : "Shop link"} placeholder={index ? "https://shop-two.com/collections/earbuds" : "https://shop-one.com/earbuds"} value={link} onChange={(value) => setLink(index, value)} onPasteText={(text) => pasteLinks(index, text)}
                onRemove={index ? () => setLinks((was) => was.filter((_, at) => at !== index)) : null} action={index === 0 ? (found ? "Search again" : "Find products") : null} busy={busy === "scan"} busyText={`Reading, ${seconds} s`} disabled={!filled.length || busy !== ""} />
            ))}
            <div>
              {links.length < MAX_SHOPS && <button type="button" className="ap-add" onClick={() => setLinks((was) => [...was, ""])}><Plus size={15} aria-hidden="true" />Compare with another shop</button>}
              <label>Read up to<select className="ps-select" value={maxPages} onChange={(event) => setMaxPages(Number(event.target.value))}>{PAGES.map((value) => <option key={value} value={value}>{count(value, "page")} per shop</option>)}</select></label>
              <span>Finding products is free.</span>
            </div>
          </form>
          {error && <p className="ny-error" role="alert">{error}</p>}
          {busy === "scan" && !found && <ul className="ap-cards is-loading" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <li key={index}><i /><i /><i /></li>)}</ul>}
          {found && (found.products.length ? <Results found={found} chosen={chosen} onChosen={setChosen} busy={busy !== ""} onMore={canReadMore ? () => { setMaxPages(morePages); void scan(found.urls, morePages, chosen); } : null} /> : <ul className="ap-shops">{found.shops.map((shop) => <li key={shop.url} className="is-bad"><b>{shop.name}</b>{shop.error}</li>)}</ul>)}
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
