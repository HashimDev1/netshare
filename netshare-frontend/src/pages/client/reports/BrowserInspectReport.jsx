/** BROWSER_PAGE_INSPECT task report (Track A): device frame with callouts, everything else in the Details drawer. */
import { useMemo, useState } from "react";
import { Check, Copy, Download, Maximize2 } from "lucide-react";
import ServiceAiInsightCard from "../../../components/client/ServiceAiInsightCard";
import CheckList from "../../../components/client/results/CheckList";
import { toneStyle } from "../../../components/client/results/tones";
import { BrowserFrame, DetailsButton, PhoneFrame, Seal } from "../../../components/client/results/signature";
import { downloadJson } from "../monitorExport.js";
import BrowserPageInspectResult from "../BrowserPageInspectResult.jsx";
import {
  buildBrowserHealthChecks,
  buildStructuredInspectionModel,
  gradeBrowserHealth,
  prepareBrowserPageInspectResult,
} from "../browserPageInspectView.js";
import ReportHeaderActions from "./shared/ReportHeaderActions";
import { formatService, presentationBasics } from "./shared/reportContext";
import SignatureReport from "./signature/SignatureReport";
import {
  buildBrowserCallouts,
  buildBrowserInspectVerdict,
  buildBrowserPills,
  isPhoneViewport,
  missingScreenshotText,
  rendererLimits,
} from "./signature/browserInspectSignature";
import { hostOf, runStatus } from "./signature/text";
import { useTaskImage } from "./signature/useTaskImage";
import "./BrowserInspectReport.css";

function Callouts({ items, label }) {
  return (
    <ul className="rp-bpi-callouts" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} className="rp-bpi-callout" style={toneStyle(item.tone)} title={item.title}>
          <strong>{item.title}</strong>
          {item.detail && <span>{item.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Phone captures get a phone with callouts on both sides. Wide captures would be cut off there, so they get a window. */
function AnnotatedFrame({ phone, callouts, url, image }) {
  const frame = { src: image.url, loading: image.loading, alt: `${hostOf(url)} as the visitor's device showed it`, missingText: missingScreenshotText(image.error) };
  if (!phone) {
    return (
      <div className="rp-bpi-annotated is-window">
        <BrowserFrame {...frame} url={url} />
        <Callouts items={callouts} label="What was measured" />
      </div>
    );
  }
  const half = Math.ceil(callouts.length / 2);
  return (
    <div className="rp-bpi-annotated is-phone">
      <Callouts items={callouts.slice(0, half)} label="What was measured" />
      <PhoneFrame {...frame} />
      <Callouts items={callouts.slice(half)} label="More about this run" />
    </div>
  );
}

/** Picture actions and the page checks. Only fields that this run recorded are judged. */
function ScreenshotAndChecks({ taskId, image, checks, hasPageInfo }) {
  return (
    <div className="rp-bpi-stack">
      {image.url ? (
        <div className="rp-bpi-actions">
          <a className="ps-btn-dark" href={image.url} download={`netshare-page-${taskId}.png`}><Download size={14} aria-hidden="true" /> Download PNG</a>
          <a className="ps-btn-dark" href={image.url} target="_blank" rel="noopener noreferrer"><Maximize2 size={14} aria-hidden="true" /> Open full size</a>
        </div>
      ) : (
        <p className="rp-bpi-muted">{image.loading ? "Loading the screenshot…" : `${missingScreenshotText(image.error) || "Screenshot not captured on this run"}.`}</p>
      )}
      <CheckList title="SEO & page health" checks={checks} emptyText="No page-health checks were recorded." />
      {!hasPageInfo && <p className="rp-bpi-muted">Description, headings, links and image texts were not recorded on this run, so they are not judged.</p>}
    </div>
  );
}

/** Text of a run that stored no page structure. */
function RecordedText({ text }) {
  const [copied, setCopied] = useState(false);
  if (!text.trim()) return <p className="rp-bpi-muted">No text was visible on the page.</p>;
  const copy = () => navigator.clipboard?.writeText(text).then(() => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }).catch(() => {});
  return (
    <div className="rp-bpi-stack">
      <p className="rp-bpi-text">{text}</p>
      <div className="rp-bpi-actions">
        <button type="button" className="ps-btn-dark" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy text"}</button>
      </div>
      <p className="rp-bpi-muted">Search information and links were not recorded on this run.</p>
    </div>
  );
}

export default function BrowserInspectReport({ data, id, ctx, onReload, onDownloadReport }) {
  const { task, result, detail, verifiedExitRegion, requestedRegion } = ctx;
  const basics = presentationBasics({ ctx, data });
  const inspected = result?.browserPageInspect;
  const view = useMemo(() => prepareBrowserPageInspectResult(inspected, result?.success === true), [inspected, result?.success]);
  const isReady = view.state === "ready";
  const checks = useMemo(
    () => (isReady ? buildBrowserHealthChecks({ browser: view.browser, metrics: view.metrics, pageInspection: view.pageInspection ? buildStructuredInspectionModel(view.browser, view.text, task, detail) : null }) : []),
    [isReady, view, task, detail]
  );
  const health = gradeBrowserHealth(checks);
  const image = useTaskImage(id, isReady ? view.screenshot : null);
  const scriptsRan = task?.browserPageInspect?.runAccessibilityAudit === true;
  const service = formatService(task.serviceType);
  const where = verifiedExitRegion || requestedRegion || "Android node";
  const url = view.browser?.finalUrl || task.targetUrl;

  let verdict = buildBrowserInspectVerdict({ view, region: verifiedExitRegion, scriptsRan });
  if (!ctx.isTerminal) verdict = { lead: "The page is being inspected", sub: "The screenshot and the findings appear here when the run is finished." };

  const part = (activeTab) => (
    <BrowserPageInspectResult
      taskId={id}
      result={inspected}
      success={result?.success === true}
      detail={detail}
      task={task}
      billing={data?.billing || null}
      activeTab={activeTab}
      accessibilityReport={data?.accessibilityReport || null}
    />
  );
  const sections = isReady ? [
    { id: "overview", title: "Screenshot and page checks", content: <ScreenshotAndChecks taskId={id} image={image} checks={checks} hasPageInfo={Boolean(view.pageInspection)} /> },
    { id: "content", title: "Text, links and search information", content: view.pageInspection ? part("content") : <RecordedText text={view.text} /> },
    { id: "network", title: "Files, headers and blocked requests", content: <>{part("network")}<p className="ns-sig-note">The HTML of the page is not stored for this service, so there is no raw HTML to open.</p></> },
    { id: "evidence", title: "Execution details", content: part("evidence") },
  ] : [
    { id: "overview", title: "Result", content: result ? part("overview") : null },
  ];

  return (
    <SignatureReport
      ctx={ctx}
      task={task}
      data={data}
      className="rp-bpi-sig"
      service="Browser inspection"
      status={runStatus(basics)}
      stage={{
        title: `What visitors see on ${hostOf(url)}`,
        actions: (
          <>
            <DetailsButton className="ps-btn-dark rp-sig-action" />
            <ReportHeaderActions
              task={task}
              id={id}
              ctx={ctx}
              onReload={onReload}
              onDownloadReport={onDownloadReport}
              extraFormats={["html", "md"]}
              showAssistantActions={ctx.hasCompletedResult}
              title={`${service}: ${task.targetUrl}`}
              objective={`Inspect rendered page health and SEO for ${task.targetUrl} from ${where}.`}
              askAiPrompt={`Analyze the browser inspection screenshot and SEO findings for ${task.targetUrl}.`}
              onExport={() => downloadJson(`netshare-task-${id}.json`, { task, result, evidence: data?.evidence })}
            />
          </>
        ),
        visual: (
          <AnnotatedFrame
            phone={!isReady || isPhoneViewport(view.browser.viewport)}
            callouts={isReady ? buildBrowserCallouts({ browser: view.browser, metrics: view.metrics, region: verifiedExitRegion }) : []}
            url={url}
            image={image}
          />
        ),
        verdict: { seal: health.grade ? <Seal value={health.grade} caption={`${health.passed} of ${health.evaluated} checks`} /> : null, ...verdict },
        pills: buildBrowserPills(checks),
      }}
      footnote={`${rendererLimits({ scriptsRan })} The page is rendered by Android's built-in browser on a real device, not by desktop Chrome. Lighthouse scores and Core Web Vitals are not computed.`}
      sections={[
        ...sections,
        {
          id: "ai",
          title: "AI insight",
          content: (
            <ServiceAiInsightCard
              compact
              title="AI summary"
              serviceType={String(task.serviceType || "").toUpperCase()}
              targetId={id}
              targetLabel={task.targetUrl}
              enabled={ctx.hasCompletedResult}
              disabledMessage={ctx.insightDisabledMessage}
            />
          ),
        },
      ]}
    />
  );
}
