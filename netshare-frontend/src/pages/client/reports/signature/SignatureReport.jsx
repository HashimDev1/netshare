/**
 * SignatureReport: page frame shared by the task reports of this folder.
 * Back link and status, progress while the task runs, SignatureStage, an optional wide block, scope note, drawer.
 *
 * Props:
 *   ctx, task, data   as passed by TaskDetails
 *   service           service name for the breadcrumb and eyebrow
 *   status            { label, tone }
 *   stage             props for SignatureStage (eyebrow gets service, address, place and time added in front)
 *   wide              node under the two columns, full width (the performance timeline)
 *   footnote          scope note
 *   sections          DetailsDrawer sections
 *   className         page class
 */
import { Link } from "react-router-dom";
import { ArrowLeft, ExternalLink } from "lucide-react";
import "../../../../components/client/ServiceResultShell.css";
import "./SignatureReport.css";
import ToneIcon from "../../../../components/client/results/ToneIcon";
import { toneColor } from "../../../../components/client/results/tones";
import { DetailsDrawer, SignatureStage } from "../../../../components/client/results/signature";
import ExecutionProgress from "../shared/ExecutionProgress";
import { dateTimeText, hostOf, ranFromText } from "./text";

const safeHref = (url) => (/^https?:\/\//i.test(String(url || "")) ? url : null);

export default function SignatureReport({ ctx, task, data, service, status, stage, wide = null, footnote = null, sections = [], className = "" }) {
  const href = safeHref(task?.targetUrl);
  const when = dateTimeText(ctx.executedTimestamp || task?.createdAt);
  return (
    <div className={`rp-sig ${className}`}>
      <div className="ns-report-topbar">
        <nav className="ns-report-breadcrumb" aria-label="Breadcrumb">
          <Link to="/client/tasks" className="ns-report-back-link"><ArrowLeft size={13} aria-hidden="true" /> My Tasks</Link>
          <span aria-hidden="true">/</span>
          <span>{service}</span>
        </nav>
        <div className="ns-report-header-right">
          {status?.label && (
            <span className="ns-report-status" style={{ color: toneColor(status.tone) }}>
              <ToneIcon tone={status.tone} size={14} /> <span>{status.label}</span>
            </span>
          )}
          {href && (
            <a className="rp-sig-open" href={href} target="_blank" rel="noopener noreferrer" title={href}>
              Open page <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      {!ctx.isTerminal && <ExecutionProgress task={task} data={data} stages={ctx.executionStages} />}

      <SignatureStage
        {...stage}
        eyebrow={[service, hostOf(task?.targetUrl), ranFromText(ctx), when]}
      />
      {wide && <div className="rp-sig-wide">{wide}</div>}
      {footnote && <p className="ns-sig-footnote rp-sig-footnote">{footnote}</p>}
      <DetailsDrawer sections={sections} />
    </div>
  );
}
