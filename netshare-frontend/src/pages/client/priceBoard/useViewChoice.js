import { useState } from "react";

/** Remembers pictures or list per page. Storage can be blocked, then the choice lasts for this visit. */
export default function useViewChoice(key, fallback = "pictures") {
  const [view, setView] = useState(() => { try { return localStorage.getItem(key) === "list" ? "list" : localStorage.getItem(key) ? "pictures" : fallback; } catch { return fallback; } });
  return [view, (next) => { setView(next); try { localStorage.setItem(key, next); } catch { /* stays for this visit */ } }];
}
