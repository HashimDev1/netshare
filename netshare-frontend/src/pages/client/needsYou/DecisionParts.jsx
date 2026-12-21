import { useEffect, useRef, useState } from "react";
import { ChevronDown, Clock, Copy } from "lucide-react";
import { hostReport, laterOptions } from "./decisionView";

export function RemindMenu({ onChoose, disabled }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => { if (event.type === "keydown" ? event.key === "Escape" : !box.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return (
    <div className="ny-remind" ref={box}>
      <button type="button" className="ps-btn-dark" aria-expanded={open} disabled={disabled} onClick={() => setOpen((was) => !was)}><Clock size={15} />Remind me<ChevronDown size={14} /></button>
      {open && (
        <ul>
          {laterOptions().map((option) => <li key={option.id}><button type="button" onClick={() => { setOpen(false); onChoose(option.until); }}>{option.label}</button></li>)}
        </ul>
      )}
    </div>
  );
}

/** A ready message with the measured facts: `text`, or the outage of `item`. */
export function CopyReport({ item, text = hostReport(item), title = "Message for your hosting company" }) {
  const [state, setState] = useState("idle");
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState("copied"); }
    catch { setState("failed"); }
  };
  return (
    <details className="ny-report">
      <summary>{title}</summary>
      <pre>{text}</pre>
      <button type="button" className="ps-btn-dark" onClick={copy}><Copy size={14} />{state === "copied" ? "Copied" : "Copy message"}</button>
      {state === "failed" && <small role="status">Your browser didn't allow copying. Select the text instead.</small>}
    </details>
  );
}
