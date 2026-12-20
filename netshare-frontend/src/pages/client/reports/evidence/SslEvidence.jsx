/** SSL / TLS certificate evidence block (Track B). Moved unchanged from ResultEvidence.jsx. */
import JsonStructuredViewer from '../../../../components/client/JsonStructuredViewer';
import { displayMetric, displayDate } from '../../resultFormatting';
import { formatSslExpiration } from '../../sslMonitorView';
import { Metric } from '../../ResultEvidence';

export default function SslEvidence({ evidence, hideSummaryStrip = false }) {
  if (!evidence.sslCheck) return null;
  return <section className="ev-panel">
        <div className="ev-panel-heading"><h2>SSL / TLS Certificate Evidence</h2><span>{evidence.sslCheck.tlsProtocol || 'TLS'} · {evidence.sslCheck.hostname}:{evidence.sslCheck.port || 443}</span></div>
        {!hideSummaryStrip && (
          <div className="ev-metrics">
            <Metric label="Trust status" value={evidence.sslCheck.trusted ? 'Trusted' : 'Untrusted / Alert'} />
            <Metric
              label="Validity"
              value={formatSslExpiration({
                lastCertificateStatus:
                  evidence.sslCheck.daysRemaining != null && evidence.sslCheck.daysRemaining < 0
                    ? 'expired'
                    : 'valid',
                lastDaysRemaining: evidence.sslCheck.daysRemaining,
                lastValidTo: evidence.sslCheck.validTo,
              })}
            />
            <Metric label="TLS handshake" value={displayMetric(evidence.sslCheck.tlsHandshakeMs, 'ms')} />
            <Metric label="Valid from" value={displayDate(evidence.sslCheck.validFrom)} />
            <Metric label="Valid until" value={displayDate(evidence.sslCheck.validTo)} />
          </div>
        )}
        {evidence.sslCheck.daysRemaining != null && (
          <div style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
              <span>Certificate Remaining Validity</span>
              <strong>
                {formatSslExpiration({
                  lastCertificateStatus: evidence.sslCheck.daysRemaining < 0 ? 'expired' : 'valid',
                  lastDaysRemaining: evidence.sslCheck.daysRemaining,
                  lastValidTo: evidence.sslCheck.validTo,
                })}
              </strong>
            </div>
            <progress max={365} value={Math.max(0, Math.min(365, Number(evidence.sslCheck.daysRemaining) || 0))} style={{ width: '100%' }} />
          </div>
        )}
        {evidence.sslCheck.trustError && <div className="ev-notice" role="status">{evidence.sslCheck.trustError}</div>}
        <p className="ev-note" style={{ marginTop: 10 }}>Leaf X.509 certificate and platform TLS handshake verification on port 443; full OCSP/CRL revocation status is outside static probe scope.</p>
        {!hideSummaryStrip && (
          <div className="ev-table-scroll" style={{ marginTop: 12 }}>
            <table className="ev-table">
              <tbody>
                <tr><th>Subject</th><td style={{ wordBreak: 'break-all' }}>{evidence.sslCheck.subject || 'Not recorded'}</td></tr>
                <tr><th>Issuer</th><td style={{ wordBreak: 'break-all' }}>{evidence.sslCheck.issuer || 'Not recorded'}</td></tr>
                <tr><th>SHA-256 Fingerprint</th><td style={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>{evidence.sslCheck.fingerprintSha256 || 'Not recorded'}</td></tr>
              </tbody>
            </table>
          </div>
        )}
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--ps-text-secondary)' }}>Advanced Details (Certificate Technical Data)</summary>
          <div style={{ marginTop: 10 }}>
            <JsonStructuredViewer
              title="X.509 Certificate Metadata"
              data={{
                hostname: evidence.sslCheck.hostname,
                port: evidence.sslCheck.port || 443,
                tlsProtocol: evidence.sslCheck.tlsProtocol,
                trusted: evidence.sslCheck.trusted,
                subject: evidence.sslCheck.subject,
                issuer: evidence.sslCheck.issuer,
                validFrom: evidence.sslCheck.validFrom,
                validTo: evidence.sslCheck.validTo,
                daysRemaining: evidence.sslCheck.daysRemaining,
                fingerprintSha256: evidence.sslCheck.fingerprintSha256,
              }}
              advancedLabel="Raw Certificate JSON"
            />
          </div>
        </details>
      </section>;
}
