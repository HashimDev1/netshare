/**
 * PhoneFrame: outline of a phone around a real screenshot.
 *
 * Props:
 *   src          screenshot address or object URL; without it the frame shows missingText
 *   alt          what the picture shows ("example.com on a phone in Pakistan")
 *   loading      true while the screenshot is being fetched
 *   caption      small text under the frame ("Captured 21 Dec 2026, 390 × 844")
 *   missingText  default "Screenshot not captured on this run"
 */
import "./signature.css";
import FrameImage from "./FrameImage";

export default function PhoneFrame({ src = null, alt = "Screenshot of the page on a phone", loading = false, caption = null, missingText = "Screenshot not captured on this run" }) {
  return (
    <figure className="ns-sig-frame">
      <div className="ns-sig-phone"><FrameImage src={src} alt={alt} loading={loading} missingText={missingText} /></div>
      {caption && <figcaption className="ns-sig-small">{caption}</figcaption>}
    </figure>
  );
}
