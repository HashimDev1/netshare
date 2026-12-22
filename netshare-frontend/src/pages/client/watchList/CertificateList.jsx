import { dateText } from "../overview/overviewView";
import { formatIssuerShort } from "../sslMonitorView";
import WatchList from "./WatchList";
import { calendarMarks, certificateRows, certificateSummary } from "./watchListView";

const render = (row) => (
  <>
    <span className="pb-name"><b>{row.name}</b>{row.issuer && <small>{formatIssuerShort(row.issuer)}</small>}</span>
    <span className="wl-state"><b><i aria-hidden="true" />{row.paused ? "Paused" : row.state}</b></span>
    <span className="wl-life">
      <span>{row.share != null && <><i style={{ width: `${row.share}%` }} /><em style={{ left: `${row.share}%` }} /></>}</span>
      <small>{row.expires ? `${row.left < 0 ? "Expired" : "Expires"} ${dateText(row.expires)}` : "No certificate read yet"}</small>
    </span>
    <span className="wl-number"><b>{row.left == null ? "" : Math.abs(row.left).toLocaleString("en-US")}</b><small>{row.left == null ? "" : row.left < 0 ? "days too late" : row.left === 1 ? "day left" : "days left"}</small></span>
  </>
);

const heads = (rows, now) => <><span>Address</span><span>Now</span><span className="wl-calendar" aria-hidden="true"><b>Today</b>{calendarMarks(rows[0].longest, now).filter((mark) => mark.at > 14).map((mark) => <span key={`${mark.label}${mark.at}`} style={{ left: `${mark.at}%` }}>{mark.label}</span>)}</span><span /></>;

export default function CertificateList() {
  return <WatchList variant="ssl" title="Your certificates" section="SSL certificates" api="ssl-monitors" base="/client/ssl-monitors" capability="sslCertificateMonitorEnabled" addLabel="Watch a certificate"
    empty="NetShare reads the security certificate of your website and warns you before it expires." build={certificateRows} summary={certificateSummary} heads={heads} renderRow={render} />;
}
