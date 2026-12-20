/** SSL / TLS certificate evidence block (Track B). */
import JsonStructuredViewer from '../../../../components/client/JsonStructuredViewer';
import { displayMetric, displayDate } from '../../resultFormatting';
import { SSL_SCOPE_LIMIT, formatColonFingerprint, formatSslExpiration } from '../../sslMonitorView';
import { Metric } from '../../ResultEvidence';
import '../../monitors/ssl/SslSharedComponents.css';

export default function SslEvidence({ evidence, hideSummaryStrip = false }) {
  const ssl = evidence?.sslCheck;
  if (!ssl) return null;

  const statusKey = ssl.daysRemaining != null && ssl.daysRemaining < 0 ? 'expired' : 'valid';
  return (
    <section className="rp-ssl-card" aria-label="SSL / TLS certificate evidence">
      <div className="rp-ssl-card-head">
        <h3 className="rp-ssl-card-title">SSL / TLS Certificate Evidence</h3>
        <span className="rp-ssl-card-meta">
          {ssl.tlsProtocol || 'Protocol not measured'} · {ssl.hostname}:{ssl.port || 443}
        </span>
      </div>

      {!hideSummaryStrip && (
        <div className="ev-metrics">
          <Metric label="Trust status" value={ssl.trusted === true ? 'Trusted' : ssl.trusted === false ? 'Untrusted' : 'Not measured'} />
          <Metric
            label="Validity"
            value={formatSslExpiration({
              lastCertificateStatus: statusKey,
              lastDaysRemaining: ssl.daysRemaining,
              lastValidTo: ssl.validTo,
            })}
          />
          <Metric label="TLS handshake" value={displayMetric(ssl.tlsHandshakeMs, 'ms')} />
          <Metric label="Valid from" value={displayDate(ssl.validFrom)} />
          <Metric label="Valid until" value={displayDate(ssl.validTo)} />
        </div>
      )}

      {ssl.trustError && <div className="ev-notice" role="status">{ssl.trustError}</div>}

      <dl className="rp-ssl-dl" style={{ marginTop: 12 }}>
        <dt>Subject</dt>
        <dd>{ssl.subject || 'Not recorded'}</dd>
        <dt>Issuer</dt>
        <dd>{ssl.issuer || 'Not recorded'}</dd>
        <dt>SHA-256 fingerprint</dt>
        <dd style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}>
          {ssl.fingerprintSha256 ? (
            <span title={ssl.fingerprintSha256}>{formatColonFingerprint(ssl.fingerprintSha256)}</span>
          ) : (
            'Not recorded'
          )}
        </dd>
      </dl>

      <details className="rp-ssl-raw-details">
        <summary>Advanced Details (Certificate Technical Data)</summary>
        <div style={{ marginTop: 10 }}>
          <JsonStructuredViewer
            title="X.509 Certificate Metadata"
            data={{
              hostname: ssl.hostname,
              port: ssl.port || 443,
              tlsProtocol: ssl.tlsProtocol,
              trusted: ssl.trusted,
              chainTrusted: ssl.chainTrusted,
              hostnameMatch: ssl.hostnameMatch,
              isSelfSigned: ssl.isSelfSigned,
              subject: ssl.subject,
              issuer: ssl.issuer,
              subjectAltNames: ssl.subjectAltNames,
              validFrom: ssl.validFrom,
              validTo: ssl.validTo,
              daysRemaining: ssl.daysRemaining,
              fingerprintSha256: ssl.fingerprintSha256,
            }}
            advancedLabel="Raw Certificate JSON"
          />
        </div>
      </details>

      <p className="rp-ssl-empty" style={{ marginTop: 12, fontSize: 12.5 }}>{SSL_SCOPE_LIMIT}</p>
    </section>
  );
}
