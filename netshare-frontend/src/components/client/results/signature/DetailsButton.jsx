/**
 * DetailsButton: plain button for the header action row that opens the Details drawer.
 *
 * Props:
 *   section   section id to open (default: the top of the drawer)
 *   children  label (default "Details")
 *   className button class (default "ps-btn-dark")
 */
import { useDetailsDrawer } from "./useDetailsDrawer";

export default function DetailsButton({ section = "all", children = "Details", className = "ps-btn-dark" }) {
  const { open } = useDetailsDrawer();
  return (
    <button
      type="button"
      className={className}
      data-details-opener=""
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari does not focus a button on click, and the drawer returns focus to the focused element.
        event.currentTarget.focus();
        open(section);
      }}
    >
      {children}
    </button>
  );
}
