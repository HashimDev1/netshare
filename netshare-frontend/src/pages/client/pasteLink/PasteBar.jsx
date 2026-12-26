import { useId, useState } from "react";
import { ClipboardPaste, Link2, LoaderCircle, X } from "lucide-react";
import "./pasteLink.css";

/** One field for a link with a Paste button. `onSubmit` is optional, so the same field works inside a larger form. */
export default function PasteBar({ value, onChange, label, placeholder = "https://shop.com/earbuds", action, busyText, busy = false, disabled = false, onRemove = null, onPasteText = null }) {
  const id = useId();
  const [denied, setDenied] = useState(false);
  const take = (text) => { if (onPasteText) onPasteText(text); else onChange(text.trim()); };
  const paste = async () => {
    // A browser may refuse to read the clipboard. Then the client pastes by hand.
    try { take(await navigator.clipboard.readText()); setDenied(false); } catch { setDenied(true); document.getElementById(id)?.focus(); }
  };
  return (
    <div className="pl-field">
      <label htmlFor={id}>{label}</label>
      <div className="pl-bar">
        <Link2 size={18} aria-hidden="true" />
        <input id={id} type="text" inputMode="url" autoComplete="off" spellCheck="false" placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)}
          onPaste={(event) => { if (onPasteText) { event.preventDefault(); onPasteText(event.clipboardData.getData("text")); } }} />
        {value ? <button type="button" className="pl-icon" aria-label="Clear the link" onClick={() => onChange("")}><X size={16} /></button> : <button type="button" className="pl-paste" onClick={paste}><ClipboardPaste size={15} aria-hidden="true" />Paste</button>}
        {onRemove && <button type="button" className="pl-remove" onClick={onRemove}>Remove</button>}
        {action && <button type="submit" className="ps-btn-white" disabled={disabled || busy}>{busy && <LoaderCircle className="ny-spin" size={16} aria-hidden="true" />}{busy ? busyText : action}</button>}
      </div>
      {denied && <p className="pl-hint" role="status">Your browser doesn't allow the button. Press Ctrl+V in the field.</p>}
    </div>
  );
}
