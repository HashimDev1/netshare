export function sanitizeSafeHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
    return null;
  } catch {
    return null;
  }
}

export function parseInlineTokens(text) {
  const input = String(text || "");
  const tokens = [];
  const pattern = /(!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|~~([^~]+)~~|`([^`]+)`|\*([^*]+)\*|\[((?:S|P|C)\d+|DOC-\d+)\])/g;
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", value: input.slice(lastIndex, match.index) });
    }
    if (match[1]?.startsWith("![") && match[3] != null) {
      const safeImg = sanitizeSafeHttpUrl(match[3]);
      if (safeImg) {
        tokens.push({ type: "image", alt: match[2] || "image", url: safeImg });
      } else {
        tokens.push({ type: "text", value: match[2] || "[blocked image]" });
      }
    } else if (match[4] != null && match[5] != null) {
      const safeUrl = sanitizeSafeHttpUrl(match[5]);
      if (safeUrl) {
        tokens.push({ type: "link", label: match[4], url: safeUrl });
      } else {
        tokens.push({ type: "text", value: match[4] });
      }
    } else if (match[6] != null) {
      tokens.push({ type: "bold", value: match[6] });
    } else if (match[7] != null) {
      tokens.push({ type: "strike", value: match[7] });
    } else if (match[8] != null) {
      tokens.push({ type: "code", value: match[8] });
    } else if (match[9] != null) {
      tokens.push({ type: "italic", value: match[9] });
    } else if (match[10] != null) {
      tokens.push({ type: "citation", ref: match[10] });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: "text", value: input.slice(lastIndex) });
  }
  return tokens;
}

const isTableRow = (line) => /^\|.*\|$/.test(line.trim());
const isTableSeparator = (line) => /^\|[\s:-]+(?:\|[\s:-]+)*\|?$/.test(line.trim());

const splitTableCells = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").trim());

export function parseMarkdownBlocks(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Heading
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      blocks.push({ type: "heading", level: hMatch[1].length, text: hMatch[2].trim() });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Markdown table
    if (isTableRow(trimmed) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join(" ") });
      continue;
    }

    // Unordered list (supports task checkboxes and 1-level nested items)
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      const structuredItems = [];
      while (i < lines.length) {
        const rawCur = lines[i];
        const curTrim = rawCur.trim();
        const isNested = /^\s{2,}[-*]\s+/.test(rawCur);
        const isTop = !isNested && /^[-*]\s+/.test(curTrim);
        if (!isTop && !(isNested && structuredItems.length > 0)) break;
        const body = curTrim.replace(/^[-*]\s+/, "");
        const taskMatch = body.match(/^\[( |x|X)\]\s+(.*)$/);
        if (isNested) {
          const parent = structuredItems[structuredItems.length - 1];
          parent.children.push({
            text: taskMatch ? taskMatch[2] : body,
            checked: taskMatch ? taskMatch[1].toLowerCase() === "x" : null,
          });
        } else {
          items.push(body);
          structuredItems.push({
            text: taskMatch ? taskMatch[2] : body,
            checked: taskMatch ? taskMatch[1].toLowerCase() === "x" : null,
            children: [],
          });
        }
        i += 1;
      }
      blocks.push({ type: "ul", items, structuredItems });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^(?:---|\*\*\*|___)$/.test(lines[i].trim()) &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim()) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", text: paraLines.join(" ") });
    }
  }

  return blocks;
}
