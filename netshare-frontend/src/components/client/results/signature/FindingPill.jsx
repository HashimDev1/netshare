/**
 * FindingPill: one finding as a rounded pill with a tone dot. Clicking opens the Details drawer.
 *
 * Props:
 *   tone           'good' | 'warn' | 'bad' | 'neutral'
 *   label          short plain-English finding ("4 images have no description")
 *   drawerSection  id of the drawer section with the details
 *   onClick        action instead of a drawer section ("Download CSV"); without either the pill is plain text
 *
 * The dot is never the only signal: the tone is also written out for screen readers, and the label
 * itself must say what was found.
 */
import "./signature.css";
import { normalizeTone, toneStyle } from "../tones";
import { useDetailsDrawer } from "./useDetailsDrawer";

const TONE_TEXT = { good: "Good", warn: "Needs attention", bad: "Problem", neutral: "Note" };

export default function FindingPill({ tone = "neutral", label, drawerSection = null, onClick = null }) {
  const { open } = useDetailsDrawer();
  if (!label) return null;
  const body = (
    <>
      <span className="ns-sig-dot" aria-hidden="true" />
      <span className="ns-sig-sr">{TONE_TEXT[normalizeTone(tone)]}: </span>
      <span>{label}</span>
    </>
  );
  if (onClick) return <button type="button" className="ns-sig-pill is-action" style={toneStyle(tone)} onClick={onClick}>{body}</button>;
  if (!drawerSection) return <span className="ns-sig-pill" style={toneStyle(tone)}>{body}</span>;
  return (
    <button
      type="button"
      className="ns-sig-pill is-action"
      style={toneStyle(tone)}
      data-details-opener=""
      aria-haspopup="dialog"
      onClick={(event) => {
        event.currentTarget.focus();
        open(drawerSection);
      }}
    >
      {body}
    </button>
  );
}
