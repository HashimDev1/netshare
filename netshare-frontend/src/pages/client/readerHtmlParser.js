const ENTITY_MAP = {
  amp: '&',
  apos: "'",
  quot: '"',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  euro: '€',
  pound: '£',
  yen: '¥',
  laquo: '«',
  raquo: '»',
};

export function decodeHtmlEntities(input) {
  return String(input || '').replace(/&(#x?[0-9a-f]+|[a-z0-9]+);/gi, (full, entity) => {
    const lower = entity.toLowerCase();
    if (Object.hasOwn(ENTITY_MAP, lower)) return ENTITY_MAP[lower];
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isInteger(code) && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isInteger(code) && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    return full;
  });
}

const collapseInline = text => decodeHtmlEntities(text).replace(/[ \t\r\n]+/g, ' ').trim();

export function resolveSafeHttpUrl(rawUrl, baseUrl = '') {
  const cleaned = decodeHtmlEntities(String(rawUrl || '')).trim();
  if (!cleaned || /^(?:javascript|vbscript|data|file|about):/i.test(cleaned)) return null;
  try {
    const parsed = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function parseTagAttributes(rawAttrs) {
  const attrs = Object.create(null);
  const attrRe = /([A-Za-z_:-][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(String(rawAttrs || ''))) !== null) {
    const name = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const SKIP_SUBTREE_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'applet', 'svg', 'canvas', 'select', 'textarea', 'button',
]);

const CHROME_TAGS = new Set(['nav', 'footer', 'aside']);
const CHROME_ROLE_RE = /\b(?:navigation|banner|contentinfo|complementary|search|dialog|menu|menubar)\b/i;
const CHROME_CLASS_RE = /(?:^|[\s_-])(?:navbar|nav-bar|topbar|site-header|site-footer|sidebar|side-nav|breadcrumb|cookie-consent|cookie-banner|newsletter|promo-banner|social-share|skip-link|top[-_]?main[-_]?header|secondary[-_]?sub[-_]?header|gfg_header__root|headercontainer|maincontainersubheader|sub[-_]?header|main[-_]?header|app[-_]?header)(?:$|[\s_-])/i;

function tokenizeHtml(html) {
  const tokens = [];
  const source = String(html || '');
  let pos = 0;
  let rawSkipEndTag = '';

  while (pos < source.length) {
    if (rawSkipEndTag) {
      const closeRe = new RegExp(`</${rawSkipEndTag}\\b[^>]*>`, 'i');
      const rest = source.slice(pos);
      const match = closeRe.exec(rest);
      if (!match) {
        tokens.push({ kind: 'text', value: source.slice(pos) });
        break;
      }
      tokens.push({ kind: 'text', value: source.slice(pos, pos + match.index) });
      tokens.push({ kind: 'close', tag: rawSkipEndTag });
      pos += match.index + match[0].length;
      rawSkipEndTag = '';
      continue;
    }

    const lt = source.indexOf('<', pos);
    if (lt < 0) {
      tokens.push({ kind: 'text', value: source.slice(pos) });
      break;
    }
    if (lt > pos) {
      tokens.push({ kind: 'text', value: source.slice(pos, lt) });
    }
    if (source.startsWith('<!--', lt)) {
      const endComment = source.indexOf('-->', lt + 4);
      pos = endComment < 0 ? source.length : endComment + 3;
      continue;
    }
    if (source.startsWith('<!', lt) || source.startsWith('<?', lt)) {
      const gt = source.indexOf('>', lt + 2);
      pos = gt < 0 ? source.length : gt + 1;
      continue;
    }

    // Scan tag end '>' ignoring quotes inside attributes
    let quote = '';
    let i = lt + 1;
    for (; i < source.length; i += 1) {
      const ch = source[i];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    if (i >= source.length) break;

    const rawTag = source.slice(lt + 1, i).trim();
    pos = i + 1;
    if (!rawTag) continue;

    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim().split(/\s+/)[0].toLowerCase();
      if (/^[a-z0-9:-]+$/i.test(closeName)) tokens.push({ kind: 'close', tag: closeName });
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const stripped = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = stripped.search(/\s/);
    const tag = (spaceIdx < 0 ? stripped : stripped.slice(0, spaceIdx)).toLowerCase();
    if (!/^[a-z0-9:-]+$/i.test(tag)) continue;

    const attrs = spaceIdx < 0 ? Object.create(null) : parseTagAttributes(stripped.slice(spaceIdx + 1));
    tokens.push({
      kind: 'open',
      tag,
      attrs,
      selfClosing: selfClosing || VOID_TAGS.has(tag),
    });

    if (!selfClosing && !VOID_TAGS.has(tag) && (tag === 'script' || tag === 'style')) {
      rawSkipEndTag = tag;
    }
  }
  return tokens;
}

function buildHtmlTree(html) {
  const root = { tag: '#root', attrs: Object.create(null), children: [] };
  const stack = [root];
  const tokens = tokenizeHtml(html);

  for (const token of tokens) {
    if (token.kind === 'text') {
      stack[stack.length - 1].children.push({ kind: 'text', text: token.value });
      continue;
    }
    if (token.kind === 'open') {
      const node = {
        kind: 'element',
        tag: token.tag,
        attrs: token.attrs,
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      if (!token.selfClosing && stack.length < 120) {
        stack.push(node);
      }
      continue;
    }
    if (token.kind === 'close') {
      for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
        if (stack[idx].tag === token.tag) {
          stack.length = idx;
          break;
        }
      }
    }
  }
  return root;
}

function findElements(node, predicate, out = []) {
  if (!node || node.kind === 'text') return out;
  if (node.tag && predicate(node)) out.push(node);
  for (const child of node.children || []) {
    findElements(child, predicate, out);
  }
  return out;
}

const INLINE_BLOCK_BREAK_TAGS = new Set([
  'div', 'section', 'article', 'main', 'header', 'footer', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'li', 'tr', 'blockquote', 'pre', 'figure', 'figcaption', 'br', 'hr', 'time', 'dt', 'dd',
]);

function collectPlainText(node, preserveWhitespace = false) {
  if (!node) return '';
  if (node.kind === 'text') return decodeHtmlEntities(node.text);
  if (SKIP_SUBTREE_TAGS.has(node.tag)) return '';
  if (node.tag === 'br') return '\n';
  const inner = (node.children || []).map(c => collectPlainText(c, preserveWhitespace || node.tag === 'pre')).join('');
  if (preserveWhitespace || node.tag === 'pre') return inner;
  return INLINE_BLOCK_BREAK_TAGS.has(node.tag) ? ` ${inner} ` : inner;
}

function isHiddenOrChromeNode(node, withinArticle = false) {
  if (!node || node.kind !== 'element') return false;
  if (SKIP_SUBTREE_TAGS.has(node.tag)) return true;
  if (node.attrs['aria-hidden'] === 'true' || Object.hasOwn(node.attrs, 'hidden')) return true;
  if (/(?:^|;)\s*display\s*:\s*none\b/i.test(node.attrs.style || '')) return true;
  if (CHROME_TAGS.has(node.tag)) return true;
  if (node.tag === 'header' && !withinArticle) return true;
  if (CHROME_ROLE_RE.test(node.attrs.role || '')) return true;
  const clsId = `${node.attrs.class || ''} ${node.attrs.id || ''}`;
  if (!withinArticle && CHROME_CLASS_RE.test(clsId)) return true;
  return false;
}

function extractInlineRuns(node, baseUrl, style = {}) {
  const runs = [];
  const pushRun = (kind, text, extra = {}) => {
    const clean = decodeHtmlEntities(text).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ');
    if (!clean) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.kind === kind && prev.href === extra.href) {
      prev.text += clean;
    } else {
      runs.push({ kind, text: clean, ...extra });
    }
  };

  const ensureBoundarySpace = (nextNode) => {
    if (!runs.length) return;
    const prevText = runs[runs.length - 1].text || '';
    if (!prevText || /[\s(["'“‘/-]$/.test(prevText)) return;
    const upcoming = collapseInline(collectPlainText(nextNode));
    if (upcoming && !/^[,.;:!?)}\]”’]/.test(upcoming)) {
      pushRun('text', ' ');
    }
  };

  const walk = (curr, active) => {
    if (!curr) return;
    if (curr.kind === 'text') {
      const kind = active.href ? 'link' : active.code ? 'code' : active.strong ? 'strong' : active.em ? 'em' : 'text';
      pushRun(kind, curr.text, active.href ? { href: active.href } : {});
      return;
    }
    if (SKIP_SUBTREE_TAGS.has(curr.tag)) return;
    if (curr.tag === 'br') {
      pushRun('text', ' ');
      return;
    }
    const isVisualSegment =
      curr.tag === 'div' ||
      curr.tag === 'p' ||
      /\b(?:line|line-inner|pill|badge|tag|chip|stat|meta)\b/i.test(curr.attrs?.class || '');
    if (isVisualSegment) ensureBoundarySpace(curr);

    const next = { ...active };
    if (curr.tag === 'strong' || curr.tag === 'b') next.strong = true;
    else if (curr.tag === 'em' || curr.tag === 'i') next.em = true;
    else if (curr.tag === 'code' || curr.tag === 'kbd' || curr.tag === 'samp') next.code = true;
    else if (curr.tag === 'a') {
      if (runs.length && runs[runs.length - 1].kind === 'link') {
        pushRun('text', ' · ');
      }
      const safeHref = resolveSafeHttpUrl(curr.attrs.href, baseUrl);
      if (safeHref) next.href = safeHref;
    }
    for (const child of curr.children || []) walk(child, next);
  };

  walk(node, style);
  if (runs.length) {
    runs[0].text = runs[0].text.replace(/^ +/, '');
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/ +$/, '');
  }
  return runs.filter(r => r.text.length > 0);
}

function extractPreCodeText(node) {
  if (!node) return '';
  if (node.kind === 'text') return decodeHtmlEntities(node.text);
  if (SKIP_SUBTREE_TAGS.has(node.tag)) return '';
  if (node.tag === 'br') return '\n';
  const cls = node.attrs?.class || '';
  if (node.tag === 'span' && /\b(?:ln|line-number|linenumber|gutter)\b/i.test(cls)) return '';
  const inner = (node.children || []).map(extractPreCodeText).join('');
  const isCodeLine =
    (node.tag === 'span' || node.tag === 'div') && /\b(?:cl|line|code-line|hljs-ln-line)\b/i.test(cls);
  if (isCodeLine || node.tag === 'tr' || node.tag === 'div' || node.tag === 'p') {
    return inner.endsWith('\n') ? inner : `${inner}\n`;
  }
  return inner;
}

const runsToText = runs => collapseInline((runs || []).map(r => r.text).join(''));

function pickImageUrl(attrs, baseUrl) {
  const candidates = [attrs['data-src'], attrs['data-lazy-src'], attrs['data-original'], attrs.src];
  for (const raw of candidates) {
    const candidate = String(raw || '').trim();
    if (!candidate || /^data:/i.test(candidate)) continue;
    const url = resolveSafeHttpUrl(candidate, baseUrl);
    if (url) return url;
  }
  if (attrs.srcset) {
    const firstPart = String(attrs.srcset).split(',')[0]?.trim().split(/\s+/)[0];
    const url = resolveSafeHttpUrl(firstPart, baseUrl);
    if (url) return url;
  }
  return null;
}

function isTinyPixelImage(attrs, url) {
  const w = Number.parseInt(attrs.width, 10);
  const h = Number.parseInt(attrs.height, 10);
  if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0) {
    if (w <= 40 && h <= 40) return true;
    if (Math.max(w, h) <= 64 && /(?:icon|logo|badge|avatar|emoji)/i.test(`${attrs.alt || ''} ${attrs.class || ''} ${url || ''}`)) return true;
  }
  if (/1x1|spacer|pixel|tracking|search[-_ ]?icon/i.test(`${attrs.alt || ''} ${attrs.class || ''} ${url || ''}`)) return true;
  return false;
}

function extractList(listNode, baseUrl, depth = 0) {
  const items = [];
  for (const child of listNode.children || []) {
    if (child.kind !== 'element' || child.tag !== 'li') continue;
    const inlineParts = [];
    const nestedLists = [];
    for (const liChild of child.children || []) {
      if (liChild.kind === 'element' && (liChild.tag === 'ul' || liChild.tag === 'ol')) {
        if (depth < 2) nestedLists.push(liChild);
      } else {
        inlineParts.push(...extractInlineRuns(liChild, baseUrl));
      }
    }
    const text = runsToText(inlineParts);
    const children = nestedLists.map(sub => ({
      type: sub.tag,
      start: Number.parseInt(sub.attrs?.start, 10) || 1,
      items: extractList(sub, baseUrl, depth + 1),
    })).filter(sub => sub.items.length > 0);
    if (text || children.length) {
      items.push({ text, runs: inlineParts, children });
    }
  }
  return items;
}

function extractTable(tableNode, baseUrl) {
  let caption = '';
  const headers = [];
  const rows = [];
  const rowNodes = findElements(tableNode, n => n.tag === 'tr');
  const captionNode = findElements(tableNode, n => n.tag === 'caption')[0];
  if (captionNode) caption = collapseInline(collectPlainText(captionNode));

  for (const tr of rowNodes) {
    if (rows.length + headers.length >= 60) break;
    const cellNodes = (tr.children || []).filter(c => c.kind === 'element' && (c.tag === 'th' || c.tag === 'td'));
    if (!cellNodes.length) continue;
    const allTh = cellNodes.every(c => c.tag === 'th');
    const cells = cellNodes.slice(0, 16).map(cell => {
      const runs = extractInlineRuns(cell, baseUrl);
      const text = runsToText(runs);
      return { text, runs };
    });
    if (cells.every(c => !c.text)) continue;
    if (allTh || (headers.length === 0 && tr.children.some(c => c.tag === 'th'))) {
      headers.push(cells);
    } else {
      rows.push(cells);
    }
  }

  if (!headers.length && rows.length <= 1 && (rows[0]?.length || 0) <= 1) return null;
  if (!headers.length && !rows.length) return null;
  const text = [...headers, ...rows].map(r => r.map(c => c.text).join(' | ')).join('\n');
  return { caption, headers, rows, text };
}

function extractMetaMap(headOrRoot) {
  const metas = Object.create(null);
  for (const m of findElements(headOrRoot, n => n.tag === 'meta')) {
    const key = (m.attrs.property || m.attrs.name || m.attrs.itemprop || '').trim().toLowerCase();
    const content = collapseInline(m.attrs.content || '');
    if (key && content && !metas[key]) metas[key] = content;
  }
  return metas;
}

export function extractStructuredHtmlDocument(html, baseUrl = '') {
  const root = buildHtmlTree(html);
  const titleNode = findElements(root, n => n.tag === 'title')[0];
  const metas = extractMetaMap(root);

  const h1Candidate = findElements(root, n => n.tag === 'h1')[0];
  const title = metas['og:title'] || metas['twitter:title'] || collapseInline(collectPlainText(titleNode)) || collapseInline(collectPlainText(h1Candidate)) || 'Untitled Web Document';
  const description = metas.description || metas['og:description'] || metas['twitter:description'] || '';
  const author = metas.author || metas['article:author'] || '';
  const publishedAt = metas['article:published_time'] || metas.pubdate || metas.date || '';
  const siteName = metas['og:site_name'] || (baseUrl ? (() => { try { return new URL(baseUrl).hostname; } catch { return ''; } })() : '');

  const bodyNode = findElements(root, n => n.tag === 'body')[0] || root;
  const mainCandidates = [
    ...findElements(bodyNode, n => n.tag === 'article'),
    ...findElements(bodyNode, n => n.tag === 'main' || n.attrs.role === 'main'),
  ];

  let contentRoot = bodyNode;
  let withinArticle = false;
  if (mainCandidates.length) {
    let best = null;
    let bestLen = 0;
    for (const cand of mainCandidates) {
      const len = collapseInline(collectPlainText(cand)).length;
      if (len > bestLen) {
        best = cand;
        bestLen = len;
      }
    }
    const bodyLen = collapseInline(collectPlainText(bodyNode)).length;
    if (best && (bestLen >= 160 || bestLen >= bodyLen * 0.28)) {
      contentRoot = best;
      withinArticle = true;
    }
  }

  const blocks = [];
  const toc = [];
  const seenImages = new Set();
  const seenLinks = new Map();
  let seq = 0;
  let firstH1Skipped = false;

  const recordLinksFromRuns = runs => {
    for (const run of runs || []) {
      if (run.kind === 'link' && run.href && !seenLinks.has(run.href)) {
        seenLinks.set(run.href, { url: run.href, label: run.text || run.href });
      }
    }
  };

  const pushBlock = block => {
    seq += 1;
    blocks.push({ id: `b-${seq}`, ...block });
  };

  const walkContent = (node, insideArticle = withinArticle) => {
    if (!node || node.kind !== 'element') return;
    if (isHiddenOrChromeNode(node, insideArticle)) return;
    const tag = node.tag;

    if (tag === 'article' || tag === 'main') {
      for (const child of node.children || []) walkContent(child, true);
      return;
    }

    if (/^h[1-4]$/.test(tag)) {
      const runs = extractInlineRuns(node, baseUrl);
      const text = runsToText(runs);
      if (!text) return;
      if (tag === 'h1' && !firstH1Skipped && text.toLowerCase() === title.toLowerCase()) {
        firstH1Skipped = true;
        return;
      }
      firstH1Skipped = true;
      const anchorId = `sec-${toc.length + 1}-${text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'section'}`;
      recordLinksFromRuns(runs);
      toc.push({ id: anchorId, level: tag, text });
      pushBlock({ type: tag, anchorId, text, runs });
      return;
    }

    if (tag === 'p') {
      // Check if paragraph contains a meaningful standalone image
      const imgs = findElements(node, n => n.tag === 'img');
      const runs = extractInlineRuns(node, baseUrl);
      const text = runsToText(runs);
      if (text) {
        recordLinksFromRuns(runs);
        pushBlock({ type: 'p', text, runs });
      }
      for (const img of imgs) {
        const src = pickImageUrl(img.attrs, baseUrl);
        if (src && !seenImages.has(src) && !isTinyPixelImage(img.attrs, src)) {
          seenImages.add(src);
          const alt = collapseInline(img.attrs.alt || '');
          pushBlock({ type: 'image', src, alt, caption: alt, text: alt || src });
        }
      }
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = extractList(node, baseUrl, 0);
      if (!items.length) return;
      const flattenText = items.map(it => it.text).filter(Boolean).join('\n');
      items.forEach(it => recordLinksFromRuns(it.runs));
      pushBlock({
        type: tag,
        start: Number.parseInt(node.attrs.start, 10) || 1,
        items,
        text: flattenText,
      });
      return;
    }

    if (tag === 'blockquote') {
      const runs = extractInlineRuns(node, baseUrl);
      const text = runsToText(runs);
      if (!text) return;
      recordLinksFromRuns(runs);
      const cite = resolveSafeHttpUrl(node.attrs.cite, baseUrl);
      pushBlock({ type: 'blockquote', text, runs, cite });
      return;
    }

    if (tag === 'pre') {
      const codeNode = findElements(node, n => n.tag === 'code')[0];
      const langMatch = /(?:language-|lang-)([A-Za-z0-9_+-]+)/i.exec(codeNode?.attrs?.class || node.attrs?.class || '');
      const raw = extractPreCodeText(node).replace(/^\n+|\n+$/g, '');
      if (!raw.trim()) return;
      pushBlock({ type: 'pre', language: langMatch ? langMatch[1] : '', text: raw });
      return;
    }

    if (tag === 'table') {
      const tbl = extractTable(node, baseUrl);
      if (!tbl) return;
      tbl.headers.flat().forEach(c => recordLinksFromRuns(c.runs));
      tbl.rows.flat().forEach(c => recordLinksFromRuns(c.runs));
      pushBlock({ type: 'table', ...tbl });
      return;
    }

    if (tag === 'figure') {
      const img = findElements(node, n => n.tag === 'img')[0];
      const capNode = findElements(node, n => n.tag === 'figcaption')[0];
      const preNode = findElements(node, n => n.tag === 'pre')[0];
      const tableNode = findElements(node, n => n.tag === 'table')[0];
      if (preNode) { walkContent(preNode, insideArticle); return; }
      if (tableNode) { walkContent(tableNode, insideArticle); return; }
      if (img) {
        const src = pickImageUrl(img.attrs, baseUrl);
        if (src && !seenImages.has(src) && !isTinyPixelImage(img.attrs, src)) {
          seenImages.add(src);
          const alt = collapseInline(img.attrs.alt || '');
          const caption = collapseInline(collectPlainText(capNode)) || alt;
          pushBlock({ type: 'image', src, alt, caption, text: caption || src });
          return;
        }
      }
    }

    if (tag === 'img') {
      const src = pickImageUrl(node.attrs, baseUrl);
      if (src && !seenImages.has(src) && !isTinyPixelImage(node.attrs, src)) {
        seenImages.add(src);
        const alt = collapseInline(node.attrs.alt || '');
        pushBlock({ type: 'image', src, alt, caption: alt, text: alt || src });
      }
      return;
    }

    if (tag === 'a') {
      const safeHref = resolveSafeHttpUrl(node.attrs.href, baseUrl);
      const nestedBlocks = findElements(
        node,
        c => c !== node && /^(?:div|section|article|main|p|h[1-6]|ul|ol|blockquote)$/.test(c.tag)
      );
      if (nestedBlocks.length > 0) {
        const headingEl =
          findElements(node, n => /^h[1-4]$/.test(n.tag))[0] ||
          findElements(node, n => /[_-](?:heading|title)\b|\bcard[-_]?(?:title|heading)\b/i.test(n.attrs?.class || ''))[0];
        const cardTitle = collapseInline(collectPlainText(headingEl));
        const pEls = findElements(node, n => n.tag === 'p');
        const cardExcerpt = collapseInline(pEls.map(p => collectPlainText(p)).join(' '));

        const leafTexts = [];
        for (const el of nestedBlocks) {
          if (el === headingEl || /^(?:h[1-6]|p)$/.test(el.tag)) continue;
          const hasChildBlocks = (el.children || []).some(
            c => c.kind === 'element' && /^(?:div|section|article|p|h[1-6]|ul|ol|blockquote)$/.test(c.tag)
          );
          if (hasChildBlocks) continue;
          const t = collapseInline(collectPlainText(el));
          if (
            t &&
            t !== cardTitle &&
            !cardExcerpt.includes(t) &&
            !/^(?:read more|learn more|view post|view more|explore now|continue reading|open)$/i.test(t) &&
            !leafTexts.includes(t)
          ) {
            leafTexts.push(t);
          }
        }
        const cardMeta = leafTexts.slice(0, 3).join(' · ');

        if (cardTitle && safeHref) {
          const anchorId = `sec-${toc.length + 1}-${cardTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'card'}`;
          if (!seenLinks.has(safeHref)) seenLinks.set(safeHref, { url: safeHref, label: cardTitle });
          toc.push({ id: anchorId, level: 'h2', text: cardTitle });
          pushBlock({
            type: 'card',
            anchorId,
            title: cardTitle,
            meta: cardMeta,
            excerpt: cardExcerpt,
            href: safeHref,
            cta: 'Read more',
            text: [cardTitle, cardMeta, cardExcerpt].filter(Boolean).join('\n'),
          });
          return;
        }
        for (const child of node.children || []) walkContent(child, insideArticle);
        return;
      }

      const label = collapseInline(collectPlainText(node));
      if (safeHref) {
        if (!seenLinks.has(safeHref)) seenLinks.set(safeHref, { url: safeHref, label: label || safeHref });
        if (label.length >= 2) {
          pushBlock({ type: 'p', text: label, runs: [{ kind: 'link', text: label, href: safeHref }] });
        }
      }
      return;
    }

    if (tag === 'hr') {
      if (blocks.length && blocks[blocks.length - 1].type !== 'hr') {
        pushBlock({ type: 'hr', text: '' });
      }
      return;
    }

    // Convert container grids of direct <a> tiles/pills (no prose text between them)
    // into structured link lists instead of gluing sibling link labels into one run-on paragraph.
    if (tag === 'div' || tag === 'section') {
      const elemChildren = (node.children || []).filter(c => c.kind === 'element' && !isHiddenOrChromeNode(c, insideArticle));
      const directLinks = elemChildren.filter(c => c.tag === 'a');
      const directText = (node.children || []).filter(c => c.kind === 'text').map(c => c.text).join('').trim();
      const linksHaveNestedCards = directLinks.some(
        a => findElements(a, c => c !== a && /^(?:div|section|article|p|h[1-6]|ul|ol)$/.test(c.tag)).length > 0
      );
      if (elemChildren.length >= 2 && directLinks.length === elemChildren.length && !directText && !linksHaveNestedCards) {
        const items = directLinks
          .map(a => {
            const href = resolveSafeHttpUrl(a.attrs.href, baseUrl);
            const label = collapseInline(collectPlainText(a));
            if (!href || !label) return null;
            return { text: label, runs: [{ kind: 'link', text: label, href }], children: [] };
          })
          .filter(Boolean);
        if (items.length >= 2) {
          items.forEach(it => recordLinksFromRuns(it.runs));
          pushBlock({ type: 'ul', start: 1, items, text: items.map(it => it.text).join('\n') });
          return;
        }
      }
    }

    // Recurse whenever any descendant element is a structural/block node so card grids
    // (such as <div class="grid"><a href="..."><div><h2>...</h2></div></a></div>)
    // are never collapsed into a single inline paragraph.
    const hasBlockDescendant = findElements(
      node,
      c => c !== node && /^(?:div|section|article|main|p|h[1-6]|ul|ol|table|blockquote|pre|figure|hr)$/.test(c.tag)
    ).length > 0;
    if (!hasBlockDescendant && (tag === 'div' || tag === 'section' || tag === 'dd' || tag === 'dt')) {
      const runs = extractInlineRuns(node, baseUrl);
      const text = runsToText(runs);
      if (text.length >= 16 || (tag === 'dt' && text.length >= 2)) {
        recordLinksFromRuns(runs);
        pushBlock({ type: tag === 'dt' ? 'h4' : 'p', text, runs });
        return;
      }
    }

    for (const child of node.children || []) walkContent(child, insideArticle);
  };

  walkContent(contentRoot, withinArticle);

  const extractedBodyBlockCount = blocks.length;

  // Only use og:image as a fallback visual when the page yielded no inline blocks at all
  if (blocks.length === 0 && seenImages.size === 0 && metas['og:image']) {
    const heroUrl = resolveSafeHttpUrl(metas['og:image'], baseUrl);
    if (heroUrl) {
      seenImages.add(heroUrl);
      blocks.push({ id: 'b-hero', type: 'image', src: heroUrl, alt: title, caption: '', text: title });
    }
  }

  const plainText = [
    title,
    description,
    ...blocks.map(b => b.text).filter(Boolean),
  ].filter(Boolean).join('\n\n');

  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
  const readingMinutes = Math.max(1, Math.round(wordCount / 210));
  const headingCount = toc.length;
  const links = [...seenLinks.values()].slice(0, 60);

  const lowerRaw = String(html || '').toLowerCase();
  const hasBotGatePhrase = /(?:checking your browser|cf-browser-verification|just a moment|enable javascript and cookies|attention required!\s*\|\s*cloudflare|please turn javascript on|g-recaptcha|hcaptcha)/i.test(lowerRaw);
  const hasSpaMount = /<(?:div|main)\b[^>]*(?:id=["'](?:root|app|__next)["'])[^>]*>\s*<\/(?:div|main)>/i.test(html);
  const noscriptText = findElements(root, n => n.tag === 'noscript').map(n => collapseInline(collectPlainText(n))).join(' ');
  const isLikelyJsShell = Boolean(
    hasBotGatePhrase ||
    ((extractedBodyBlockCount === 0 || wordCount < 45) && (hasSpaMount || /enable javascript|requires javascript/i.test(noscriptText)))
  );
  const shellNotice = hasBotGatePhrase
    ? 'The remote server returned an anti-bot or security verification challenge page rather than full article content.'
    : isLikelyJsShell
      ? 'This URL returns a client-side JavaScript application shell with little or no static HTML prose. Check HTML Source to see the exact server payload — Public Data Fetch reads static HTTP HTML without running page scripts or bypassing logins.'
      : '';

  return {
    kind: 'html',
    title,
    description,
    author,
    publishedAt,
    siteName,
    blocks,
    toc,
    links,
    plainText,
    wordCount,
    readingMinutes,
    headingCount,
    imageCount: seenImages.size,
    tableCount: blocks.filter(b => b.type === 'table').length,
    isLikelyJsShell,
    shellNotice,
  };
}

const PRICE_PATTERN = /(?:(?:US|CA|AU)?\$\s?\d[\d,]*(?:\.\d{1,2})?|£\s?\d[\d,]*(?:\.\d{1,2})?|€\s?\d[\d,]*(?:\.\d{1,2})?|¥\s?\d[\d,]*|(?:PKR|Rs\.?|USD|EUR|GBP|INR|AED)\s?\d[\d,]*(?:\.\d{1,2})?)/i;

function extractRepeatingCardRow(node, baseUrl) {
  const headingEl =
    findElements(node, n => /^h[1-4]$/.test(n.tag) && !/\bprice\b/i.test(n.attrs?.class || ''))[0] ||
    findElements(node, n => /\b(?:title|product[-_]?name|post[-_]?title)\b/i.test(n.attrs?.class || '') && n.tag !== 'p')[0];

  const linkEl =
    (headingEl ? findElements(headingEl, n => n.tag === 'a' && n.attrs?.href)[0] : null) ||
    findElements(node, n => n.tag === 'a' && n.attrs?.href && (n.attrs?.title || collapseInline(collectPlainText(n)).length >= 2))[0];

  const rawTitle =
    collapseInline(linkEl?.attrs?.title || '') ||
    collapseInline(collectPlainText(headingEl)) ||
    collapseInline(collectPlainText(linkEl));
  const title = rawTitle.slice(0, 180);
  if (!title) return null;

  const href = linkEl ? resolveSafeHttpUrl(linkEl.attrs.href, baseUrl) : null;

  const priceEl = findElements(
    node,
    n => /\bprice(?:_color)?\b/i.test(n.attrs?.class || '') || /price/i.test(n.attrs?.itemprop || '')
  )[0];
  let price = priceEl ? collapseInline(collectPlainText(priceEl)).slice(0, 40) : '';
  if (!price) {
    const fullText = collapseInline(collectPlainText(node));
    const m = PRICE_PATTERN.exec(fullText);
    if (m) price = m[0].trim();
  }

  const timeEl = findElements(node, n => n.tag === 'time')[0];
  const dateText = timeEl ? collapseInline(collectPlainText(timeEl)).slice(0, 60) : '';

  const availEl = findElements(node, n => /\b(?:instock|availability|out[-_]?of[-_]?stock|stock)\b/i.test(n.attrs?.class || ''))[0];
  const availability = availEl ? collapseInline(collectPlainText(availEl)).slice(0, 40) : '';

  const ratingEl = findElements(node, n => /\bstar-rating\b/i.test(n.attrs?.class || ''))[0];
  let rating = '';
  if (ratingEl) {
    const words = String(ratingEl.attrs.class || '').split(/\s+/).filter(w => w && !/^star-rating$/i.test(w));
    if (words.length) rating = `${words[0]} star`;
  }

  const metaParts = [dateText, availability, rating].filter(Boolean);
  const meta = metaParts.join(' · ');

  const pEls = findElements(node, n => n.tag === 'p');
  const excerptCandidate = pEls
    .filter(p => {
      const cls = p.attrs?.class || '';
      if (/\b(?:price|availability|instock|star-rating)\b/i.test(cls)) return false;
      const t = collapseInline(collectPlainText(p));
      if (!t || t === price || t === title || t.length < 12) return false;
      return true;
    })
    .map(p => collapseInline(collectPlainText(p)))[0] || '';
  const excerpt = excerptCandidate.slice(0, 220);

  const imgEl = findElements(node, n => n.tag === 'img')[0];
  const image = imgEl ? (pickImageUrl(imgEl.attrs, baseUrl) || '') : '';
  const validImage = image && imgEl && !isTinyPixelImage(imgEl.attrs, image) ? image : '';

  return { Title: title, Price: price, Meta: meta, Excerpt: excerpt, Link: href || '', Image: validImage };
}

/**
 * Extracts genuine repeating structured items (blog posts, books, product cards)
 * directly from parsed HTML AST. Never invents fields; returns only columns with real data.
 */
export function extractRepeatingItemsFromHtml(rawHtml, baseUrl = '') {
  const root = buildHtmlTree(rawHtml);

  const buildResult = (nodes, badge, label) => {
    const seen = new Set();
    const rows = [];
    for (const node of nodes) {
      const row = extractRepeatingCardRow(node, baseUrl);
      if (!row) continue;
      const dedupeKey = `${row.Title.toLowerCase()}|${row.Link}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      rows.push(row);
    }
    if (rows.length < 2) return null;
    const candidateCols = ['Title', 'Price', 'Meta', 'Excerpt', 'Link', 'Image'];
    const columns = candidateCols.filter(col => rows.some(r => Boolean(r[col])));
    return {
      label,
      badge,
      columns,
      rows: rows.map(r => Object.fromEntries(columns.map(c => [c, r[c] || '']))),
    };
  };

  // Strategy 1: Semantic <article> items (blogs, product_pod listings, news feeds)
  const articles = findElements(root, n => n.tag === 'article' && !isHiddenOrChromeNode(n, true));
  if (articles.length >= 2) {
    const hasPrices = articles.some(a =>
      findElements(a, n => /\bprice(?:_color)?\b/i.test(n.attrs?.class || '') || /price/i.test(n.attrs?.itemprop || '')).length > 0
    );
    const hasTime = articles.some(a => findElements(a, n => n.tag === 'time').length > 0);
    const label = hasPrices ? 'Detected products' : hasTime ? 'Detected posts' : 'Detected articles';
    const badge = hasPrices ? 'Product list' : hasTime ? 'Blog posts' : 'Repeating articles';
    const built = buildResult(articles, badge, label);
    if (built) return built;
  }

  // Strategy 2: Schema.org Product items
  const schemaProducts = findElements(
    root,
    n => /schema\.org\/Product\b/i.test(n.attrs?.itemtype || '') && !isHiddenOrChromeNode(n, true)
  );
  if (schemaProducts.length >= 2) {
    const built = buildResult(schemaProducts, 'Schema.org Product', 'Detected products');
    if (built) return built;
  }

  // Strategy 3: Repeated card/thumbnail/product sibling blocks inside a container
  const cardCandidates = findElements(
    root,
    n => /^(?:div|li)$/.test(n.tag) &&
      /(?:^|[\s_-])(?:product[-_]?card|product[-_]?item|product[-_]?pod|card\b|thumbnail|listing[-_]?item|post[-_]?card)(?:$|[\s_-])/i.test(n.attrs?.class || '') &&
      !isHiddenOrChromeNode(n, true)
  );
  if (cardCandidates.length >= 2) {
    const hasPrices = cardCandidates.some(a => PRICE_PATTERN.test(collapseInline(collectPlainText(a))));
    const built = buildResult(cardCandidates, hasPrices ? 'Product cards' : 'Card list', hasPrices ? 'Detected products' : 'Detected items');
    if (built) return built;
  }

  return null;
}

export function inspectPreviewHtml(rawHtml) {
  const html = String(rawHtml || '');
  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?(?:javascript:|expression\s*\()[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '')
    .replace(/<(?:iframe|frame|frameset|object|embed|applet)\b[^>]*>[\s\S]*?<\/(?:iframe|frame|frameset|object|embed|applet)>/gi, '')
    .replace(/<(?:iframe|frame|embed)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    // Strip integrity/crossorigin on <link> stylesheets so opaque null-origin <iframe sandbox=""> can apply fetched CSS
    .replace(/<link\b([^>]*)>/gi, (_full, attrs) => {
      const cleanedAttrs = attrs
        .replace(/\s+(?:integrity|crossorigin)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      return `<link${cleanedAttrs}>`;
    })
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|action|formaction)\s*=\s*(['"])\s*(?:javascript|vbscript|data:text\/html|data:image\/svg\+xml):[^'"]*\2/gi, '$1=$2#$2')
    // Neutralize SSR anti-FOUC full-page visibility:hidden wrappers so static sandboxed previews remain visible without JS hydration
    .replace(/style\s*=\s*(["'])([^"']*)\1/gi, (full, quote, styleVal) => {
      if (!/visibility\s*:\s*hidden/i.test(styleVal) || !/min-height\s*:\s*100(?:vh|%)/i.test(styleVal)) return full;
      return `style=${quote}${styleVal.replace(/visibility\s*:\s*hidden/gi, 'visibility:visible')}${quote}`;
    });

  const bodyOnly = stripped
    .replace(/^[\s\S]*?<body\b[^>]*>/i, '')
    .replace(/<\/body>[\s\S]*$/i, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const hasVisibleMedia = /<(?:img|table|h[1-6]|p|article|section)\b/i.test(stripped);

  return {
    sanitizedHtml: stripped,
    renderable: bodyOnly.length >= 12 || hasVisibleMedia,
    renderableTextLength: bodyOnly.length,
  };
}
