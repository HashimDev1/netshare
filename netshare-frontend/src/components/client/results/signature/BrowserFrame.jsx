/**
 * BrowserFrame: outline of a browser window around a real screenshot.
 *
 * Props:
 *   src, alt, loading, caption, missingText  as in PhoneFrame
 *   url                                      address shown in the bar
 *   children                                 drawn page outline instead of a screenshot; the caption must say so
 */
import "./signature.css";
import FrameImage from "./FrameImage";

export default function BrowserFrame({ src = null, alt = "Screenshot of the page", url = null, loading = false, caption = null, missingText = "Screenshot not captured on this run", children = null }) {
  return (
    <figure className="ns-sig-frame">
      <div className="ns-sig-browser">
        <div className="ns-sig-browser-bar">
          <span aria-hidden="true"><i /><i /><i /></span>
          {url && <p title={url}>{url}</p>}
        </div>
        {children || <div className="ns-sig-browser-view"><FrameImage src={src} alt={alt} loading={loading} missingText={missingText} /></div>}
      </div>
      {caption && <figcaption className="ns-sig-small">{caption}</figcaption>}
    </figure>
  );
}
