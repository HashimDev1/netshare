/**
 * ModeSwitch: segmented buttons for switching a view (e.g. "Network" / "Page load").
 *
 * Props:
 *   options   array of { id, label, disabled? }
 *   value     selected id
 *   onChange  (id) => void
 *   label     accessible group name (default "View")
 */
import "./results.css";

export default function ModeSwitch({ options = [], value, onChange, label = "View" }) {
  const list = (Array.isArray(options) ? options : []).filter((o) => o && o.id);
  if (list.length < 2) return null;
  return (
    <div className="ns-res-mode" role="group" aria-label={label}>
      {list.map((option) => (
        <button key={option.id} type="button" className="ns-res-mode-btn" aria-pressed={option.id === value}
          disabled={option.disabled} onClick={() => option.id !== value && onChange?.(option.id)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
