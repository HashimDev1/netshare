import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import axiosInstance from "../../../api/axiosInstance";
import PasteBar from "../pasteLink/PasteBar";
import { shortUrl } from "../needsYou/decisionView";
import { cost, PAGE_KINDS } from "./rivalsView";

/** Paste a shop, look at the pages NetShare found, and put it on the board. */
export default function AddShop({ own, onAdded, onCancel = null }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [found, setFound] = useState(null);
  const [picked, setPicked] = useState([]);
  const [balance, setBalance] = useState(null);
  const [free, setFree] = useState(false);
  useEffect(() => { axiosInstance.get("/wallet").then(({ data }) => { setFree(data?.creditDeductionEnabled === false); setBalance(data?.creditDeductionEnabled === false ? null : data?.wallet?.balance ?? null); }, () => {}); }, []);

  const run = async (name, work) => {
    setBusy(name);
    setError("");
    try { await work(); } catch (err) { setError(err.response?.data?.message || "That didn't work. Check the address and try again."); } finally { setBusy(""); }
  };
  const find = (event) => {
    event.preventDefault();
    run("find", async () => {
      setFound(null);
      const { data } = await axiosInstance.post("/content-change-monitors/rival-board/find", { url: url.trim() });
      setFound(data);
      setPicked(data.pages.map((page) => page.url));
    });
  };
  const add = () => run("add", async () => { const { data } = await axiosInstance.post("/content-change-monitors/rival-board/sites", { pages: picked, own }); onAdded(data); });
  const total = found ? cost({ ...found, pages: picked.length }) : 0;
  const short = balance != null && total > balance;
  return (
    <section className="rb-add" aria-label={own ? "Add your shop" : "Add a rival"}>
      <form onSubmit={find}><PasteBar value={url} onChange={(value) => { setUrl(value); setFound(null); }} label={own ? "The address of your shop" : "The address of a rival"} placeholder="https://shop.com" action="Find its pages" busyText="Looking" busy={busy === "find"} disabled={!url.trim()} /></form>
      {error && <p className="pl-error" role="alert">{error}</p>}
      {found && (
        <div className="rb-found">
          <h2>{found.pages.length > 1 ? `Pages of ${found.site} that hold these answers` : `NetShare found only the home page of ${found.site}`}</h2>
          <ul>
            {found.pages.map((page) => (
              <li key={page.url}><label><input type="checkbox" checked={picked.includes(page.url)} onChange={() => setPicked((was) => (was.includes(page.url) ? was.filter((entry) => entry !== page.url) : [...was, page.url]))} /><span><b>{PAGE_KINDS[page.kind]}</b><small>{shortUrl(page.url)}</small></span></label></li>
            ))}
          </ul>
          <div className="rb-go">
            <button type="button" className="ps-btn-white" disabled={!picked.length || short || Boolean(busy)} onClick={add}>{busy === "add" ? "Adding" : `Put ${found.site} on the board`}</button>
            <p>Read once a day for {found.checks} days. {free ? "Checks are free right now." : `It takes ${total.toLocaleString("en-US")} credits. What you don't use comes back when you stop.`}{short && <> You have {balance.toLocaleString("en-US")}. <Link to="/client/wallet">Add credits</Link></>}</p>
          </div>
        </div>
      )}
      {onCancel && !found && <button type="button" className="rb-link" onClick={onCancel}>Cancel</button>}
    </section>
  );
}
