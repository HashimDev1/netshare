/**
 * DetailsDrawer: right-side panel with everything that is not on the first screen
 * (evidence, history, raw data, execution details, AI insight).
 *
 * Props:
 *   sections  array of { id, title, content?, evidence?, tone? }.
 *             content   any node
 *             evidence  props for EvidenceDisclosure ({ data, rawText, methodNotes, limitations, ... }), shown under content
 *             Empty entries (no content and no evidence) are left out.
 *   title     heading (default "Details")
 *
 * It opens when the address has ?details=<section id>; use FindingPill, DetailsButton or
 * useDetailsDrawer().open(id). An unknown id opens the drawer at the top.
 * Uses the native modal <dialog>: the page behind is inert. Tab stays inside, Escape closes, and focus
 * returns to the button that opened it.
 */
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import "./signature.css";
import EvidenceDisclosure from "../EvidenceDisclosure";
import { useDetailsDrawer } from "./useDetailsDrawer";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

// checkVisibility also knows the content of a closed <details>, which still has a size.
const isVisible = (element) => (element.checkVisibility ? element.checkVisibility() : element.getClientRects().length > 0);

export default function DetailsDrawer({ sections = [], title = "Details" }) {
  const { section, isOpen, close } = useDetailsDrawer();
  const dialogRef = useRef(null);
  const openerRef = useRef(null);
  const closeRef = useRef(null);
  const list = (Array.isArray(sections) ? sections : []).filter((item) => item && item.id && (item.content || item.evidence));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return undefined;
    const active = document.activeElement;
    openerRef.current = active && active !== document.body ? active : null;
    if (!dialog.open) dialog.showModal();
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
      // Opened from a link: there is no opener, so use a button on the page that leads to the drawer.
      const opener = openerRef.current?.isConnected ? openerRef.current : document.querySelector("[data-details-opener]");
      opener?.focus();
    };
  }, [isOpen]);

  // Runs after the dialog is open, and again when a link inside it points to another section.
  useEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current;
    const target = [...dialog.querySelectorAll("[data-details-section]")].find((node) => node.dataset.detailsSection === section);
    if (!target) return;
    target.querySelector("h3")?.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }, [isOpen, section]);

  // Two guards, before the first and after the last element, keep Tab inside. The browser decides what lies
  // between them, so closed sections and scroll areas need no special handling.
  const onStartGuard = (event) => {
    const cameFromInside = dialogRef.current.contains(event.relatedTarget);
    const nodes = [...dialogRef.current.querySelectorAll(FOCUSABLE)].filter((node) => !node.dataset.focusGuard && isVisible(node));
    (cameFromInside ? nodes[nodes.length - 1] : closeRef.current)?.focus();
  };

  return (
    <dialog
      ref={dialogRef}
      className="ns-sig-drawer"
      aria-labelledby="ns-sig-drawer-title"
      onCancel={(event) => {
        // Escape. The address decides whether the drawer is open, so close it there.
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) close();
      }}
    >
      {isOpen && (
        <div className="ns-sig-drawer-panel">
          <span tabIndex={0} data-focus-guard="start" onFocus={onStartGuard} />
          <header className="ns-sig-drawer-head">
            <h2 id="ns-sig-drawer-title">{title}</h2>
            <button ref={closeRef} type="button" className="ns-sig-drawer-close" onClick={close} aria-label={`Close ${title.toLowerCase()}`}>
              <X size={18} aria-hidden="true" />
            </button>
          </header>
          <div className="ns-sig-drawer-body">
            {list.map((item) => (
              <section key={item.id} className="ns-sig-drawer-card" data-details-section={item.id} aria-labelledby={`ns-sig-section-${item.id}`}>
                <h3 id={`ns-sig-section-${item.id}`} tabIndex={-1}>{item.title}</h3>
                {item.content}
                {item.evidence && <EvidenceDisclosure {...item.evidence} />}
              </section>
            ))}
            {list.length === 0 && <p className="ns-sig-note">No further details were recorded for this run.</p>}
          </div>
          <span tabIndex={0} data-focus-guard="end" onFocus={() => closeRef.current?.focus()} />
        </div>
      )}
    </dialog>
  );
}
