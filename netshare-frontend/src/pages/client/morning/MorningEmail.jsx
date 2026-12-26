import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import ClientLayout from "../../../layouts/ClientLayout";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "../priceBoard/priceBoard.css";
import "./morning.css";

const API = "/content-change-monitors/morning";
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneName = (value) => String(value || "").split("/").pop().replace(/_/g, " ");

export default function MorningEmail() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setData((await axiosInstance.get(API)).data); setError(""); } catch (err) { setError(err.response?.data?.message || "The email could not be loaded. Check your connection."); }
  }, []);
  useEffect(() => { const first = setTimeout(load, 0); return () => clearTimeout(first); }, [load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  const turn = async (enabled) => {
    setBusy(true);
    try {
      setData((await axiosInstance.put(API, { enabled, timeZone: zone() })).data);
      setMessage(enabled ? "Switched on. Page changes now come once a day." : "Switched off. You get an email for each important change again.");
    } catch (err) { setMessage(err.response?.data?.message || "That didn't work. Try again."); } finally { setBusy(false); }
  };

  return (
    <ClientLayout pageTitle="Morning email" pageSubtitle="Content change" fullBleed>
      <div className="pb ny me">
        <p className="ny-toast" role="status">{message}</p>
        <Link className="in-back" to="/client/content-monitors"><ArrowLeft size={16} />Content change</Link>
        {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
        {!data && !error && <p className="pb-empty" role="status">Loading</p>}
        {data && (
          <>
            <header className="pb-top">
              <div>
                <h1>{data.enabled ? `Your email comes at 8 AM, ${zoneName(data.timeZone)} time` : "One email each morning, only with what matters"}</h1>
                <p>{data.enabled ? "On a day without an important change you get nothing." : "Now you get one email for each important page change. With this you get one a day, at 8 AM."}</p>
                {!data.emailReady && <p>Emails can&apos;t be sent right now. You still get the summary as a notification in the app.</p>}
              </div>
              <button type="button" className={data.enabled ? "ps-btn-dark" : "ps-btn-white"} disabled={busy} onClick={() => turn(!data.enabled)}>{data.enabled ? "Switch it off" : "Switch it on"}</button>
            </header>
            <article className="me-mail" aria-label="The email with the changes of the last 24 hours">
              <p className="me-from">NetShare<span>The last 24 hours</span></p>
              {data.total ? (
                <>
                  <h2>{data.title}</h2>
                  <ul>
                    {data.items.map((item) => (
                      <li key={item.id}>
                        <small>{item.site}</small>
                        <h3><Link to={item.link}>{item.headline}</Link></h3>
                        {(item.before || item.after) && <p className="me-words">{item.before && <del>{item.before}</del>} {item.after && <ins>{item.after}</ins>}</p>}
                        {item.note && <p>{item.note}</p>}
                      </li>
                    ))}
                  </ul>
                  {data.total > data.items.length && <p className="me-held">And {data.total - data.items.length} more on your <Link to="/client/content-monitors">list of pages</Link>.</p>}
                </>
              ) : <><h2>Nothing important changed</h2><p>So no email would go out.</p></>}
              {data.heldText && <p className="me-held">{data.heldText}</p>}
            </article>
          </>
        )}
      </div>
    </ClientLayout>
  );
}
