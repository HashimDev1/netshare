import { LayoutGrid, List } from "lucide-react";
import "./priceBoard.css";

export default function ViewSwitch({ value, onChange }) {
  return (
    <div className="pb-view" role="group" aria-label="Show as">
      <button type="button" aria-pressed={value === "pictures"} onClick={() => onChange("pictures")}><LayoutGrid size={16} aria-hidden="true" />Pictures</button>
      <button type="button" aria-pressed={value === "list"} onClick={() => onChange("list")}><List size={16} aria-hidden="true" />List</button>
    </div>
  );
}
