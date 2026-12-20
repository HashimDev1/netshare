/**
 * Timeline: vertical list of events, newest first as given by the caller.
 *
 * Props:
 *   items      array of { id?, title, sub?, time?, tone? } (tone colours the dot)
 *   title      optional heading
 *   emptyText  text when there are no items
 */
import "./results.css";
import { toneStyle } from "./tones";

export default function Timeline({ items = [], title = null, emptyText = "No events were recorded." }) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && item.title);
  return (
    <section aria-label={title || "Timeline"}>
      {title && <div className="ns-res-section-head"><h3 className="ns-res-section-title">{title}</h3></div>}
      {list.length === 0 ? (
        <p className="ns-res-empty">{emptyText}</p>
      ) : (
        <ol className="ns-res-timeline">
          {list.map((item, index) => (
            <li key={item.id ?? index} style={toneStyle(item.tone || "neutral")}>
              <span className="ns-res-timeline-dot" aria-hidden="true" />
              <div className="ns-res-timeline-body">
                <span className="ns-res-timeline-title">{item.title}</span>
                {item.sub && <span className="ns-res-timeline-sub">{item.sub}</span>}
              </div>
              {item.time && <time className="ns-res-timeline-time">{item.time}</time>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
