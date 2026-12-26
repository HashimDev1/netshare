import { useState } from "react";
import { ImageOff } from "lucide-react";

/** A picture from another website. When it can't be loaded, a quiet sign takes its place. */
export default function Picture({ src, alt = "" }) {
  const [failed, setFailed] = useState(null);
  if (!src || failed === src) return <span className="pl-nopic"><ImageOff size={22} aria-hidden="true" /></span>;
  return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(src)} />;
}
