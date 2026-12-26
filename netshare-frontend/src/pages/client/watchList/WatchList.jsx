import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";
import ClientLayout from "../../../layouts/ClientLayout";
import "../needsYou/NeedsYou.css";
import "../priceBoard/priceBoard.css";
import "./watchList.css";

/**
 * The list every monitoring service shares: one sentence, search, and rows split by hairlines.
 * What a row shows belongs to the service.
 */
export default function WatchList({ title, section, api, base, capability, addLabel, empty, build, summary, heads, renderRow, variant, more = null }) {
  const { socket } = useSocket() || {};
  const [monitors, setMonitors] = useState(null);
  const [projects, setProjects] = useState([]);
  const [canAdd, setCanAdd] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [projectId, setProjectId] = useState("");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const { data } = await axiosInstance.get(`/${api}?limit=200`);
      if (mine !== request.current) return;
      setMonitors(data.monitors || []);
      setNow(Date.now());
      setError("");
    } catch (err) { if (mine === request.current) setError(err.response?.data?.message || "The list could not be loaded. Check your connection."); }
  }, [api]);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const poll = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => { clearTimeout(first); clearInterval(poll); };
  }, [load]);
  useEffect(() => {
    let open = true;
    axiosInstance.get(`/${api}/projects`).then(({ data }) => { if (open) setProjects(data.projects || []); }, () => {});
    axiosInstance.get("/tasks/capabilities").then(({ data }) => { if (open) setCanAdd(data?.[capability] === true); }, () => {});
    return () => { open = false; };
  }, [api, capability]);
  useEffect(() => {
    if (!socket) return undefined;
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 1200); };
    socket.on("monitor:updated", refresh);
    return () => { clearTimeout(timer); socket.off("monitor:updated", refresh); };
  }, [socket, load]);

  const rows = useMemo(() => build(monitors || [], now), [build, monitors, now]);
  const inProject = rows.filter((row) => !projectId || row.projectId === projectId);
  const query = search.trim().toLowerCase();
  const filters = [["all", "All", () => true], ["look", "Needs a look", (row) => row.look], ["paused", "Paused", (row) => row.paused]];
  const rule = filters.find(([key]) => key === filter)[2];
  const shown = inProject.filter((row) => rule(row) && (!query || `${row.name} ${row.url}`.toLowerCase().includes(query)));
  const watched = shown.filter((row) => row.watched);
  const ended = shown.filter((row) => !row.watched);
  const add = canAdd && <Link className="ps-btn-white" to={`${base}/new`}><Plus size={16} />{addLabel}</Link>;
  const list = (items) => <ul className="pb-list">{items.map((row) => <li key={row.id} className={row.watched ? undefined : "is-ended"}><Link className={`is-${row.tone}`} to={`${base}/${row.id}`}>{renderRow(row, now)}</Link></li>)}</ul>;

  return (
    <ClientLayout pageTitle={section} pageSubtitle="" fullBleed>
      <div className={`pb ny wl wl-${variant}`}>
        <header className="pb-top">
          <div><h1>{title}</h1>{monitors && <p>{rows.length ? summary(inProject) : empty}</p>}</div>
          {rows.length > 0 && more ? <div className="wl-top">{more}{add}</div> : add}
        </header>
        {!canAdd && <p className="wl-off">New monitors of this kind are switched off right now. The ones you have stay here.</p>}
        {error && <p className="ny-error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
        {!monitors && !error && <p className="pb-empty" role="status">Loading</p>}
        {rows.length > 0 && (
          <>
            {(rows.length > 1 || projects.length > 0) && (
              <div className="pb-tools">
                <label className="pb-search"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Find" aria-label="Find in this list" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
                <div className="pb-filters" role="group" aria-label="Show">
                  {filters.map(([key, label, test]) => { const count = inProject.filter(test).length; return (key === "all" || count > 0 || key === filter) && <button key={key} type="button" aria-pressed={key === filter} onClick={() => setFilter(key)}>{label}<span>{count}</span></button>; })}
                </div>
                {projects.length > 0 && (
                  <select className="ps-select" aria-label="Group" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                    <option value="">All groups</option>
                    {projects.map((project) => <option key={project._id} value={project._id}>{project.name}</option>)}
                  </select>
                )}
              </div>
            )}
            {!shown.length && <p className="pb-empty">Nothing matches. <button type="button" onClick={() => { setFilter("all"); setSearch(""); setProjectId(""); }}>Show everything</button></p>}
            {watched.length > 0 && <><div className="pb-heads" aria-hidden={typeof heads === "function" ? undefined : true}>{typeof heads === "function" ? heads(watched, now) : heads.map((head) => <span key={head}>{head}</span>)}</div>{list(watched)}</>}
            {ended.length > 0 && <details className="pb-ended" open={!watched.length}><summary>Not watched any more ({ended.length})</summary>{list(ended)}</details>}
          </>
        )}
      </div>
    </ClientLayout>
  );
}

export function RowName({ row }) {
  return <span className="pb-name"><b>{row.name}</b>{row.url !== row.name && <small>{row.url}</small>}</span>;
}
export function RowState({ row }) {
  return <span className="wl-state"><b><i aria-hidden="true" />{row.paused ? "Paused" : row.state}</b><small>{row.paused ? `${row.state.toLowerCase()} at the last check` : row.note}</small></span>;
}
