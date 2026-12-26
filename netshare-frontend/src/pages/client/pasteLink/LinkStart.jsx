import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import { offerCash, reduction } from "../priceBoard/priceBoardView";
import { priceText } from "../websiteData/websiteDataView";
import { describeLink, galleryTitle, linkActions, linkFacts, readLink } from "./linkView";
import PasteBar from "./PasteBar";
import Picture from "./Picture";
import PictureGrid from "./PictureGrid";
import "../needsYou/NeedsYou.css";
import "./pasteLink.css";

const stockText = (inStock) => (inStock == null ? "" : inStock ? "In stock" : "Sold out");

export function LinkResult({ preview }) {
  const words = describeLink(preview);
  const actions = linkActions(preview);
  const { product } = preview;
  const [main, ...others] = actions;
  const cover = product?.imageUrl || preview.imageUrl;
  return (
    <article className="pl-result">
      <header className={cover ? "pl-head" : "pl-head is-plain"}>
        {cover && <div className="pl-cover"><Picture key={cover} src={cover} /></div>}
        <div>
          <a className="pl-site" href={preview.url} target="_blank" rel="noopener noreferrer">{preview.site}<ArrowUpRight size={14} aria-hidden="true" /></a>
          <h2>{product?.name || words.title}</h2>
          {product ? <p className="pl-price"><strong>{offerCash(product)}</strong>{reduction(product) != null && <><s>{offerCash(product, product.oldPriceMinorUnits)}</s><em>{reduction(product)}% off</em></>}<span className={product.inStock === false ? "is-bad" : undefined}>{stockText(product.inStock)}</span></p>
            : words.lead && <p className="pl-lead">{words.lead}</p>}
          <ul className="pl-facts">{linkFacts(preview).map((fact) => <li key={fact.text} className={fact.tone ? `is-${fact.tone}` : undefined}>{fact.text}</li>)}</ul>
          <Link className="ps-btn-white pl-main" to={main.to}>{main.title}<ArrowRight size={16} aria-hidden="true" /></Link>
          <p className="pl-maintext">{main.text}</p>
        </div>
      </header>
      {preview.products?.length > 0 && (
        <section aria-labelledby="pl-products">
          <div className="pl-row"><h3 id="pl-products">{galleryTitle(preview)}</h3><Link to={main.to}>Choose which to watch</Link></div>
          <ul className="pl-products">
            {preview.products.map((item) => (
              <li key={item.url}><a href={item.url} target="_blank" rel="noopener noreferrer"><span className="pl-photo"><Picture src={item.imageUrl} /></span><b>{item.name}</b><span className="pl-tag"><strong>{priceText(item)}</strong>{item.oldPrice && <s>{priceText({ ...item, price: item.oldPrice })}</s>}</span><small className={item.inStock === false ? "is-bad" : undefined}>{stockText(item.inStock)}</small></a></li>
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && (
        <section aria-labelledby="pl-more">
          <h3 id="pl-more">What else NetShare can do with this link</h3>
          <ul className="pl-actions">{others.map((action) => <li key={action.id}><Link to={action.to}><b>{action.title}<ArrowRight size={15} aria-hidden="true" /></b><span>{action.text}</span></Link></li>)}</ul>
        </section>
      )}
      {preview.videos?.length > 0 && <section aria-labelledby="pl-videos"><h3 id="pl-videos">Videos</h3><ul className="pl-videos">{preview.videos.map((video) => <li key={video.url}><video src={video.url} poster={video.posterUrl || undefined} controls preload="none" /></li>)}</ul></section>}
      {preview.pictures?.length > 0 && !preview.products.length && <section aria-labelledby="pl-pictures"><h3 id="pl-pictures">Pictures on this page</h3><PictureGrid pictures={preview.pictures} /></section>}
    </article>
  );
}

const EXAMPLES = [
  ["A shop or category page", "See every product with its picture and price, then watch the ones you choose."],
  ["One product", "See its price and stock now, and get told when they change."],
  ["Any other page", "Watch for changes and downtime, or download the whole website as tables."],
];

export default function LinkStart() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("url") || "";
  const [text, setText] = useState(asked);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  const open = useCallback(async (url) => {
    const mine = ++request.current;
    setBusy(true); setError(""); setPreview(null);
    try {
      const { data } = await axiosInstance.post("/links/preview", { url }, { timeout: 60_000 });
      if (mine === request.current) setPreview(data);
    } catch (err) { if (mine === request.current) setError(err.response?.data?.message || "The link could not be opened. Check your connection and try again."); }
    if (mine === request.current) setBusy(false);
  }, []);
  // The link is part of the address, so Back and a shared address show the same result.
  useEffect(() => {
    const url = readLink(asked);
    if (!url) return undefined;
    const first = setTimeout(() => { setText(asked); void open(url); }, 0);
    return () => clearTimeout(first);
  }, [asked, open]);

  const submit = (event) => {
    event.preventDefault();
    const url = readLink(text);
    if (!url) { setError("This is not a complete link. Copy it from the address bar of your browser."); return; }
    if (url === asked) void open(url); else setParams({ url });
  };
  return (
    <ClientLayout pageTitle="Paste a link" pageSubtitle="" fullBleed>
      <div className="pl">
        <header><h1>Paste any link</h1><p>NetShare opens the page, shows what is on it, and tells you what it can do for you. This is free.</p></header>
        <form onSubmit={submit}><PasteBar label="Link" value={text} onChange={setText} action="Show me" busyText="Opening the page" busy={busy} disabled={!text.trim()} /></form>
        {error && <p className="pl-error" role="alert">{error}</p>}
        {busy && <div className="pl-loading" role="status"><span className="pl-sr">Opening the page</span><i /><div><i /><i /><i /></div></div>}
        {!busy && !preview && !error && <dl className="pl-examples">{EXAMPLES.map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>}
        {!busy && preview && <LinkResult preview={preview} />}
      </div>
    </ClientLayout>
  );
}
