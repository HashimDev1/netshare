export { decodeHtmlEntities, extractStructuredHtmlDocument, inspectPreviewHtml, resolveSafeHttpUrl } from "./readerHtmlParser.js";
import { extractStructuredHtmlDocument, inspectPreviewHtml, resolveSafeHttpUrl } from "./readerHtmlParser.js";

export const PUBLIC_FETCH_MAX_BYTES = 1024 * 1024; // 1 MiB
const acceptedTypes = new Set([
  "application/json",
  "text/html",
  "text/plain",
]);

export function isPublicDataFetchEnabled(capabilities) {
  return capabilities?.publicDataFetchEnabled === true;
}

const hasValidUtf8Charset = (rawContentType) => {
  if (!rawContentType.includes(";")) return true;
  const params = rawContentType
    .slice(rawContentType.indexOf(";") + 1)
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  if (params.length === 0) return true;
  return params.every((param) => /^charset\s*=\s*"?utf-?8"?$/i.test(param));
};

export function preparePublicFetchResult(fetch, resultData = {}, success = false) {
  const common = {
    httpStatus: fetch?.httpStatus ?? resultData?.httpStatus ?? null,
    contentType: fetch?.contentType ?? resultData?.contentType ?? null,
    responseSizeBytes: fetch?.responseSizeBytes ?? resultData?.responseSizeBytes ?? null,
    finalUrl: fetch?.finalUrl ?? resultData?.finalUrl ?? null,
    executedAt: fetch?.executedAt ?? null,
    sourceNodeId: fetch?.sourceNodeId ?? null,
    ttfbMs: fetch?.ttfbMs ?? resultData?.ttfbMs ?? null,
    totalTimeMs: fetch?.totalTimeMs ?? resultData?.totalTimeMs ?? null,
    nodeRegion: resultData?.nodeRegion ?? null,
    error: resultData?.error ?? null,
  };
  if (!success || !fetch || fetch.content == null) {
    return {
      ...common,
      state: common.error ? "failed" : fetch ? "empty" : "missing",
      error: common.error || "No response content was recorded.",
      content: null,
    };
  }
  if (typeof fetch.content !== "string") {
    return { ...common, state: "invalid", error: "Stored response content is invalid.", content: null };
  }
  const size = new TextEncoder().encode(fetch.content).length;
  const rawContentType = String(fetch.contentType || "").trim();
  const mediaType = rawContentType.split(";", 1)[0].trim().toLowerCase();
  const validEncoding = hasValidUtf8Charset(rawContentType);
  if (
    size > PUBLIC_FETCH_MAX_BYTES ||
    !Number.isInteger(fetch.responseSizeBytes) ||
    fetch.responseSizeBytes !== size
  ) {
    return { ...common, state: "oversized", error: "Stored response exceeds the 1 MiB limit or has an invalid size.", content: null };
  }
  if (!acceptedTypes.has(mediaType) || !validEncoding || !/^2\d\d$/.test(String(fetch.httpStatus))) {
    return { ...common, state: "invalid", error: "Stored response type or HTTP status is invalid.", content: null };
  }
  let content = fetch.content;
  if (mediaType === "application/json") {
    try {
      content = JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return { ...common, state: "invalid", error: "The stored JSON response cannot be parsed.", content: null };
    }
  }
  return { ...common, mediaType, state: size === 0 ? "empty" : "ready", content };
}

export function publicFetchDownload(contentType, taskId) {
  const mediaType = String(contentType || "").split(";", 1)[0].trim().toLowerCase();
  const extension = mediaType === "application/json"
    ? "json"
    : mediaType === "text/html"
      ? "html"
      : "txt";
  const mimeType = mediaType === "application/json"
    ? "application/json;charset=utf-8"
    : mediaType === "text/html"
      ? "text/html;charset=utf-8"
      : "text/plain;charset=utf-8";
  return {
    filename: "netshare-task-" + String(taskId || "result") + "." + extension,
    mimeType,
  };
}

export function sanitizeHtmlForPreview(rawHtml, baseUrl = "") {
  const { sanitizedHtml } = inspectPreviewHtml(rawHtml);
  const safeBase = resolveSafeHttpUrl(baseUrl, "");
  const baseTag = safeBase
    ? `<base href="${safeBase.replace(/"/g, "&quot;")}" target="_blank" />`
    : '<base target="_blank" />';
  const styleInject = `<style>:where(html,body){margin:0;max-width:100%;overflow-x:hidden;}:where(body){font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.65;color:#0f172a;background:#ffffff;}:where(img,svg,video){max-width:100%;height:auto;}:where(table){border-collapse:collapse;max-width:100%;}:where(pre,code){white-space:pre-wrap;word-break:break-word;}</style>`;
  if (/<head\b[^>]*>/i.test(sanitizedHtml)) {
    return sanitizedHtml.replace(/<head\b[^>]*>/i, (m) => `${m}${baseTag}${styleInject}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${baseTag}${styleInject}</head><body>${sanitizedHtml}</body></html>`;
}

export function extractPublicDocument(content, contentType = "", finalUrl = "") {
  const mediaType = String(contentType || "").split(";", 1)[0].trim().toLowerCase();
  if (mediaType === "application/json") {
    try {
      const parsed = JSON.parse(content);
      const isArray = Array.isArray(parsed);
      const keys = isArray ? [] : (parsed && typeof parsed === "object" ? Object.keys(parsed) : []);
      return {
        kind: "json",
        parsed,
        rootType: isArray ? "array" : typeof parsed,
        itemCount: isArray ? parsed.length : keys.length,
        previewKeys: keys.slice(0, 12),
        plainText: JSON.stringify(parsed, null, 2),
      };
    } catch {
      return { kind: "text", lines: String(content || "").split(/\r?\n/), wordCount: 0, plainText: String(content || "") };
    }
  }

  if (mediaType !== "text/html") {
    const text = String(content || "");
    const lines = text.split(/\r?\n/);
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    return {
      kind: "text",
      lines,
      paragraphs: text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean),
      wordCount: words,
      readingMinutes: Math.max(1, Math.round(words / 220)),
      plainText: text,
    };
  }

  return extractStructuredHtmlDocument(content, finalUrl);
}
