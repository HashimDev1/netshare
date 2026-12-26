import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, LoaderCircle } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { ago } from "../live/format";
import { count, DEPTH_CHOICES, highestCost, PAGE_CHOICES, pathOf, usualCost, withProtocol } from "./websiteDataView";
import "../needsYou/NeedsYou.css";
import "./websiteData.css";

export default function WebsiteData() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [url, setUrl] = useState(() => params.get("url") || "");
  const [maxPages, setMaxPages] = useState(25);
  const [depth, setDepth] = useState(3);
  const [quote, setQuote] = useState(null);
  const [websites, setWebsites] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [price, list] = await Promise.all([axiosInstance.get("/website-data/quote"), axiosInstance.get("/website-data")]);
      setQuote(price.data);
      setWebsites(list.data.websites);
      setNow(Date.now());
    } catch (err) { setError(err.response?.data?.message || "The page could not be loaded. Check your connection."); }
  }, []);
  useEffect(() => { const first = setTimeout(load, 0); return () => clearTimeout(first); }, [load]);

  const pages = depth === 0 ? 1 : maxPages;
  const cost = highestCost(quote, pages);
  const tooExpensive = quote && quote.creditDeductionEnabled !== false && cost > quote.balance;
  const start = async (event) => {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const { data } = await axiosInstance.post("/website-data", { url: withProtocol(url), maxPages: pages, depth });
      navigate(`/client/website-data/${data.id}`);
    } catch (err) { setError(err.response?.data?.message || "The reading did not start. Try again."); setBusy(false); }
  };

  return (
    <ClientLayout pageTitle="Website data" pageSubtitle="" fullBleed>
      <div className="wd">
        <header><h1>Get the data of a whole website</h1><p className="ny-lead">Paste a link. NetShare opens it in the cloud, follows the links on it, and gives you all pages and products as tables.</p></header>
        <form onSubmit={start}>
          <label className="wd-link">Link<input className="ps-input" type="text" inputMode="url" autoComplete="off" placeholder="shop.com/earbuds" value={url} onChange={(event) => setUrl(event.target.value)} /></label>
          <label>How far<select className="ps-select" value={depth} onChange={(event) => setDepth(Number(event.target.value))}>{DEPTH_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
          <label>At most<select className="ps-select" disabled={depth === 0} value={pages} onChange={(event) => setMaxPages(Number(event.target.value))}>{(depth === 0 ? [1] : PAGE_CHOICES).map((value) => <option key={value} value={value}>{count(value, "page")}</option>)}</select></label>
          <button type="submit" className="ps-btn-white" disabled={!url.trim() || busy || tooExpensive || !quote}>{busy ? <LoaderCircle className="ny-spin" size={15} /> : null}Get the data</button>
          {quote && <p className={tooExpensive ? "is-warn" : undefined}>{tooExpensive ? `This can cost up to ${cost.toLocaleString("en-US")} credits and you have ${quote.balance.toLocaleString("en-US")}. ` : <>Costs about <b>{usualCost(quote, pages).toLocaleString("en-US")} credits</b>, and never more than {cost.toLocaleString("en-US")}. You only pay for pages that are opened. </>}{tooExpensive && <Link to="/client/wallet">Add credits</Link>}</p>}
          {error && <p className="ny-error" role="alert">{error}</p>}
        </form>
        {websites?.length > 0 && (
          <section aria-labelledby="wd-earlier">
            <h2 id="wd-earlier">Your websites</h2>
            <ul className="wd-list">
              {websites.map((website) => (
                <li key={website.id}>
                  <Link to={`/client/website-data/${website.id}`}>
                    <span><b>{website.site}</b><small>{pathOf(website.url)}</small></span>
                    <span className={`wd-state is-${website.state}`}>{website.state === "reading" ? "Reading now" : website.state === "failed" ? "Not read" : count(website.pages, "page")}</span>
                    <time>{ago(now - new Date(website.createdAt).getTime())}</time><ArrowRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </ClientLayout>
  );
}
