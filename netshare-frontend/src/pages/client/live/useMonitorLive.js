import { useCallback, useEffect, useRef, useState } from "react";
import { describeLiveState, pollDelayMs } from "./liveInsights";

const NONE = [];

/**
 * Keeps one monitor page live.
 *
 * - Socket events move the live bar ("check started", "checking now") and load a new result at once.
 * - While the socket is down, or a check is due or running, the page asks the server on a timer instead.
 * - A hidden tab doesn't poll; it loads once when it becomes visible again.
 *
 * `refresh` must load silently and return a promise. `latestSequence` is the newest finished check.
 * `relatedIds` are other monitors whose results are shown on the same page; keep the array stable.
 */
export default function useMonitorLive({ monitorId, monitor, socket, connected, refresh, latestSequence = null, relatedIds = NONE }) {
  const [now, setNow] = useState(() => Date.now());
  const [phase, setPhase] = useState(null);
  const [source, setSource] = useState(null);
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  const load = useCallback(async () => {
    await refreshRef.current?.();
    setNow(Date.now());
  }, []);

  useEffect(() => {
    if (!socket) return undefined;
    const isOurs = (event) => String(event?.monitorId || "") === String(monitorId);
    const onActivity = (event) => {
      if (!isOurs(event)) return;
      setPhase(event.phase === "running" ? "running" : "queued");
      setSource(event.source || null);
    };
    const onUpdated = async (event) => {
      if (isOurs(event) || !event?.monitorId) {
        await load();
        setPhase(null);
      } else if (relatedIds.includes(String(event.monitorId))) await load();
    };
    // Events sent while the connection was down are lost, so catch up after a reconnect.
    const onConnect = () => void load();
    socket.on("monitor:activity", onActivity);
    socket.on("monitor:updated", onUpdated);
    socket.on("connect", onConnect);
    return () => {
      socket.off("monitor:activity", onActivity);
      socket.off("monitor:updated", onUpdated);
      socket.off("connect", onConnect);
    };
  }, [socket, monitorId, relatedIds, load]);

  const inFlight = Number(monitor?.inFlightRuns || 0) > 0;
  const activePhase = phase || (inFlight ? "queued" : null);
  const live = describeLiveState({ monitor, phase: activePhase, now });

  // The result can arrive by polling, so a finished check also ends the phase.
  const [seen, setSeen] = useState(latestSequence);
  if (latestSequence !== seen) {
    setSeen(latestSequence);
    if (phase) setPhase(null);
  }

  const ticking = live.state !== "ended" && live.state !== "paused";
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  const delay = pollDelayMs({ monitor, state: live.state, connected });
  useEffect(() => {
    if (delay == null) return undefined;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, delay);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [delay, load]);

  return { ...live, now, source, connected: Boolean(connected) };
}
