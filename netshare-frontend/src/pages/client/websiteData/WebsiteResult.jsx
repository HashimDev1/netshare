import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, Download, LoaderCircle, Search, X } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";
import ClientLayout from "../../../layouts/ClientLayout";
import Picture from "../pasteLink/Picture";
import PictureGrid from "../pasteLink/PictureGrid";
import useViewChoice from "../priceBoard/useViewChoice";
import ViewSwitch from "../priceBoard/ViewSwitch";
import { clickLevels, describeWebsite, pathOf, priceText } from "./websiteDataView";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "./websiteData.css";

/** The text of one page beside the list, so nobody has to open the website to read it. */
function Reader({ base, page, onClose }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState("");
  const dialog = useRef(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let open = true;
    axiosInstance.get(`${base}/pages/${page.id}`).then((res) => { if (open) setText(res.data.text); }, () => { if (open) setError("The text could not be loaded. Close this and try again."); });
    return () => { open = false; };
  }, [base, page.id]);
  return (
    <dialog ref={dialog} className="wd-reader" aria-labelledby="wd-page" onClose={onClose} onClick={(event) => { if (event.target === dialog.current) dialog.current.close(); }}>
      <div>
        <header><h2 id="wd-page">{page.title || pathOf(page.url)}</h2><button type="button" className="ps-btn-dark" aria-label="Close" onClick={() => dialog.current.close()}><X size={16} /></button></header>
        <a href={page.url} target="_blank" rel="noopener noreferrer">{page.url}<ArrowUpRight size={13} /></a>
        {error ? <p role="alert">{error}</p> : text == null ? <p role="status">Loading the text</p> : text ? <pre>{text}</pre> : <p>This page has no readable text.</p>}
      </div>
    </dialog>
  );
}

function Progress({ data }) {
  const done = data.pages + data.problems.length;
  // The number of links grows while pages are read, so the bar counts against what is known now.
  const goal = Math.max(1, Math.min(data.maxPages, data.linksFound));
  return (
    <section className="wd-progress" aria-label="Progress">
      <p><strong>{data.pages}</strong> of up to {goal} pages read</p>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(done, goal)}><i style={{ width: `${Math.min(100, (done / goal) * 100)}%` }} /></div>
      <ul>{data.now.map((url) => <li key={url}><LoaderCircle className="ny-spin" size={13} aria-hidden="true" />{pathOf(url)}</li>)}</ul>
    </section>
  );
}

export default function WebsiteResult() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { socket } = useSocket() || {};
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState(null);
  const [search, setSearch] = useState("");
  const [reading, setReading] = useState(null);
  const [busy, setBusy] = useState(false);
  const [chosenView, setView] = useViewChoice("netshare.websiteView");
  const request = useRef(0);
  const base = `/website-data/${id}`;

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const res = await axiosInstance.get(base);
      if (mine !== request.current) return;
      setData(res.data);
      setError("");
    } catch (err) { if (mine === request.current) setError(err.response?.data?.message || "The data could not be loaded. Check your connection."); }
  }, [base]);
  useEffect(() => { const first = setTimeout(load, 0); return () => clearTimeout(first); }, [load]);
  const running = data?.state === "reading";
  useEffect(() => {
    if (!running) return undefined;
    const poll = setInterval(() => { if (!document.hidden) void load(); }, 2500);
    return () => clearInterval(poll);
  }, [running, load]);
  useEffect(() => {
    if (!socket) return undefined;
    const refresh = (event) => { if (event?.projectId === id) void load(); };
    socket.on("intelligence:updated", refresh);
    return () => socket.off("intelligence:updated", refresh);
  }, [socket, id, load]);

  const stop = async () => {
    setBusy(true);
    try { const res = await axiosInstance.post(`${base}/stop`); request.current += 1; setData(res.data); } catch (err) { setError(err.response?.data?.message || "It did not stop. Try again."); }
    setBusy(false);
  };
  const download = async (table) => {
    try {
      const res = await axiosInstance.get(`${base}/csv?table=${table}`, { responseType: "blob" });
      const url = URL.createObjectURL(res.data);
      Object.assign(document.createElement("a"), { href: url, download: `${data.site}-${table}.csv` }).click();
      URL.revokeObjectURL(url);
    } catch { setError("The file could not be made. Try again."); }
  };

  const words = data && describeWebsite(data);
  const tab = picked || (data?.products.length ? "products" : "pages");
  const query = search.trim().toLowerCase();
  const products = (data?.products || []).filter((product) => !query || product.name.toLowerCase().includes(query));
  const pages = (data?.pageList || []).filter((page) => !query || `${page.title} ${page.url}`.toLowerCase().includes(query));
  const pictures = (data?.pictures || []).filter((picture) => !query || `${picture.text} ${picture.url}`.toLowerCase().includes(query));
  const withPictures = Boolean(data?.products.some((product) => product.imageUrl));
  const view = withPictures ? chosenView : "list";
  const tabs = data ? [["products", "Products", data.products.length], ["pages", "Pages", data.pages], ["pictures", "Pictures", data.pictures.length], ["problems", "Not opened", data.problems.length]].filter(([key, , size]) => size > 0 || key === tab) : [];
  return (
    <ClientLayout pageTitle="Website data" pageSubtitle={data?.site || ""} fullBleed>
      <div className="in ny wr">
        <div className="in-scroll">
          <div className="wr-top">
            <Link className="in-back" to="/client/website-data"><ArrowLeft size={16} />Website data</Link>
            {running ? <button type="button" className="ps-btn-dark" disabled={busy} onClick={stop}>Stop here</button> : data && <button type="button" className="ps-btn-dark" onClick={() => navigate(`/client/website-data?url=${encodeURIComponent(data.url)}`)}>Read it again</button>}
          </div>
          {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
          {!data && !error && <p className="ny-lead" role="status">Loading the data</p>}
          {data && (
            <>
              <div className="wr-head">
                <header className={`is-${words.tone}`}>
                  <p className="ny-eyebrow"><span className="ny-tag">{words.label}</span><a href={data.url} target="_blank" rel="noopener noreferrer">{data.url}<ArrowUpRight size={13} /></a></p>
                  <h1>{words.title}</h1>
                  <p className="ny-lead">{words.lead}</p>
                  {running && <Progress data={data} />}
                </header>
                {data.pages > 1 && (
                  <section className="wr-levels" aria-labelledby="wr-levels">
                    <h2 id="wr-levels">How far the links went</h2>
                    <ul>{clickLevels(data.pageList).map((level) => <li key={level.depth}><span>{level.label}</span><i><b style={{ width: `${level.share}%` }} /></i><strong>{level.pages}</strong></li>)}</ul>
                    <small>{data.spentCredits.toLocaleString("en-US")} credits used</small>
                  </section>
                )}
              </div>
              {data.pages > 0 && (
                <section aria-label="Results">
                  <div className="wr-tools">
                    <div className="wr-tabs" role="group" aria-label="Show">{tabs.map(([key, label, size]) => <button key={key} type="button" aria-pressed={tab === key} onClick={() => setPicked(key)}>{label}<span>{size}</span></button>)}</div>
                    {tab !== "problems" && <label className="wr-search"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Find" aria-label="Find in the results" value={search} onChange={(event) => setSearch(event.target.value)} /></label>}
                    {tab === "products" && withPictures && <ViewSwitch value={view} onChange={setView} />}
                    {tab !== "problems" && <button type="button" className="ps-btn-dark" onClick={() => download(tab)}><Download size={15} />Excel file (CSV)</button>}
                  </div>
                  {tab === "products" && view === "pictures" && <ul className="ap-cards wr-cards">{products.map((product) => <li key={product.url + product.name}><a href={product.url} target="_blank" rel="noopener noreferrer"><span className="ap-photo"><Picture src={product.imageUrl} />{product.inStock === false && <em>Sold out</em>}</span><b>{product.name}</b><strong>{priceText(product)}</strong></a></li>)}</ul>}
                  {tab === "pictures" && <PictureGrid pictures={pictures} />}
                  <div className="wr-table">
                    {tab === "products" && view === "list" && <table><thead><tr><th scope="col">Product</th><th scope="col">Price</th><th scope="col">Stock</th><th scope="col">Page</th></tr></thead><tbody>
                      {products.map((product) => <tr key={product.url + product.name}><th scope="row">{product.name}</th><td><b>{priceText(product)}</b></td><td>{product.inStock == null ? "Not stated" : product.inStock ? "In stock" : "Sold out"}</td><td><a href={product.url} target="_blank" rel="noopener noreferrer">Open<ArrowUpRight size={13} /></a></td></tr>)}
                    </tbody></table>}
                    {tab === "pages" && <table><thead><tr><th scope="col">Page</th><th scope="col">Clicks away</th><th scope="col">Words</th><th scope="col">Links</th></tr></thead><tbody>
                      {pages.map((page) => <tr key={page.url}><th scope="row"><button type="button" disabled={!page.id} onClick={() => setReading(page)}>{page.title || pathOf(page.url)}</button><small>{pathOf(page.url)}</small></th><td>{page.depth}</td><td>{page.words == null ? "" : page.words.toLocaleString("en-US")}</td><td>{page.links}</td></tr>)}
                    </tbody></table>}
                    {tab === "problems" && <table><thead><tr><th scope="col">Page</th><th scope="col">Reason</th></tr></thead><tbody>{data.problems.map((problem) => <tr key={problem.url}><th scope="row">{pathOf(problem.url)}</th><td>{problem.reason}</td></tr>)}</tbody></table>}
                    {((tab === "products" && !products.length) || (tab === "pictures" && !pictures.length) || (tab === "pages" && !pages.length)) && <p className="ny-lead">Nothing matches.</p>}
                  </div>
                  {!running && data.products.length > 0 && <p className="wr-next">Want to know when a price changes? <Link to={`/client/ecommerce-monitors/add?url=${encodeURIComponent(data.url)}`}>Watch these products</Link></p>}
                </section>
              )}
            </>
          )}
        </div>
        {reading && <Reader key={reading.id} base={base} page={reading} onClose={() => setReading(null)} />}
      </div>
    </ClientLayout>
  );
}
