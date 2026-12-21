import { useEffect, useState } from "react";
import axiosInstance from "../../../../api/axiosInstance";
import { performanceArtifactPath } from "../../performanceReport";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const EMPTY = { key: null, url: null, error: null };

const sha256Hex = async (blob) => {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const reasonOf = (failure) => {
  const status = failure?.response?.status;
  if (status === 404 || status === 410) return "expired";
  return status === 403 ? "forbidden" : "failed";
};

/**
 * Loads a private screenshot of a task (GET /tasks/:id/browser-artifacts/:artifactId).
 *
 *   const { url, loading, error } = useTaskImage(taskId, reference);
 *
 * reference is the stored { artifactId, sizeBytes?, sha256? } or null. A file that does not match its stored size
 * or checksum is not shown. error is null, 'expired', 'forbidden' or 'failed'.
 */
export function useTaskImage(taskId, reference) {
  const { artifactId = null, sizeBytes = null, sha256 = null } = reference || {};
  const path = performanceArtifactPath(taskId, artifactId);
  const [state, setState] = useState(EMPTY);

  useEffect(() => {
    if (!path) return undefined;
    let active = true;
    let objectUrl = null;
    axiosInstance.get(path, { responseType: "blob" })
      .then(async ({ data }) => {
        if (!(data instanceof Blob) || !IMAGE_TYPES.has(data.type)) throw new Error("Not an image");
        if (sizeBytes && data.size !== sizeBytes) throw new Error("Unexpected size");
        if (sha256 && globalThis.crypto?.subtle && await sha256Hex(data) !== sha256) throw new Error("Unexpected checksum");
        if (!active) return;
        objectUrl = URL.createObjectURL(data);
        setState({ key: path, url: objectUrl, error: null });
      })
      .catch((failure) => {
        if (active) setState({ key: path, url: null, error: reasonOf(failure) });
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, sizeBytes, sha256]);

  if (!path) return { url: null, loading: false, error: null };
  const current = state.key === path ? state : EMPTY;
  return { url: current.url, loading: !current.url && !current.error, error: current.error };
}
