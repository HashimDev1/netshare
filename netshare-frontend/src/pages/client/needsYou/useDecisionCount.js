import { useEffect, useState } from "react";
import axiosInstance from "../../../api/axiosInstance";
import { useSocket } from "../../../context/socketState";

const FRESH_MS = 60_000;
// The menu is mounted again on every page, so the last answer is kept here and shown at once.
let cache = { open: null, at: 0 };
const listeners = new Set();

/** Also called by the page itself, which already knows the number. */
export function setDecisionCount(open) {
  cache = { open, at: Date.now() };
  listeners.forEach((listener) => listener(open));
}

let pending = null;
const load = () => {
  pending ||= axiosInstance.get("/monitor-decisions/count").then((res) => setDecisionCount(Number(res.data?.open) || 0)).catch(() => {}).finally(() => { pending = null; });
  return pending;
};

/** Number of open items for the menu, or null while it is not known. */
export default function useDecisionCount(enabled = true) {
  const { socket } = useSocket() || {};
  const [count, setCount] = useState(cache.open);
  useEffect(() => {
    if (!enabled) return undefined;
    listeners.add(setCount);
    if (Date.now() - cache.at > FRESH_MS) void load();
    return () => { listeners.delete(setCount); };
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !socket) return undefined;
    // Several checks often finish together, so they share one request.
    let timer = null;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 1500); };
    socket.on("monitor:updated", refresh);
    socket.on("decisions:updated", refresh);
    return () => { clearTimeout(timer); socket.off("monitor:updated", refresh); socket.off("decisions:updated", refresh); };
  }, [enabled, socket]);
  return enabled ? count : null;
}
