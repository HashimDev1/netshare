import Picture from "./Picture";
import "./pasteLink.css";

export default function PictureGrid({ pictures }) {
  return (
    <ul className="pl-pictures">
      {pictures.map((picture) => <li key={picture.url}><a href={picture.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${picture.text || "this picture"} in a new tab`}><Picture src={picture.url} alt="" />{picture.text && <span>{picture.text}</span>}</a></li>)}
    </ul>
  );
}
