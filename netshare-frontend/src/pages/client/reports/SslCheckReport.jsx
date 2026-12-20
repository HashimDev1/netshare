/** SSL_CERTIFICATE_CHECK task report (Track B). Moved unchanged from TaskDetails.jsx. */
import { Link } from "react-router-dom";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { ValidityGaugeBar } from "../../../components/client/ResultVisuals";
import { certStatusLabel, formatIssuerShort, formatSslExpiration, shortFingerprint } from "../sslMonitorView";
import { ResultEvidence } from "../ResultEvidence";
import StandardTaskShell from "./shared/StandardTaskShell";
import { REPORT_TITLES, formatDateShort, presentationBasics } from "./shared/reportContext";
import "./SslCheckReport.css";

const resolveSslStatusKey = (ssl) => {
  if (!ssl) return "pending";
  if (ssl.trusted) {
    return ssl.daysRemaining != null && Number(ssl.daysRemaining) <= 14 ? "expiring_soon" : "valid";
  }
  const err = String(ssl.trustError || ssl.error || "");
  if (/expired/i.test(err) || (ssl.daysRemaining != null && Number(ssl.daysRemaining) < 0)) return "expired";
  if (ssl.hostnameMatch === false || /hostname|mismatch|san/i.test(err)) return "hostname_mismatch";
  if (ssl.isSelfSigned) return "self_signed";
  if (/handshake|timeout|connect|unreachable/i.test(err)) return "tls_handshake_failure";
  return "untrusted";
};

const buildSslPresentation = ({ ctx, data }) => {
  const { task, result, ev, isTerminal, isDone, isFailed } = presentationBasics({ ctx, data });
  const ssl = result?.sslCheck || ev.sslCheck || null;
  const sslKey = resolveSslStatusKey(ssl);
  const tone = !isDone ? (isFailed ? "bad" : "warn") : sslKey === "valid" ? "good" : sslKey === "expiring_soon" ? "warn" : "bad";
  const statusLabel = !isTerminal
    ? "Checking TLS..."
    : isFailed && !ssl
      ? "TLS check failed"
      : certStatusLabel(sslKey);
  const expiryText = ssl
    ? formatSslExpiration({
        lastCertificateStatus: sslKey,
        lastDaysRemaining: ssl.daysRemaining,
        lastValidTo: ssl.validTo,
      })
    : "Not measured";

  let headline = "SSL & TLS verification queued";
  let summary = "Waiting for regional probe to complete TLS handshake.";
  if (ssl) {
    if (sslKey === "valid") {
      headline = "TLS certificate is valid and trusted";
      summary = `Verified certificate chain on ${ssl.hostname || task.targetUrl}${ssl.issuer ? ` issued by ${formatIssuerShort(ssl.issuer)}` : ""}. ${expiryText}.`;
    } else if (sslKey === "expired") {
      headline = `Certificate expired${ssl.daysRemaining != null && ssl.daysRemaining < 0 ? ` ${Math.abs(ssl.daysRemaining).toLocaleString()} day(s) ago` : ""} — connection untrusted`;
      summary = ssl.trustError || "Browsers will block visitors with a certificate expiration warning until the TLS certificate is renewed.";
    } else if (sslKey === "hostname_mismatch") {
      headline = "Certificate hostname mismatch detected";
      summary = ssl.trustError || "The certificate Subject Alternative Names do not match the requested domain.";
    } else if (sslKey === "self_signed") {
      headline = "Self-signed certificate detected (untrusted by browsers)";
      summary = ssl.trustError || "The server presented a self-signed certificate not issued by a publicly trusted Certificate Authority.";
    } else if (sslKey === "expiring_soon") {
      headline = `Certificate expiring soon (${ssl.daysRemaining ?? "soon"} day(s) left)`;
      summary = "Certificate chain is currently trusted, but renewal should be scheduled promptly to avoid downtime.";
    } else {
      headline = "TLS trust verification failed";
      summary = ssl.trustError || ssl.error || "Could not verify a trusted certificate chain on port 443.";
    }
  } else if (isFailed) {
    headline = "TLS verification did not complete";
    summary = task?.resultSummary?.message || "The probe could not finish the TLS handshake.";
  }

  return {
    reportTitle: REPORT_TITLES.SSL_CERTIFICATE_CHECK,
    statusLabel,
    statusTone: tone,
    executiveHeadline: headline,
    executiveSummary: summary,
    sslKey,
    ssl,
    metrics: [
      { label: "Certificate status", value: ssl ? certStatusLabel(sslKey) : statusLabel, tone },
      { label: "Expiration", value: expiryText, tone: sslKey === "valid" ? "good" : sslKey === "expiring_soon" ? "warn" : ssl ? "bad" : "neutral" },
      {
        label: "Trust verification",
        value: ssl ? (ssl.trusted ? "CA trusted" : ssl.isSelfSigned ? "Self-signed" : "Untrusted") : "Pending",
        tone: ssl?.trusted ? "good" : ssl ? "bad" : "neutral",
      },
      {
        label: "TLS handshake",
        value: ssl?.tlsHandshakeMs != null
          ? `${ssl.tlsHandshakeMs} ms${ssl.tlsProtocol ? ` · ${ssl.tlsProtocol}` : ""}`
          : (result?.latencyMs != null ? `${result.latencyMs} ms` : "Not measured"),
      },
    ],
  };
};

export default function SslCheckReport(props) {
  const { ctx, data, setActiveTab } = props;
  const { task, requestedRegion } = ctx;
  const presentation = buildSslPresentation({ ctx, data });
  const sslData = presentation.ssl;
  const limitations = presentation.sslKey === "valid" || presentation.sslKey === "expiring_soon"
    ? ["A valid TLS certificate confirms transport encryption and domain identity only—it does not assess overall application security."]
    : ["Certificate inspection checks leaf validity, expiry, issuer, SANs, and chain trust on port 443."];

  const overview = sslData ? (
    <section className="ns-report-section" aria-label="Certificate details">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
        {sslData.trusted
          ? <ShieldCheck size={16} style={{ color: "var(--ps-emerald)" }} />
          : <ShieldAlert size={16} style={{ color: "var(--ps-accent-rose)" }} />}
        <h2 className="ns-report-h2" style={{ margin: 0 }}>Certificate Details</h2>
      </div>

      <div className="ns-report-kv-grid">
        <div>
          <span className="ns-report-kv-label">Hostname</span>
          <span className="ns-report-kv-val">{sslData.hostname || task.targetUrl}</span>
        </div>
        <div>
          <span className="ns-report-kv-label">Issued To (Subject)</span>
          <span className="ns-report-kv-val">{sslData.subject || "Not extracted"}</span>
        </div>
        <div>
          <span className="ns-report-kv-label">Issued By (CA)</span>
          <span className="ns-report-kv-val">{sslData.issuer ? formatIssuerShort(sslData.issuer) : "Not extracted"}</span>
        </div>
        <div>
          <span className="ns-report-kv-label">Validity Period</span>
          <span className="ns-report-kv-val">
            {sslData.validFrom || sslData.validTo
              ? `${formatDateShort(sslData.validFrom)} → ${formatDateShort(sslData.validTo)}`
              : "Not recorded"}
          </span>
        </div>
        {Array.isArray(sslData.subjectAltNames) && sslData.subjectAltNames.length > 0 && (
          <div>
            <span className="ns-report-kv-label">Subject Alt Names ({sslData.subjectAltNames.length})</span>
            <span className="ns-report-kv-val">
              {sslData.subjectAltNames.slice(0, 4).join(", ")}
              {sslData.subjectAltNames.length > 4 ? ` (+${sslData.subjectAltNames.length - 4} more)` : ""}
            </span>
          </div>
        )}
        {sslData.fingerprintSha256 && (
          <div>
            <span className="ns-report-kv-label">SHA-256 Fingerprint</span>
            <span className="ns-report-kv-val" style={{ fontFamily: "monospace", fontSize: 12 }}>
              {shortFingerprint(sslData.fingerprintSha256)}
            </span>
          </div>
        )}
      </div>

      {sslData.daysRemaining != null && (
        <div style={{ marginTop: 16 }}>
          <ValidityGaugeBar
            daysRemaining={Number(sslData.daysRemaining)}
            totalDays={
              sslData.validFrom && sslData.validTo
                ? Math.max(1, Math.round((new Date(sslData.validTo).getTime() - new Date(sslData.validFrom).getTime()) / 86400000))
                : Math.max(90, Math.abs(Number(sslData.daysRemaining)) || 90)
            }
            warningDays={14}
            validFromLabel={formatDateShort(sslData.validFrom)}
            validToLabel={formatDateShort(sslData.validTo)}
            statusLabel={formatSslExpiration({
              lastCertificateStatus: presentation.sslKey,
              lastDaysRemaining: sslData.daysRemaining,
              lastValidTo: sslData.validTo,
            })}
          />
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
        <Link
          className="ps-btn-dark"
          to={`/client/ssl-monitors/new?url=${encodeURIComponent(task.targetUrl)}${requestedRegion ? `&region=${encodeURIComponent(requestedRegion)}` : ""}`}
        >
          Start Continuous SSL Monitoring
        </Link>
        <button type="button" className="ps-btn-dark" onClick={() => setActiveTab("evidence")}>
          Inspect Raw Certificate Record
        </button>
      </div>
    </section>
  ) : null;

  return (
    <StandardTaskShell
      {...props}
      presentation={presentation}
      overview={overview}
      details={<ResultEvidence task={task} evidence={data?.evidence} hideSummaryStrip />}
      limitations={limitations}
    />
  );
}
