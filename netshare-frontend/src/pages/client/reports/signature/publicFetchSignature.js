/** First screen of the public data fetch report. Pure: no React, no I/O. */
import { plural } from './text.js';

/** The page reader keeps at most this many links (readerHtmlParser.js). */
export const LINK_LIMIT = 60;
const ADDRESS_COLUMNS = new Set(['Link', 'URL', 'Image']);

const LIST_NOUNS = {
  'Detected products': ['product', 'products'],
  'Detected posts': ['post', 'posts'],
  'Detected articles': ['article', 'articles'],
  'Detected items': ['item', 'items'],
};
const NOUNS = {
  facts: ['page fact', 'page facts'],
  links: ['link', 'links'],
  images: ['image', 'images'],
  headings: ['heading', 'headings'],
  tables: ['table row', 'table rows'],
  text: ['text block', 'text blocks'],
};

/** "20 products", "1 link". A JSON list has no known item type, so its rows are "records". */
export const datasetCountText = (dataset) => {
  const [one, many] = dataset?.id === 'list' ? (LIST_NOUNS[dataset.label] || ['record', 'records']) : (NOUNS[dataset?.id] || ['row', 'rows']);
  return plural(dataset?.rows?.length || 0, one, many);
};

/** The repeating list when one was found, else the largest other dataset. Page facts come last. */
export const pickMainDataset = (datasets = []) => {
  const filled = datasets.filter((dataset) => dataset?.rows?.length > 0);
  const list = filled.find((dataset) => dataset.id === 'list');
  if (list) return list;
  const others = filled.filter((dataset) => dataset.id !== 'facts').sort((a, b) => b.rows.length - a.rows.length);
  return others[0] || filled[0] || null;
};

/** Up to four text columns for the small table. With fewer than three, addresses fill the table up to three. */
export const previewColumns = (columns = []) => {
  const text = columns.filter((column) => !ADDRESS_COLUMNS.has(column)).slice(0, 4);
  const addresses = columns.filter((column) => ADDRESS_COLUMNS.has(column)).slice(0, Math.max(0, 3 - text.length));
  return columns.filter((column) => text.includes(column) || addresses.includes(column));
};

const hasValue = (value) => value !== null && value !== undefined && String(value).trim() !== '';

/** How complete the rows are. percent is null without rows. */
export const fieldFill = (dataset) => {
  const rows = dataset?.rows || [];
  const columns = dataset?.columns || [];
  const fields = columns.map((column) => ({ column, filled: rows.filter((row) => hasValue(row?.[column])).length, total: rows.length }));
  const cells = rows.length * columns.length;
  const filled = fields.reduce((sum, field) => sum + field.filled, 0);
  return { percent: cells > 0 ? Math.round((filled / cells) * 100) : null, fields };
};

/** Page title as written on the page, else the site address. */
export const pageName = ({ doc = null, host }) => (doc?.kind === 'html' && doc.title ? doc.title : host);

export const buildFetchVerdict = ({ dataset, doc = null, host }) => {
  if (!dataset) {
    return { lead: `No data could be extracted from ${pageName({ doc, host })}`, sub: 'The page was read, but it has no list, table, link or text that could be turned into rows.' };
  }
  const { percent } = fieldFill(dataset);
  return {
    lead: `${datasetCountText(dataset)} extracted from ${pageName({ doc, host })}`,
    sub: [
      doc?.kind === 'html' && dataset.id !== 'list' ? 'No repeating list was found on this page.' : null,
      percent === null ? null : `${percent}% of the fields are filled.`,
      '1 page read, no further pages followed.',
    ].filter(Boolean).join(' '),
  };
};

export const buildFetchPills = ({ dataset = null, datasets = [], doc = null, error = null }) => {
  const pills = [];
  if (doc?.isLikelyJsShell) {
    const botCheck = /anti-bot|security verification/i.test(doc.shellNotice || '');
    pills.push({ id: 'shell', tone: 'bad', label: botCheck ? 'The site showed a bot check instead of the page' : 'The page needs JavaScript, so little text was found', drawerSection: 'text' });
  }
  if (/robots/i.test(error || '')) pills.push({ id: 'robots', tone: 'warn', label: 'The site asks robots not to read this page', drawerSection: 'execution' });
  if (dataset) pills.push({ id: 'columns', tone: 'neutral', label: `Columns: ${dataset.columns.join(', ')}`, drawerSection: 'fields' });
  const links = datasets.find((item) => item.id === 'links');
  if (links?.rows.length >= LINK_LIMIT) {
    pills.push({ id: 'links-limit', tone: 'warn', label: `Only the first ${LINK_LIMIT} links are kept`, drawerSection: 'links' });
  } else if (links?.rows.length > 0 && dataset?.id !== 'links') {
    pills.push({ id: 'links', tone: 'neutral', label: plural(links.rows.length, 'link'), drawerSection: 'links' });
  }
  return pills;
};

/** Valid JSON-LD blocks of the page, and how many could not be read. */
export const extractJsonLd = (html) => {
  const blocks = [];
  let invalid = 0;
  for (const match of String(html || '').matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      blocks.push(JSON.parse(match[1]));
    } catch {
      invalid += 1;
    }
  }
  return { blocks, invalid };
};
