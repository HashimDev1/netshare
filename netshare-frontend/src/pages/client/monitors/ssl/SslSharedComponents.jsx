import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import ResultVerdict from '../../../../components/client/results/ResultVerdict';
import CheckList from '../../../../components/client/results/CheckList';
import Timeline from '../../../../components/client/results/Timeline';
import LineChart from '../../../../components/client/results/LineChart';
import {
  buildSslChecks,
  buildSslVerdict,
  certStatusLabel,
  computeCertLifetime,
  displayTimestamp,
  formatColonFingerprint,
  formatIssuerShort,
  formatReadableDn,
  formatShortMonthDay,
  hostMatchesSan,
} from '../../sslMonitorView';
import './SslSharedComponents.css';

export function SslLifetimeBar({ cert }) {
  const life = computeCertLifetime(cert);
  if (!life) return null;

  const daysText = life.daysRemaining < 0
    ? `Expired ${Math.abs(life.daysRemaining)} day${Math.abs(life.daysRemaining) === 1 ? '' : 's'} ago`
    : life.daysRemaining === 0
      ? 'Expires today'
      : `${life.daysRemaining} day${life.daysRemaining === 1 ? '' : 's'} left`;

  return (
    <section className="rp-ssl-card" aria-label="Certificate lifetime">
      <h3 className="rp-ssl-card-title">Certificate lifetime</h3>
      <div
        className="rp-ssl-life"
        role="progressbar"
        aria-valuenow={Math.round(life.progressPct)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`Certificate lifetime elapsed: ${Math.round(life.progressPct)}%, ${daysText}`}
      >
        <i
          className={`rp-ssl-life-fill${life.tone === 'warn' ? ' is-warn' : life.tone === 'bad' ? ' is-bad' : ''}`}
          style={{ width: `${life.progressPct}%` }}
        />
        <b className="rp-ssl-life-marker" style={{ left: `${life.progressPct}%` }} title={`Today · ${daysText}`} />
      </div>
      <div className="rp-ssl-life-labels">
        <span>Issued {life.validFromLabel}</span>
        <span><strong>Today · {daysText}</strong></span>
        <span>Expires {life.validToLabel}</span>
      </div>
    </section>
  );
}

export function SslCertificateCard({ cert, title = 'Certificate', showFullMeta = false, showAllSans = false }) {
  const [copied, setCopied] = useState(false);
  if (!cert) return null;

  const sans = Array.isArray(cert.subjectAltNames) ? cert.subjectAltNames : [];
  const shownSans = showAllSans ? sans : sans.slice(0, 12);
  const remainingSans = sans.length - shownSans.length;
  const fullFp = cert.fingerprintSha256 || '';
  const shortFp = formatColonFingerprint(fullFp);

  const handleCopy = async () => {
    if (!fullFp) return;
    try {
      await navigator.clipboard.writeText(fullFp);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="rp-ssl-card" aria-label={title}>
      <h3 className="rp-ssl-card-title">{title}</h3>
      <dl className="rp-ssl-dl">
        <dt>Issued to</dt>
        <dd title={cert.subject || ''}>{cert.subject ? formatReadableDn(cert.subject) : (cert.hostname || 'Not recorded')}</dd>
        {showFullMeta && cert.subject && (
          <>
            <dt>Full Subject DN</dt>
            <dd>{cert.subject}</dd>
          </>
        )}
        <dt>Issuer</dt>
        <dd title={cert.issuer || ''}>{cert.issuer ? formatIssuerShort(cert.issuer) : 'Not recorded'}</dd>
        {showFullMeta && cert.issuer && (
          <>
            <dt>Full Issuer DN</dt>
            <dd>{cert.issuer}</dd>
          </>
        )}
        <dt>Protocol</dt>
        <dd>{cert.tlsProtocol || 'Not measured'}</dd>
        {showFullMeta && (
          <>
            <dt>Valid from</dt>
            <dd>{displayTimestamp(cert.validFrom)}</dd>
            <dt>Valid to</dt>
            <dd>{displayTimestamp(cert.validTo)}</dd>
            <dt>Handshake</dt>
            <dd>{Number.isFinite(cert.tlsHandshakeMs) ? `${cert.tlsHandshakeMs} ms` : 'Not measured'}</dd>
          </>
        )}
        <dt>Fingerprint</dt>
        <dd>
          {fullFp ? (
            <span className="rp-ssl-fp-row">
              <span title={fullFp}>{shortFp}</span>
              <button
                type="button"
                className="rp-ssl-copy-btn"
                onClick={handleCopy}
                aria-label="Copy full SHA-256 fingerprint"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </span>
          ) : (
            'Not recorded'
          )}
        </dd>
      </dl>

      {sans.length > 0 && (
        <>
          <p className="rp-ssl-san-label">Also covers:</p>
          <ul className="rp-ssl-chips">
            {shownSans.map(san => (
              <li
                key={san}
                className={`rp-ssl-chip${hostMatchesSan(cert.hostname, san) ? ' is-hi' : ''}`}
              >
                {san}
              </li>
            ))}
            {remainingSans > 0 && <li className="rp-ssl-chip">+{remainingSans} more</li>}
          </ul>
        </>
      )}
    </section>
  );
}

export function SslEventsCard({ items = [], emptyText = 'No certificate changes or failures recorded yet.' }) {
  return (
    <section className="rp-ssl-card" aria-label="Events">
      <Timeline title="Events" items={items} emptyText={emptyText} />
    </section>
  );
}

export function SslOverviewLayout({
  cert,
  lastCheckText = null,
  storeLabel = "Android's certificate store",
  events = [],
  eventsEmptyText = 'No certificate changes or failures recorded yet.',
  children = null,
}) {
  const verdict = buildSslVerdict({ cert, lastCheckText });
  const checks = buildSslChecks(cert, { storeLabel });
  const scoreProps = verdict.grade?.isLetterGrade
    ? { value: verdict.grade.value, label: 'cert health', tone: verdict.grade.tone }
    : null;
  const inlineGrade = verdict.grade && !verdict.grade.isLetterGrade ? verdict.grade.display : null;

  return (
    <div className="rp-ssl-stack">
      <ResultVerdict
        tone={verdict.tone}
        headline={verdict.headline}
        explanation={verdict.explanation}
        score={scoreProps}
        grade={inlineGrade}
        chips={verdict.chips}
      />

      <SslLifetimeBar cert={cert} />

      <div className="rp-ssl-two">
        <div className="rp-ssl-card">
          <CheckList title="Checks" checks={checks} emptyText="No checks were reported." />
        </div>

        <div className="rp-ssl-stack">
          <SslCertificateCard cert={cert} />
          <SslEventsCard items={events} emptyText={eventsEmptyText} />
        </div>
      </div>

      {children}
    </div>
  );
}

export function SslHandshakeChart({ runs = [], title = 'TLS handshake time' }) {
  const ordered = [...runs].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
  const values = ordered.map(r => (Number.isFinite(r.tlsHandshakeMs) ? r.tlsHandshakeMs : null));
  const labels = ordered.map(r => formatShortMonthDay(r.completedAt || r.scheduledAt) || `#${r.sequence}`);
  const measuredCount = values.filter(v => v != null).length;

  return (
    <section className="rp-ssl-card" aria-label={title}>
      <div className="rp-ssl-card-head">
        <h3 className="rp-ssl-card-title">{title}</h3>
        <span className="rp-ssl-card-meta">{measuredCount} measured check(s)</span>
      </div>
      <LineChart
        values={values}
        labels={labels}
        formatValue={v => `${Math.round(v)} ms`}
      />
    </section>
  );
}

const probeToneClass = row => {
  const key = row.analysisStatus || row.certificateStatus || row.status;
  if (['valid', 'renewed', 'completed'].includes(key) && row.status !== 'failed') return 'is-good';
  if (['expiring_soon', 'changed', 'queued', 'running'].includes(key)) return 'is-warn';
  if (['expired', 'untrusted', 'hostname_mismatch', 'untrusted_chain', 'self_signed', 'failed', 'tls_handshake_failure', 'unreachable'].includes(key)) return 'is-bad';
  return '';
};

export function SslProbeTable({
  runs = [],
  defaultRegion = '',
  page = 1,
  pageSize = 25,
  onPageChange = null,
  headerRight = null,
}) {
  const slice = runs.slice((page - 1) * pageSize, page * pageSize);
  const totalPages = Math.max(1, Math.ceil(runs.length / pageSize));

  return (
    <section className="rp-ssl-card" aria-label="Probe history">
      <div className="rp-ssl-card-head">
        <h3 className="rp-ssl-card-title">Probe history</h3>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="rp-ssl-card-meta">{runs.length} recorded check(s)</span>
          {headerRight}
        </div>
      </div>

      {runs.length === 0 ? (
        <p className="rp-ssl-empty">No SSL probe runs have completed yet.</p>
      ) : (
        <>
          <div className="rp-ssl-table-wrap">
            <table className="rp-ssl-table">
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Time</th>
                  <th>Region</th>
                  <th>Verdict</th>
                  <th>Days left</th>
                  <th>Issuer</th>
                  <th>Handshake</th>
                  <th>Protocol</th>
                  <th>Fingerprint / Notes</th>
                </tr>
              </thead>
              <tbody>
                {slice.map(row => {
                  const statusKey = row.analysisStatus || row.certificateStatus || row.status;
                  const failed = row.status === 'failed' || ['expired', 'untrusted', 'hostname_mismatch', 'untrusted_chain', 'self_signed', 'tls_handshake_failure', 'unreachable'].includes(statusKey);
                  return (
                    <tr key={`${row._id || row.sequence}-${row.status}`} className={failed ? 'is-failed' : undefined}>
                      <td>#{row.sequence}</td>
                      <td>{displayTimestamp(row.completedAt || row.scheduledAt)}</td>
                      <td>{row.nodeRegion || row.region || defaultRegion || '—'}</td>
                      <td><span className={`rp-ssl-pill ${probeToneClass(row)}`}>{certStatusLabel(statusKey)}</span></td>
                      <td>{row.daysRemaining != null ? `${row.daysRemaining} d` : 'Not measured'}</td>
                      <td>{row.issuer ? formatIssuerShort(row.issuer) : 'Not recorded'}</td>
                      <td>{Number.isFinite(row.tlsHandshakeMs) ? `${row.tlsHandshakeMs} ms` : 'Not measured'}</td>
                      <td>{row.tlsProtocol || 'Not measured'}</td>
                      <td className="rp-ssl-table-notes">
                        {row.fingerprintSha256 && <code title={row.fingerprintSha256}>{formatColonFingerprint(row.fingerprintSha256)}</code>}
                        {row.errorReason && <span className="rp-ssl-error-note">{row.errorReason}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {runs.length > pageSize && onPageChange && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
              <button type="button" className="ps-btn-dark" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</button>
              <span className="rp-ssl-card-meta">Page {page} of {totalPages}</span>
              <button type="button" className="ps-btn-dark" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>Next</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
