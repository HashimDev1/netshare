import ReviewDataBanner from "./ReviewDataBanner";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import axiosInstance from "../../api/axiosInstance";
import ClientLayout from "../../layouts/ClientLayout";
import { useSocket } from "../../context/socketState";
import { buildReportContext, terminalStates } from "./reports/shared/reportContext";
import PerformanceReport from "./reports/PerformanceReport";
import PublicFetchReport from "./reports/PublicFetchReport";
import AccessibilityReport from "./reports/AccessibilityReport";
import LocalizationReport from "./reports/LocalizationReport";
import BrowserInspectReport from "./reports/BrowserInspectReport";
import SslCheckReport from "./reports/SslCheckReport";
import GenericTaskReport from "./reports/GenericTaskReport";
import "./TaskDetails.css";

/**
 * Task report page: loads GET /tasks/:id, polls while running, listens for task socket
 * events, and renders the report component for the task's service (reports/*).
 */
const renderReport = (serviceType, props) => {
  switch (serviceType) {
    case "performance_testing": return <PerformanceReport {...props} />;
    case "PUBLIC_DATA_FETCH":
    case "INTELLIGENCE_DOCUMENT_FETCH": return <PublicFetchReport {...props} />;
    case "accessibility_testing": return <AccessibilityReport {...props} />;
    case "localization_testing": return <LocalizationReport {...props} />;
    case "BROWSER_PAGE_INSPECT": return <BrowserInspectReport {...props} />;
    case "SSL_CERTIFICATE_CHECK": return <SslCheckReport {...props} />;
    default: return <GenericTaskReport {...props} />;
  }
};

export default function TaskDetails() {
  const { id } = useParams();
  const { socket } = useSocket() || {};
  const [data, setData] = useState(null);
  const [groupSummary, setGroupSummary] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("overview");

  const load = useCallback(async () => {
    try {
      const response = await axiosInstance.get(`/tasks/${encodeURIComponent(id)}`);
      setData(response.data);
      setError("");
    } catch (failure) {
      setError(failure.response?.data?.message || "Could not load task details");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (terminalStates.has(data?.task?.status)) return undefined;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [data?.task?.status, load]);

  useEffect(() => {
    if (!socket || !id) return undefined;
    const handleTaskEvent = (event) => {
      const eventTaskId = String(event?.taskId || event?.task?.taskId || event?.task?._id || "");
      if (eventTaskId && eventTaskId === String(id)) {
        void load();
      }
    };
    socket.on("task:status", handleTaskEvent);
    socket.on("task_assigned_event", handleTaskEvent);
    socket.on("task_completed_event", handleTaskEvent);
    return () => {
      socket.off("task:status", handleTaskEvent);
      socket.off("task_assigned_event", handleTaskEvent);
      socket.off("task_completed_event", handleTaskEvent);
    };
  }, [id, load, socket]);

  useEffect(() => {
    const groupId = data?.task?.executionGroupId;
    if (!groupId) return undefined;
    let cancelled = false;
    axiosInstance
      .get(`/tasks/groups/${encodeURIComponent(groupId)}`)
      .then((res) => {
        if (!cancelled && res.data?.group) {
          setGroupSummary(res.data.group);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [data?.task?.executionGroupId, data?.task?.status]);

  const downloadGroupReport = async (format = "pdf") => {
    const groupId = data?.task?.executionGroupId;
    if (!groupId) return;
    try {
      const response = await axiosInstance.get(
        `/tasks/groups/${encodeURIComponent(groupId)}/report?format=${encodeURIComponent(format)}`,
        { responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-group-${groupId}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setError(failure.response?.data?.message || "Group report download failed");
    }
  };

  const downloadReport = async (format = "csv") => {
    try {
      const response = await axiosInstance.get(
        `/tasks/${encodeURIComponent(id)}/report?format=${encodeURIComponent(format)}`,
        { responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netshare-task-${id}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setError(failure.response?.data?.message || "Report download failed");
    }
  };

  const task = data?.task;
  const ctx = task ? buildReportContext({ data, groupSummary }) : null;

  return (
    <ClientLayout pageTitle="Service Report" pageSubtitle="">
      <div className="ps-details-page">
        <ReviewDataBanner />
        {error && <div className="ps-alert error">{error}</div>}
        {loading && <div className="ps-loading-state">Loading report...</div>}
        {!loading && !error && !task && (
          <div className="ps-card" style={{ padding: 22 }}>
            <p style={{ margin: "0 0 12px", color: "#94a3b8" }}>Report not found or not available to this account.</p>
            <Link to="/client/tasks" className="ps-btn-dark">Back to Tasks</Link>
          </div>
        )}

        {task && renderReport(task.serviceType, {
          task,
          result: data?.result,
          data,
          evidence: data?.evidence,
          id,
          ctx,
          groupSummary,
          activeTab,
          setActiveTab,
          onReload: load,
          onDownloadReport: downloadReport,
          onDownloadGroupReport: downloadGroupReport,
          setError,
        })}
      </div>
    </ClientLayout>
  );
}
