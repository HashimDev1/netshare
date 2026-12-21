import { useCallback, useState } from "react";

/** Measured width of an element, so SVG text and strokes are never stretched. */
export default function useWidth(initial = 760) {
  const [width, setWidth] = useState(initial);
  const ref = useCallback((node) => {
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.round(entry.contentRect.width))));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}
