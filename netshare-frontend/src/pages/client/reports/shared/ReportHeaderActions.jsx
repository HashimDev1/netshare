/**
 * The single action row in a task report header (frozen shared):
 * Refresh (while running) · Download PDF · CSV · Ask AI · Save to project ·
 * More exports (extra formats such as HTML / MD, and Export JSON).
 */
import { Download, RefreshCcw } from "lucide-react";
import ServiceResultActionsBar from "../../../../components/client/ServiceResultActionsBar";

const FORMAT_LABEL = { html: "HTML report", md: "Markdown (.md)" };

export default function ReportHeaderActions({
  task,
  id,
  ctx,
  onReload,
  onDownloadReport,
  extraFormats = [],
  showAssistantActions,
  title,
  objective,
  askAiPrompt,
  onExport = null,
  exportLabel = "Export JSON",
}) {
  const btn = { height: 32, fontSize: 12 };
  const downloads = ctx.canDownload ? (
    <>
      <button type="button" onClick={() => onDownloadReport("pdf")} className="ps-btn-white ps-no-print" style={btn}>
        <Download size={13} /> Download PDF
      </button>
      <button type="button" onClick={() => onDownloadReport("csv")} className="ps-btn-dark ps-no-print" style={btn}>
        CSV
      </button>
    </>
  ) : null;
  return (
    <>
      {!ctx.isTerminal && (
        <button type="button" onClick={onReload} className="ps-btn-dark" style={btn}>
          <RefreshCcw size={13} /> Refresh
        </button>
      )}
      {showAssistantActions ? (
        <ServiceResultActionsBar
          compact
          serviceType={String(task.serviceType || "").toUpperCase()}
          targetId={id}
          title={title}
          objective={objective}
          askAiPrompt={askAiPrompt}
          existingProjectId={task.intelligenceProjectId || null}
          leadingActions={downloads}
          moreExports={ctx.canDownload
            ? extraFormats.map((format) => ({ id: format, label: FORMAT_LABEL[format] || format.toUpperCase(), onClick: () => onDownloadReport(format) }))
            : []}
          onExport={onExport}
          exportLabel={exportLabel}
        />
      ) : downloads}
    </>
  );
}
