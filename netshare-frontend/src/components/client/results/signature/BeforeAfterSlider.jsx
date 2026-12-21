/**
 * BeforeAfterSlider: two versions on top of each other with a handle that reveals one or the other.
 *
 * Props:
 *   before, after            nodes (image, frame, text). Both must be real, stored content.
 *   beforeLabel, afterLabel  captions, e.g. "Saved 12 Dec" / "Now"
 *   initial                  start position in percent (default 50)
 *   label                    accessible name of the handle
 *   missingText              shown when one side was not stored
 *
 * Drag anywhere on the picture, or focus the handle and use the arrow keys, Page Up / Down, Home and End.
 */
import { useRef, useState } from "react";
import { MoveHorizontal } from "lucide-react";
import "./signature.css";
import { clampSlider, sliderFromKey, sliderFromPointer } from "./signatureMath";

export default function BeforeAfterSlider({
  before,
  after,
  beforeLabel = "Before",
  afterLabel = "After",
  initial = 50,
  label = "Compare before and after",
  missingText = "There is no earlier version to compare with yet.",
}) {
  const [position, setPosition] = useState(() => clampSlider(initial));
  const paneRef = useRef(null);

  if (!before || !after) {
    return (
      <div className="ns-sig-compare is-single">
        {before || after}
        <p className="ns-sig-note">{missingText}</p>
      </div>
    );
  }

  const moveTo = (event) => {
    const next = sliderFromPointer(event.clientX, paneRef.current.getBoundingClientRect());
    if (next !== null) setPosition(next);
  };

  return (
    <div className="ns-sig-compare">
      <div
        ref={paneRef}
        className="ns-sig-compare-pane"
        style={{ "--ns-sig-at": `${position}%` }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          moveTo(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) moveTo(event);
        }}
      >
        <div className="ns-sig-compare-after">{after}</div>
        <div className="ns-sig-compare-before">{before}</div>
        <div
          className="ns-sig-compare-handle"
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={position}
          aria-valuetext={`${position}% ${beforeLabel}, ${100 - position}% ${afterLabel}`}
          onKeyDown={(event) => {
            const next = sliderFromKey(event.key, position);
            if (next === null) return;
            event.preventDefault();
            setPosition(next);
          }}
        >
          <span aria-hidden="true"><MoveHorizontal size={16} /></span>
        </div>
      </div>
      <p className="ns-sig-compare-labels"><span>{beforeLabel}</span><span>{afterLabel}</span></p>
    </div>
  );
}
