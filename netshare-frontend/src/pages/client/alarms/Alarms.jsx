import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";
import ClientLayout from "../../../layouts/ClientLayout";
import { clock } from "../live/format";
import { describeAlarms } from "./alarmsView";
import "../needsYou/NeedsYou.css";
import "../incident/UptimeIncident.css";
import "../priceBoard/priceBoard.css";
import "./alarms.css";

const CHOICES = [
  { value: true, title: "Look from other places first", text: "The alarm comes up to 90 seconds later. False alarms stay here." },
  { value: false, title: "Send every failure", text: "The alarm comes at once, also when only one phone had a bad moment." },
];

export default function Alarms() {
  const { socket } = useSocket() || {};
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await axiosInstance.get("/uptime-monitors/alarms");
      setData(res.data);
      setError("");
    } catch (err) { setError(err.response?.data?.message || "The alarms could not be loaded. Check your connection."); }
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const poll = setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => { clearTimeout(first); clearInterval(poll); };
  }, [load]);
  useEffect(() => {
    if (!socket) return undefined;
    socket.on("monitor:updated", load);
    return () => socket.off("monitor:updated", load);
  }, [socket, load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  const choose = async (confirmFirst) => {
    setSaving(true);
    try {
      await axiosInstance.put("/uptime-monitors/alarms", { confirmFirst });
      setMessage("Saved for all your websites.");
      await load();
    } catch (err) { setMessage(err.response?.data?.message || "That didn't work. Try again."); }
    finally { setSaving(false); }
  };

  const words = data && describeAlarms(data);
  return (
    <ClientLayout pageTitle="Alarms" pageSubtitle="Uptime monitors" fullBleed>
      <div className="pb ny al">
        <p className="ny-toast" role="status">{message}</p>
        <Link className="in-back" to="/client/uptime-monitors"><ArrowLeft size={16} />Uptime monitors</Link>
        {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
        {!data && !error && <p className="pb-empty" role="status">Loading</p>}
        {words && (
          <>
            <header className="pb-top"><div><h1>{words.title}</h1><p>{words.lead}</p></div></header>
            {words.groups.map((group) => (
              <section key={group.title} className={`al-group is-${group.tone}`}>
                <h2><i aria-hidden="true" />{group.title}</h2>
                <ul>
                  {group.rows.map((row) => (
                    <li key={row.id}>
                      <Link to={row.to}>
                        <time dateTime={new Date(row.at).toISOString()}>{clock(row.at)}</time>
                        <span><b>{row.name}</b><small>{row.place}</small></span>
                        <span>{row.others}</span>
                        <strong>{row.result}</strong>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {!data.alarms.length && <p className="pb-empty">{data.watching ? "No check failed in the last seven days." : <>Watch a website first. <Link to="/client/uptime-monitors/new">Watch a website</Link></>}</p>}
            {data.watching > 0 && (
              <fieldset className="al-choice" disabled={saving}>
                <legend>When a check fails</legend>
                {CHOICES.map((choice) => (
                  <label key={String(choice.value)}>
                    <input type="radio" name="confirm" checked={data.confirmFirst === choice.value} onChange={() => choose(choice.value)} />
                    <span><b>{choice.title}</b><small>{choice.text}</small></span>
                  </label>
                ))}
              </fieldset>
            )}
          </>
        )}
      </div>
    </ClientLayout>
  );
}
