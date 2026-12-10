import { useEffect } from "react";
import { Download, Smartphone, ShieldCheck, X, CheckCircle2, AlertCircle } from "lucide-react";
import { ANDROID_DISTRIBUTION } from "../../constants/androidDistribution";
import "./AndroidDownloadModal.css";

export default function AndroidDownloadModal({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const {
    fileName,
    version,
    fileSizeLabel,
    supportedAndroid,
    sha256,
    downloadUrl,
    isAvailable,
    installSteps,
  } = ANDROID_DISTRIBUTION;

  return (
    <div
      className="ns-apk-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ns-apk-modal-title"
      onClick={onClose}
    >
      <div className="ns-apk-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ns-apk-header">
          <div className="ns-apk-title-group">
            <span className="ns-apk-icon-box" aria-hidden="true">
              <Smartphone size={18} />
            </span>
            <div>
              <h2 id="ns-apk-modal-title">Download NetShare for Android</h2>
              <p>Official release package for participating mobile nodes</p>
            </div>
          </div>
          <button
            type="button"
            className="ns-apk-close"
            onClick={onClose}
            aria-label="Close download dialog"
          >
            <X size={16} />
          </button>
        </div>

        <div className="ns-apk-meta-grid">
          <div className="ns-apk-meta-item">
            <span>Package</span>
            <strong>{fileName}</strong>
          </div>
          <div className="ns-apk-meta-item">
            <span>Version</span>
            <strong>{version}</strong>
          </div>
          <div className="ns-apk-meta-item">
            <span>File size</span>
            <strong>{fileSizeLabel}</strong>
          </div>
          <div className="ns-apk-meta-item">
            <span>Supported OS</span>
            <strong>{supportedAndroid}</strong>
          </div>
        </div>

        {sha256 && (
          <div className="ns-apk-checksum">
            <ShieldCheck size={14} />
            <span>SHA-256: <code>{sha256}</code></span>
          </div>
        )}

        <div className="ns-apk-steps">
          <h3>Installation Instructions</h3>
          <ol>
            {installSteps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </div>

        {!isAvailable && (
          <div className="ns-apk-pending-notice" role="status">
            <AlertCircle size={15} />
            <span>
              Public GitHub Release download is pending final security verification. Set <code>VITE_ANDROID_APK_URL</code> to the published <code>netshare-android</code> GitHub Release asset URL to activate direct downloads.
            </span>
          </div>
        )}

        <div className="ns-apk-actions">
          <button type="button" className="ns-apk-btn-secondary" onClick={onClose}>
            Close
          </button>
          {isAvailable ? (
            <a
              href={downloadUrl}
              className="ns-apk-btn-primary"
              target="_blank"
              rel="noopener noreferrer"
              download={fileName}
            >
              <Download size={15} />
              <span>Download {fileName}</span>
            </a>
          ) : (
            <button
              type="button"
              className="ns-apk-btn-primary disabled"
              disabled
              title="Download will be enabled once the public GitHub Release asset is published"
            >
              <CheckCircle2 size={15} />
              <span>Release Pending Publication</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
