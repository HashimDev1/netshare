import { useState } from "react";
import { ImageOff } from "lucide-react";

/** The picture inside PhoneFrame and BrowserFrame: a real screenshot, or one honest line. */
export default function FrameImage({ src = null, alt, loading = false, missingText }) {
  const [failedSrc, setFailedSrc] = useState(null);
  if (src && failedSrc !== src) {
    return <img src={src} alt={alt} decoding="async" draggable={false} onError={() => setFailedSrc(src)} />;
  }
  let text = missingText;
  if (src) text = "The screenshot could not be loaded";
  else if (loading) text = "Loading the screenshot…";
  return (
    <div className="ns-sig-frame-empty">
      <ImageOff size={20} aria-hidden="true" />
      <p>{text}</p>
    </div>
  );
}
