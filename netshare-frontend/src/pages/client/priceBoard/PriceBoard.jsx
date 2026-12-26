import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";
import ClientLayout from "../../../layouts/ClientLayout";
import { ago } from "../live/format";
import Picture from "../pasteLink/Picture";
import { boardSummary, cashOf, FILTERS, moveText, offerCash, productBoard, stillText } from "./priceBoardView";
import useViewChoice from "./useViewChoice";
import ViewSwitch from "./ViewSwitch";
import "../needsYou/NeedsYou.css";
import "./priceBoard.css";

/** All shops of one product as dots on one line, cheapest left. */
function Spread({ shops, cash }) {
  const priced = shops.filter((shop) => shop.at != null);
  if (priced.length < 2) return null;
  return (
    <span className="pb-spread" role="img" aria-label={priced.map((shop) => `${shop.seller} ${cash(shop.price)}`).join(", ")}>
      {[...priced].reverse().map((shop) => <i key={shop.id} className={shop.isBest ? "is-best" : shop.buyable ? "" : "is-off"} style={{ left: `${shop.at}%` }} title={`${shop.seller}: ${cash(shop.price)}`} />)}
    </span>
  );
}

/** The price line of a product: the best price, or why there is none. */
function bestText(product) {
  const others = product.shops.length - 1;
  if (product.best) return { price: cashOf(product)(product.best.price), note: others ? `at ${product.best.seller}` : product.best.stock == null ? "Stock not stated" : "In stock" };
  if (product.soldOut) return { word: "Sold out", note: others ? "at every shop" : product.shops[0].price != null ? `was ${cashOf(product)(product.shops[0].price)}` : "" };
  if (product.listed) return { price: offerCash(product.listed), note: "From the shop's list" };
  return product.waiting ? { word: "Waiting", note: "for the first check" } : { word: "No price", note: "read yet" };
}
const shopsText = (product) => (product.failing ? `${product.failing === product.shops.length ? "The page" : `${product.failing} of ${product.shops.length} pages`} can't be read` : product.watched ? product.shops.map((shop) => shop.seller).filter((name, index, all) => all.indexOf(name) === index).slice(0, 3).join(", ") : "Not watched any more");

function Card({ product, now }) {
  const text = bestText(product);
  const move = moveText(product.move);
  return (
    <li className={product.watched ? "" : "is-ended"}>
      <Link to={`/client/ecommerce-monitors/${product.openId}`}>
        <span className="ap-photo"><Picture src={product.imageUrl} />{product.movedToday && <em className="is-off">Changed today</em>}</span>
        <b>{product.name}</b>
        <span className="pb-cost">{text.price ? <strong>{text.price}</strong> : <strong className="is-none">{text.word}</strong>}<small>{text.note}</small></span>
        <Spread shops={product.shops} cash={cashOf(product)} />
        <small>{shopsText(product)}</small>
        <small>{move ? `${move}, ${ago(now - product.move.at)}` : product.watched ? stillText(product, now) : ""}</small>
      </Link>
    </li>
  );
}

function Row({ product, now }) {
  const cash = cashOf(product);
  const others = product.shops.length - 1;
  const text = bestText(product);
  const move = moveText(product.move);
  return (
    <li className={product.watched ? "" : "is-ended"}>
      <Link to={`/client/ecommerce-monitors/${product.openId}`}>
        <span className="pb-thumb"><Picture src={product.imageUrl} /></span>
        <span className="pb-name"><b>{product.name}</b><small>{shopsText(product)}</small></span>
        <span className="pb-best"><b className={text.price ? undefined : "is-none"}>{text.price || text.word}</b><small>{text.note}</small></span>
        <span className="pb-compare">
          {others ? <><Spread shops={product.shops} cash={cash} /><small>{product.spread ? `${product.shops.length} shops, up to ${cash(product.spread)} more` : product.spread === 0 ? `${product.shops.length} shops, same price` : `${product.shops.length} shops`}</small></> : <small>One shop</small>}
        </span>
        <span className="pb-move">{move ? <><b>{move}</b><small>{ago(now - product.move.at)}</small></> : <small>{product.watched ? stillText(product, now) : ""}</small>}</span>
      </Link>
    </li>
  );
}

export default function PriceBoard() {
  const { socket } = useSocket() || {};
  const [monitors, setMonitors] = useState(null);
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("all");
  const [projectId, setProjectId] = useState("");
  const [search, setSearch] = useState("");
  const [view, setView] = useViewChoice("netshare.productsView");
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const [list, groups] = await Promise.all([axiosInstance.get("/ecommerce-monitors?limit=500"), axiosInstance.get("/ecommerce-monitors/projects?limit=50").catch(() => ({ data: {} }))]);
      if (mine !== request.current) return;
      setMonitors(list.data.monitors);
      setProjects(groups.data.projects || []);
      setNow(Date.now());
      setError("");
    } catch (err) {
      if (mine === request.current) setError(err.response?.data?.message || "The products could not be loaded. Check your connection.");
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const poll = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => { clearTimeout(first); clearInterval(poll); };
  }, [load]);
  useEffect(() => {
    if (!socket) return undefined;
    // A category sends many results in a row, so they are loaded together.
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 1500); };
    socket.on("monitor:updated", refresh);
    return () => { clearTimeout(timer); socket.off("monitor:updated", refresh); };
  }, [socket, load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  const products = useMemo(() => productBoard(monitors || [], now), [monitors, now]);
  const inProject = products.filter((product) => !projectId || product.projectIds.includes(projectId));
  // Products that are not watched any more have their own list below, so the numbers leave them out.
  const counted = inProject.some((product) => product.watched) ? inProject.filter((product) => product.watched) : inProject;
  const query = search.trim().toLowerCase();
  const rule = FILTERS.find((entry) => entry.id === filter);
  const shown = inProject.filter((product) => rule.test(product) && (!query || `${product.name} ${product.sellers.join(" ")}`.toLowerCase().includes(query)));
  const watched = shown.filter((product) => product.watched);
  const ended = shown.filter((product) => !product.watched);

  const checkAll = async () => {
    try {
      await axiosInstance.post(`/ecommerce-monitors/projects/${projectId}/check-now`);
      setMessage("Checking this group now.");
    } catch (err) { setMessage(err.response?.data?.message || "The checks did not start. Try again."); }
  };
  const download = async (format) => {
    try {
      const { data } = await axiosInstance.get(`/ecommerce-monitors/projects/${projectId}/export?format=${format}`, { responseType: "blob" });
      const url = URL.createObjectURL(data);
      Object.assign(document.createElement("a"), { href: url, download: `netshare-prices.${format}` }).click();
      URL.revokeObjectURL(url);
    } catch { setMessage("The file could not be made. Try again."); }
  };

  return (
    <ClientLayout pageTitle="E-commerce monitoring" pageSubtitle="" fullBleed>
      <div className="pb">
        <p className="ny-toast" role="status">{message}</p>
        <header className="pb-top">
          <div><h1>Your products</h1>{monitors && <p>{products.length ? boardSummary(inProject) : "Watch the price and stock of any product, or of a whole category at once."}</p>}</div>
          <Link className="ps-btn-white" to="/client/ecommerce-monitors/add"><Plus size={16} />Add products</Link>
        </header>
        {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
        {!monitors && !error && <p className="pb-empty" role="status">Loading your products</p>}
        {monitors && !products.length && (
          <div className="pb-empty">
            <h2>Nothing is watched yet</h2>
            <p>Paste the link of a shop page, such as all earbuds. NetShare shows the products with their pictures and prices, and you choose which ones to watch.</p>
            <Link className="ps-btn-white" to="/client/ecommerce-monitors/add">Add products</Link>
          </div>
        )}
        {products.length > 0 && (
          <>
            <div className="pb-tools">
              <label className="pb-search"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Find a product or shop" aria-label="Find a product or shop" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
              <div className="pb-filters" role="group" aria-label="Show">
                {FILTERS.map((entry) => { const count = counted.filter(entry.test).length; return (entry.id === "all" || count > 0 || entry.id === filter) && <button key={entry.id} type="button" aria-pressed={entry.id === filter} onClick={() => setFilter(entry.id)}>{entry.label}<span>{count}</span></button>; })}
              </div>
              {projects.length > 0 && (
                <select className="ps-select" aria-label="Group" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                  <option value="">All groups</option>
                  {projects.map((project) => <option key={project._id} value={project._id}>{project.name}</option>)}
                </select>
              )}
              {projectId && <span className="pb-group"><button type="button" onClick={checkAll}>Check all now</button><button type="button" onClick={() => download("pdf")}>PDF</button><button type="button" onClick={() => download("csv")}>CSV</button></span>}
              <ViewSwitch value={view} onChange={setView} />
            </div>
            {!shown.length && <p className="pb-empty">No product matches. <button type="button" onClick={() => { setFilter("all"); setSearch(""); setProjectId(""); }}>Show all products</button></p>}
            {watched.length > 0 && (view === "pictures" ? <ul className="ap-cards pb-cards">{watched.map((product) => <Card key={product.key} product={product} now={now} />)}</ul> : (
              <>
                <div className="pb-heads" aria-hidden="true"><span>Product</span><span>Best price</span><span>Compared</span><span>Last change</span></div>
                <ul className="pb-list">{watched.map((product) => <Row key={product.key} product={product} now={now} />)}</ul>
              </>
            ))}
            {ended.length > 0 && <details className="pb-ended" open={!watched.length}><summary>Not watched any more ({ended.length})</summary><ul className="pb-list">{ended.map((product) => <Row key={product.key} product={product} now={now} />)}</ul></details>}
          </>
        )}
      </div>
    </ClientLayout>
  );
}
