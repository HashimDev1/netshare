import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";
import useMonitorLive from "../live/useMonitorLive";

const NONE = [];

/**
 * Loads one monitor, keeps it live, and runs the actions every service has.
 * `read` gets axios and the address of the monitor and returns the data of the page; keep it stable.
 */
export default function useOverview({ api, id, read, relatedIds = NONE, latestOf }) {
  const { socket, isConnected } = useSocket() || {};
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const request = useRef(0);
  const base = `/${api}/${encodeURIComponent(id)}`;

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await read(axiosInstance, base);
      if (mine !== request.current) return;
      setData(next);
      setError("");
    } catch (err) {
      if (mine === request.current) setError(err.response?.status === 404 ? "This monitor doesn't exist, or it was deleted." : err.response?.data?.message || "The results could not be loaded. Check your connection.");
    }
  }, [base, read]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  const monitor = data?.monitor || null;
  const related = useMemo(() => relatedIds.map(String), [relatedIds]);
  const live = useMonitorLive({ monitorId: id, monitor, socket, connected: isConnected, refresh: load, latestSequence: data ? latestOf(data) : null, relatedIds: related });

  const act = async (work, done) => {
    setBusy(true);
    setMessage("");
    try {
      await work();
      setMessage(done);
      return true;
    } catch (err) {
      setMessage(err.response?.data?.message || "That didn't work. Try again.");
      return false;
    } finally {
      await load();
      setBusy(false);
    }
  };
  const actions = {
    check: () => act(() => axiosInstance.post(`${base}/check-now`), "Checking now."),
    pause: () => act(() => axiosInstance.put(`${base}/pause`), "Paused. No checks run until you resume."),
    resume: () => act(() => axiosInstance.put(`${base}/resume`), "Checks run again."),
    stop: () => act(() => axiosInstance.delete(base), "Stopped. The unused credits are back in your wallet."),
  };
  return { data, monitor, error, busy, message, live, load, actions, act };
}
