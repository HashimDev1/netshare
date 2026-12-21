export { decodeHtmlEntities, extractStructuredHtmlDocument, inspectPreviewHtml, resolveSafeHttpUrl } from "./readerHtmlParser.js";
import { extractRepeatingItemsFromHtml, extractStructuredHtmlDocument, inspectPreviewHtml, resolveSafeHttpUrl } from "./readerHtmlParser.js";

export const PUBLIC_FETCH_MAX_BYTES = 1024 * 1024; // 1 MiB
export const PUBLIC_FETCH_TABS = Object.freeze([
  { id: "data", label: "Data" },
  { id: "page", label: "Page content" },
  { id: "evidence", label: "Evidence" },
]);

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

/** Extracts verifiable metadata facts directly from raw HTML (never invents missing values). */
export function extractHtmlPageMeta(rawHtml = "", baseUrl = "") {
  const html = String(rawHtml || "");
  const langMatch = /<html\b[^>]*\blang\s*=\s*["']?([^"'\s>]+)/i.exec(html);
  const canonicalMatch = /<link\b[^>]*\brel\s*=\s*["'][^"']*\bcanonical\b[^"']*["'][^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(html)
    || /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["'][^"']*\bcanonical\b[^"']*["']/i.exec(html);
  const schemaTypes = new Set();
  const ldRe = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  const collectTypes = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(collectTypes);
      return;
    }
    const t = node["@type"];
    if (typeof t === "string" && t.trim()) schemaTypes.add(t.trim());
    else if (Array.isArray(t)) t.forEach((x) => typeof x === "string" && x.trim() && schemaTypes.add(x.trim()));
    if (Array.isArray(node["@graph"])) node["@graph"].forEach(collectTypes);
  };
  while ((match = ldRe.exec(html)) !== null) {
    try {
      collectTypes(JSON.parse(match[1]));
    } catch { /* ignore malformed ld+json */ }
  }
  return {
    language: langMatch ? langMatch[1].trim() : null,
    canonicalUrl: canonicalMatch ? resolveSafeHttpUrl(canonicalMatch[1], baseUrl) : null,
    schemaTypes: [...schemaTypes],
  };
}

const hostnameOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Builds the clickable dataset list for the Public Data Fetch Data tab.
 * Every row comes directly from parsed HTML / JSON — nothing fabricated.
 */
export function buildFetchDatasets({ doc, rawContent = "", mediaType = "", finalUrl = "", targetUrl = "" } = {}) {
  const baseHost = hostnameOf(finalUrl || targetUrl);
  const datasets = [];

  if (mediaType === "application/json" && doc?.kind === "json") {
    let jsonRows = null;
    let label = "JSON records";
    const parsed = doc.parsed;
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
      jsonRows = parsed;
    } else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v) && v.length > 0 && v.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
          jsonRows = v;
          label = k;
          break;
        }
      }
    }
    if (jsonRows) {
      const colSet = new Set();
      jsonRows.slice(0, 200).forEach((r) => Object.keys(r).forEach((k) => colSet.add(k)));
      const columns = [...colSet].slice(0, 12);
      datasets.push({
        id: "list",
        label,
        badge: "JSON array",
        count: jsonRows.length,
        columns,
        rows: jsonRows.map((r) => {
          const out = {};
          for (const c of columns) {
            const v = r[c];
            out[c] = v === null || v === undefined ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v));
          }
          return out;
        }),
      });
    } else {
      const kvRows = doc.parsed && typeof doc.parsed === "object"
        ? Object.entries(doc.parsed).map(([Key, Value]) => ({
            Key,
            Value: typeof Value === "object" && Value !== null ? JSON.stringify(Value) : String(Value ?? ""),
          }))
        : [];
      datasets.push({
        id: "facts",
        label: "JSON fields",
        badge: "JSON object",
        count: kvRows.length,
        columns: ["Key", "Value"],
        rows: kvRows,
      });
    }
    return { datasets, pageFacts: null };
  }

  if (doc?.kind === "html") {
    const meta = extractHtmlPageMeta(rawContent, finalUrl || targetUrl);
    const blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
    const cards = blocks.filter((b) => b.type === "card");
    const images = blocks.filter((b) => b.type === "image");
    const tableBlocks = blocks.filter((b) => b.type === "table");
    const headings = Array.isArray(doc.toc) ? doc.toc : [];
    const links = Array.isArray(doc.links) ? doc.links : [];

    const repeating = extractRepeatingItemsFromHtml(rawContent, finalUrl || targetUrl);
    if (repeating && repeating.rows.length >= 2) {
      datasets.push({
        id: "list",
        label: repeating.label,
        badge: repeating.badge,
        count: repeating.rows.length,
        columns: repeating.columns,
        rows: repeating.rows,
      });
    } else if (cards.length > 0) {
      datasets.push({
        id: "list",
        label: "Detected items",
        badge: "Repeating list",
        count: cards.length,
        columns: ["Title", "Meta", "Excerpt", "Link"],
        rows: cards.map((c) => ({
          Title: c.title || "",
          Meta: c.meta || "",
          Excerpt: c.excerpt || "",
          Link: c.href || "",
        })),
      });
    }

    const pageFacts = [
      { label: "Title", value: doc.title || null },
      { label: "Site", value: doc.siteName || baseHost || null },
      { label: "Description", value: doc.description || null },
      { label: "Language", value: meta.language },
      { label: "Canonical URL", value: meta.canonicalUrl },
      { label: "Size", value: doc.wordCount > 0 ? `${doc.wordCount.toLocaleString("en-US")} words · about ${doc.readingMinutes} min read` : null },
      { label: "Structured data", value: meta.schemaTypes.length > 0 ? meta.schemaTypes.join(", ") : null },
    ].filter((f) => f.value);

    datasets.push({
      id: "facts",
      label: "Page facts",
      badge: "Metadata",
      count: pageFacts.length > 0 ? 1 : 0,
      columns: ["Fact", "Value"],
      rows: pageFacts.map((f) => ({ Fact: f.label, Value: f.value })),
    });

    datasets.push({
      id: "links",
      label: "Links",
      badge: "Extracted links",
      count: links.length,
      columns: ["Text", "URL", "Type"],
      rows: links.map((l) => ({
        Text: l.label || l.text || l.url || "",
        URL: l.url || "",
        Type: baseHost && hostnameOf(l.url) === baseHost ? "Same site" : "External",
      })),
    });

    datasets.push({
      id: "images",
      label: "Images",
      badge: "Media",
      count: images.length,
      columns: ["Alt", "Caption", "URL"],
      rows: images.map((im) => ({ Alt: im.alt || "", Caption: im.caption || "", URL: im.src || "" })),
    });

    datasets.push({
      id: "headings",
      label: "Headings",
      badge: "Outline",
      count: headings.length,
      columns: ["Level", "Heading"],
      rows: headings.map((h) => ({ Level: String(h.level || "").toUpperCase(), Heading: h.text || "" })),
    });

    const tableRows = [];
    let tableColumns = [];
    if (tableBlocks.length > 0) {
      const first = tableBlocks[0];
      const headerRow = first.headers?.[0] || [];
      tableColumns = headerRow.length > 0
        ? headerRow.map((cell, i) => cell.text || `Column ${i + 1}`)
        : (first.rows?.[0] || []).map((_, i) => `Column ${i + 1}`);
      for (const r of first.rows || []) {
        const obj = {};
        tableColumns.forEach((col, i) => {
          obj[col] = r[i]?.text || "";
        });
        tableRows.push(obj);
      }
    }
    datasets.push({
      id: "tables",
      label: "Tables",
      badge: "HTML table",
      count: tableBlocks.length,
      columns: tableColumns.length ? tableColumns : ["Row"],
      rows: tableRows,
    });

    return { datasets, pageFacts };
  }

  // Plain text
  const textLines = Array.isArray(doc?.paragraphs) ? doc.paragraphs : (Array.isArray(doc?.lines) ? doc.lines : []);
  datasets.push({
    id: "text",
    label: "Text blocks",
    badge: "Plain text",
    count: textLines.length,
    columns: ["Text"],
    rows: textLines.map((t) => ({ Text: t })),
  });
  return { datasets, pageFacts: null };
}

/** Converts HTTP or execution errors into clear plain-English explanations (never raw stack/runner strings). */
export function plainEnglishFetchFailure({ httpStatus = null, error = "", fallback = "" } = {}) {
  const code = Number(httpStatus);
  if (Number.isFinite(code) && code >= 500) {
    return `The website returned a server error (HTTP ${code}). The problem is on the remote server, not your request.`;
  }
  if (code === 404) {
    return "The page was not found (HTTP 404). Check the URL and try again.";
  }
  if (code === 403 || code === 401) {
    return `The website blocked access (HTTP ${code}). Public Data Fetch cannot bypass logins or bot protection.`;
  }
  if (code === 429) {
    return "The website rate-limited the request (HTTP 429). Wait a moment and try again.";
  }
  if (Number.isFinite(code) && code >= 400) {
    return `The website rejected the request (HTTP ${code}).`;
  }
  const raw = String(error || fallback || "").trim();
  if (/timeout|timed out/i.test(raw)) return "The request timed out before the website finished responding.";
  if (/dns|enotfound|host/i.test(raw)) return "The domain could not be resolved. Check the spelling of the URL.";
  if (/cloud execution failed|no response content/i.test(raw) || !raw) {
    return "The page could not be retrieved. Check the URL and try again.";
  }
  return raw;
}
