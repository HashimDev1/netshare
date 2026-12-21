/** SSL_CERTIFICATE_CHECK task report (Round 3 Track B). Shares SignatureStage & SSL helpers with SslMonitorDetails. */
import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import CheckList from "../../../components/client/results/CheckList";
import {
  SignatureStage,
  DetailsDrawer,
  DetailsButton,
  DaysLeftRing,
  Seal,
} from "../../../components/client/results/signature";
import { toneStyle } from "../../../components/client/results/tones";
import { downloadJson } from "../monitorExport.js";
import {
  SSL_SCOPE_LIMIT,
  buildSslChecks,
  certStatusLabel,
  displayTimestamp,
  formatColonFingerprint,
  formatIssuerShort,
  formatReadableDn,
  formatShortDate,
  formatShortMonthDay,
  hostMatchesSan,
  normalizeSslCert,
} from "../sslMonitorView";
import {
  buildSslRenewSentence,
  buildSslSignatureStamps,
  computeSslSealGrade,
} from "../trackBSignatureHelpers";
import { ResultEvidence } from "../ResultEvidence";
import { SslEventsCard, SslHandshakeChart, SslProbeTable } from "../monitors/ssl/SslSharedComponents";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import AdvancedExecutionDetails from "./shared/AdvancedExecutionDetails";
import HistoryTab from "./shared/HistoryTab";
import { formatService, presentationBasics } from "./shared/reportContext";
import "../SslMonitorDetails.css";
import "./SslCheckReport.css";

export default function SslCheckReport({
  data,
  id,
  ctx,
  onReload,
  onDownloadReport,
}) {
  const {
    task,
    result,
    verifiedExitRegion,
    requestedRegion,
    executedTimestamp,
    executionSource,
    executionSourceLabel,
  } = ctx;
  const { ev, isTerminal, isFailed } = presentationBasics({ ctx, data });
  const ssl = result?.sslCheck || ev.sslCheck || null;
  const cert = normalizeSslCert({ sslCheck: ssl, targetUrl: task?.targetUrl });
  const storeLabel = executionSource === "cloud" ? "platform certificate store" : "Android's certificate store";
  const sealGrade = computeSslSealGrade(cert);
  const stamps = buildSslSignatureStamps(cert);
  const renewSentence = buildSslRenewSentence(cert);
  const checks = buildSslChecks(cert, { storeLabel });
  const sans = Array.isArray(cert?.subjectAltNames) ? cert.subjectAltNames : [];
  const service = formatService(task.serviceType);
  const where = verifiedExitRegion || requestedRegion || "verified exit";
  const statusLabel = !isTerminal ? "Checking TLS…" : (isFailed && !ssl) ? "TLS check failed" : certStatusLabel(cert?.analysisStatus || cert?.certificateStatus);
  const statusTone = !isTerminal ? "warn" : (isFailed && !ssl) ? "bad" : (sealGrade?.tone || "neutral");
  const monitorHref = `/client/ssl-monitors/new?url=${encodeURIComponent(task.targetUrl)}${requestedRegion ? `&region=${encodeURIComponent(requestedRegion)}` : ""}`;

  const oneOffRun = ssl ? [{
    _id: task._id || id,
    sequence: 1,
    status: isFailed ? "failed" : "completed",
    certificateStatus: cert?.certificateStatus || (ssl.trusted ? "valid" : "untrusted"),
    analysisStatus: cert?.analysisStatus || null,
    daysRemaining: cert?.daysRemaining ?? null,
    issuer: cert?.issuer || null,
    tlsHandshakeMs: cert?.tlsHandshakeMs ?? (Number.isFinite(result?.latencyMs) ? result.latencyMs : null),
    tlsProtocol: cert?.tlsProtocol || null,
    fingerprintSha256: cert?.fingerprintSha256 || null,
    nodeRegion: verifiedExitRegion || requestedRegion || "",
    completedAt: executedTimestamp || task.createdAt,
    errorReason: cert?.errorReason || null,
  }] : [];

  const events = executedTimestamp ? [{
    id: "checked",
    title: ssl ? statusLabel : "TLS check submitted",
    sub: executionSourceLabel || null,
    time: formatShortMonthDay(executedTimestamp),
    tone: statusTone,
  }] : [];

  const pills = [
    { id: "checks", tone: statusTone, label: `${statusLabel} · view checks`, drawerSection: "checks" },
    { id: "not-tested", tone: "neutral", label: "Not tested: ciphers & revocation", drawerSection: "not-tested" },
  ];

  const drawerSections = [
    { id: "checks", title: "Certificate checks", content: <CheckList checks={checks} emptyText="No checks were reported." /> },
    {
      id: "subject",
      title: "Subject & SANs",
      content: (
        <div className="r3-ssl-drawer-stack">
          <dl className="rp-ssl-dl">
            <dt>Issued to</dt><dd>{cert?.subject ? formatReadableDn(cert.subject) : (cert?.hostname || task.targetUrl)}</dd>
            {cert?.subject && (<><dt>Full Subject DN</dt><dd>{cert.subject}</dd></>)}
            <dt>Fingerprint</dt><dd style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}>{cert?.fingerprintSha256 || "Not recorded"}</dd>
          </dl>
          {sans.length > 0 && (
            <ul className="rp-ssl-chips">
              {sans.map((san) => (
                <li key={san} className={`rp-ssl-chip${hostMatchesSan(cert?.hostname, san) ? " is-hi" : ""}`}>{san}</li>
              ))}
            </ul>
          )}
        </div>
      ),
    },
    {
      id: "issuer",
      title: "Issuer chain",
      content: (
        <dl className="rp-ssl-dl">
          <dt>Issuer</dt><dd>{cert?.issuer ? formatIssuerShort(cert.issuer) : "Not recorded"}</dd>
          {cert?.issuer && (<><dt>Full Issuer DN</dt><dd>{cert.issuer}</dd></>)}
          <dt>Chain trusted</dt><dd>{cert?.chainTrusted === true ? "Yes" : cert?.chainTrusted === false ? "No" : "Not measured"}</dd>
          <dt>Self-signed</dt><dd>{cert?.isSelfSigned === true ? "Yes" : cert?.isSelfSigned === false ? "No" : "Not measured"}</dd>
        </dl>
      ),
    },
    {
      id: "events",
      title: "Events",
      content: (
        <div className="r3-ssl-drawer-stack">
          <SslEventsCard items={events} emptyText="One-off check — start continuous monitoring to track renewals and issuer changes." />
          {ssl && <Link className="ps-btn-dark" to={monitorHref}>Start SSL monitoring</Link>}
        </div>
      ),
    },
    {
      id: "history",
      title: "Handshake & execution",
      content: (
        <div className="r3-ssl-drawer-stack">
          <SslHandshakeChart runs={oneOffRun} title="TLS handshake time" />
          <SslProbeTable runs={oneOffRun} defaultRegion={verifiedExitRegion || requestedRegion || ""} />
          <HistoryTab task={task} result={result} data={data} />
          <AdvancedExecutionDetails task={task} id={id} ctx={ctx} />
        </div>
      ),
    },
    {
      id: "not-tested",
      title: "Not tested",
      content: (
        <p className="r3-ssl-not-tested">
          NetShare checks the live certificate, expiry date, hostname match, chain trust, and TLS version. It does <strong>not</strong> test cipher suites, key exchange parameters, or CRL/OCSP revocation — this is <strong>not</strong> an SSL Labs server grade.
        </p>
      ),
    },
    {
      id: "evidence",
      title: "Evidence & raw data",
      content: <ResultEvidence task={task} evidence={data?.evidence} />,
    },
  ];

  return (
    <div className="r3-ssl-wrap">
      <div className="r3-back-row" style={{ marginBottom: 10 }}>
        <Link to="/client/tasks" className="r3-back-link">
          <ArrowLeft size={14} aria-hidden="true" /> My Tasks
        </Link>
      </div>

      <SignatureStage
        eyebrow={[service, cert?.hostname || task.targetUrl, where]}
        title="Certificate health"
        actions={
          <>
            <ReportHeaderActions
              task={task}
              id={id}
              ctx={ctx}
              onReload={onReload}
              onDownloadReport={onDownloadReport}
              extraFormats={["html", "md"]}
              showAssistantActions={ctx.hasCompletedResult}
              title={`${service}: ${task.targetUrl}`}
              objective={`Analyze ${service} findings for ${task.targetUrl} from ${where}.`}
              askAiPrompt={`Explain the ${service} findings for ${task.targetUrl} (${where}) and recommend next steps.`}
              onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
            />
            {ssl && <Link className="ps-btn-dark" style={{ height: 34, display: "inline-flex", alignItems: "center", textDecoration: "none", fontSize: 12.5 }} to={monitorHref}>Start monitoring</Link>}
            <DetailsButton className="ps-btn-dark" />
          </>
        }
        visual={
          <div className="r3-ssl-cert">
            <h3>ISSUED TO</h3>
            <p className="r3-ssl-cn">{cert?.hostname || task.targetUrl}</p>
            {sans.length > 0 && (
              <p className="r3-ssl-sans">
                also {sans.slice(0, 3).join(", ")}{sans.length > 3 ? ` +${sans.length - 3} more` : ""}
              </p>
            )}
            <dl className="r3-ssl-dl">
              <dt>Issued by</dt><dd>{cert?.issuer ? formatIssuerShort(cert.issuer) : "Not recorded"}</dd>
              <dt>Valid</dt><dd>{cert?.validFrom && cert?.validTo ? `${formatShortDate(cert.validFrom)} → ${formatShortDate(cert.validTo)}` : "Not recorded"}</dd>
              <dt>Protocol</dt><dd>{cert?.tlsProtocol || "Not measured"}</dd>
              <dt>Fingerprint</dt><dd className="r3-ssl-mono">{cert?.fingerprintSha256 ? formatColonFingerprint(cert.fingerprintSha256) : "Not recorded"}</dd>
            </dl>
            {sealGrade && (
              <div className="r3-ssl-seal-pos">
                <Seal value={sealGrade.value} tone={sealGrade.tone} caption="cert health" />
              </div>
            )}
          </div>
        }
        verdict={{
          lead: renewSentence,
          sub: executedTimestamp ? `Checked ${displayTimestamp(executedTimestamp)} · ${storeLabel}` : "Waiting for TLS check.",
        }}
        side={
          <div className="r3-ssl-side">
            <DaysLeftRing
              daysLeft={cert?.daysRemaining ?? null}
              validFrom={cert?.validFrom ?? null}
              validTo={cert?.validTo ?? null}
              caption={cert?.validTo ? `Expires ${formatShortDate(cert.validTo)}` : null}
            />
            {stamps.length > 0 && (
              <div className="r3-ssl-stamps" aria-label="Certificate status checks">
                {stamps.map((s) => (
                  <span key={s.label} className="r3-ssl-stamp" style={toneStyle(s.tone)}>{s.label}</span>
                ))}
              </div>
            )}
          </div>
        }
        pills={pills}
        footnote={SSL_SCOPE_LIMIT}
      />

      <DetailsDrawer title="Certificate details" sections={drawerSections} />
    </div>
  );
}
