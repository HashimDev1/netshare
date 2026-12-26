/**
 * Pure text comparison for the content change monitor. No network access and no database.
 *
 * 1. pageToLines     turns HTML into one line per visible block. Headings are marked with "# ".
 * 2. comparisonKey   removes what changes on its own (dates, "3 hours ago", points, view counts).
 * 3. diffLines       aligns both versions and returns only real edits, each with its section and context.
 * 4. describeChange  decides category, importance, headline and suggested action from those edits.
 */
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';

/** Raise this when pageToLines changes: stored snapshots of another version cannot be compared. */
export const CONTENT_NORMALIZER_VERSION = 2;

const MAX_TEXT = 32000;
const MAX_LINES = 1500;
const MAX_HUNKS = 25;

const collapse = (value) => String(value ?? '').replace(/[\s\u00a0\u200b]+/g, ' ').trim();
const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

// ── HTML to lines ─────────────────────────────────────────────────────────────

const REMOVED = [
  'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'input', 'select', 'textarea', 'head',
  '[hidden]', '[aria-hidden="true"]', '[data-ad]', '[data-ads]', '[data-tracking]', '.advertisement', '.ad-banner', '.ad-slot',
  '.cookie-banner', '#cookie-banner', '[class*="cookie-consent"]', '[id*="cookie-consent"]',
].join(', ');

const BLOCKS = new Set(('address article aside blockquote body button caption center dd details dialog div dl dt fieldset figcaption '
  + 'figure footer form h1 h2 h3 h4 h5 h6 header hr html legend li main nav ol p pre section summary table tbody td tfoot th thead tr ul').split(' '));
const HEADING = /^h[1-6]$/;

const TRACKING_PARAM = /([?&])(?:utm_[a-z0-9_]+|fbclid|gclid|yclid|mc_cid|mc_eid|_ga|sessionid|jsessionid|phpsessid|nonce|_t|_ts|cachebust)=[^&\s#]*/gi;

const stripTracking = (text) => text
  // Only words that carry URL parameters are cleaned, so a question keeps its question mark.
  .replace(/\S*[?&][\w.-]+=\S*/g, (word) => word.replace(TRACKING_PARAM, '$1').replace(/([?&])&+/g, '$1').replace(/[?&]+(?=$|#)/g, ''))
  .replace(/\bnonce=[a-zA-Z0-9_-]{8,}\b/gi, '')
  .replace(/\b(?:session|request|trace)[_-]?id[:=\s]+[a-zA-Z0-9-]{8,}\b/gi, '');

const tidy = (text) => collapse(stripTracking(text));

/** One line per block. A simple table row is one line, so a name stays next to its price. */
export const pageToLines = (raw, { sectionSelector = null } = {}) => {
  const input = String(raw || '');
  if (!/<[a-z][\s\S]*>/i.test(input)) {
    return input.split(/\r?\n/).map(tidy).filter(Boolean).slice(0, MAX_LINES);
  }
  const $ = cheerio.load(input);
  $(REMOVED).remove();
  const selected = sectionSelector ? $(sectionSelector) : $([]);
  if (!selected.length) $('nav, [role="navigation"]').remove();
  const roots = selected.length ? selected.toArray() : $('body').toArray();
  const lines = [];
  let buffer = '';
  const flush = (heading = false) => {
    const text = tidy(buffer);
    buffer = '';
    if (text && lines[lines.length - 1] !== text) lines.push(heading ? `# ${text}` : text);
  };
  const simpleRow = (node) => {
    const cells = $(node).children('td, th');
    if (!cells.length || cells.find('table, p, ul, ol, div, h1, h2, h3, h4').length) return null;
    const texts = cells.toArray().map((cell) => tidy($(cell).text())).filter((text) => text && !/^\d{1,4}[.)]$/.test(text));
    const text = texts.join(' · ');
    return text.length <= 300 ? text : null;
  };
  const walk = (node) => {
    if (node.type === 'text') { buffer += node.data; return; }
    if (node.type !== 'tag') return;
    if (node.name === 'br') { flush(); return; }
    if (node.name === 'tr') {
      const row = simpleRow(node);
      if (row !== null) { flush(); buffer = row; flush(); return; }
    }
    if (!BLOCKS.has(node.name)) { (node.children || []).forEach(walk); return; }
    flush();
    (node.children || []).forEach(walk);
    flush(HEADING.test(node.name));
  };
  roots.forEach((root) => { walk(root); flush(); });
  // List numbers and separators alone carry no content.
  return lines.filter((line) => /[\p{L}\p{N}]/u.test(line) && !/^\d{1,4}[.)]$/.test(line)).slice(0, MAX_LINES);
};

export const linesToText = (lines) => {
  let text = '';
  for (const line of lines) {
    if (text.length + line.length + 1 > MAX_TEXT) break;
    text += text ? `\n${line}` : line;
  }
  return text;
};

const isHeading = (line) => line.startsWith('# ');
const display = (line) => (isHeading(line) ? line.slice(2) : line);

// ── What changes on its own ───────────────────────────────────────────────────

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_NAME = '(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?';
const VOLATILE = [
  /\b(?:an?|\d+)\s+(?:second|sec|minute|min|hour|hr|day|week|month|year)s?\s+ago\b/gi,
  /\b(?:just now|yesterday)\b/gi,
  /\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:z|[+-]\d{2}:?\d{2})?)?\b/gi,
  new RegExp(`\\b(?:${DAY_NAME},?\\s+)?${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`, 'gi'),
  new RegExp(`\\b(?:${DAY_NAME},?\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\.?(?:,?\\s+\\d{4})?\\b`, 'gi'),
  /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g,
  /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?(?:\s*(?:utc|gmt|[ecmp][sd]t|pkt))?(?![\w:])/gi,
  /(?:©|\(c\)|copyright)\s*\d{4}(?:\s*[-–]\s*\d{4})?/gi,
  /\b\d[\d,.]*\s*[km]?\s+(?:points?|comments?|views?|likes?|votes?|upvotes?|repl(?:y|ies)|shares?|reactions?|followers?|reads?|watching|online)\b/gi,
];

/** The part of a line that counts as content. An empty key means the line holds only activity or dates. */
export const comparisonKey = (line) => {
  let removed = 0;
  let key = display(line);
  for (const pattern of VOLATILE) key = key.replace(pattern, () => { removed += 1; return ' '; });
  key = key.toLowerCase().replace(/[^\p{L}\p{N}\p{Sc}%.,+-]+/gu, ' ').trim();
  if (!removed) return key;
  const words = key.split(' ').filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  // "123 points by ana 3 hours ago | hide | 45 comments" is a counter line, not content.
  return (removed >= 2 && words <= 6) || words <= 1 ? '' : key;
};

/** Same value for pages that differ only in dates, counters, spacing or the order of lines. */
export const comparableHash = (text) => crypto.createHash('sha256')
  .update([...new Set(String(text || '').split('\n').map(comparisonKey).filter(Boolean))].sort().join('\n'), 'utf8')
  .digest('hex');

// ── Money ─────────────────────────────────────────────────────────────────────

const SYMBOLS = { $: 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '₨': 'PKR', RS: 'PKR', '¥': 'JPY' };
const CURRENCY = '[$€£₹₨¥]|\\b(?:USD|EUR|GBP|PKR|INR|AED|SAR|CAD|AUD|JPY)\\b|\\bRs\\b\\.?';
const MONEY = new RegExp(`(?:(${CURRENCY})\\s?(\\d[\\d,]*(?:\\.\\d{1,2})?)|(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s?(${CURRENCY}))(?!\\d|[,.]\\d|\\s?(?:[kmb]n?\\b|thousand|million|billion|trillion))`, 'gi');

/** Every amount of money in a line: { currency, amount, text, index }. */
export const moneyIn = (line) => [...String(line || '').matchAll(MONEY)].map((match) => {
  const symbol = (match[1] || match[4]).toUpperCase().replace('.', '');
  return { currency: SYMBOLS[symbol] || symbol, amount: Number((match[2] || match[3]).replace(/,/g, '')), text: match[0].trim(), index: match.index };
}).filter((item) => Number.isFinite(item.amount));

const PRICE_WORDS = /\b(?:prices?|pricing|cost|costs|fee|fees|per\s+(?:month|year|user|seat|night|day|week)|monthly|yearly|annually|from|starting|save|discount|off|sale)\b|\/\s?(?:mo|month|yr|year|user|seat)\b/i;

/** A line that states a price. A sentence that merely mentions money ("raises $50M") is not one. */
const isPriceLine = (line) => {
  if (!moneyIn(line).length) return false;
  const rest = line.replace(MONEY, ' ').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return rest.length <= 3 || (rest.length <= 25 && PRICE_WORDS.test(line));
};

/** What the price belongs to: the words before the amount, when they are short enough to be a name. */
const priceOwner = (line, index) => {
  const label = collapse(line.slice(0, index)).replace(/[\s·:,\-–—|]+$/, '').replace(/^(?:price|from|now|only)$/i, '');
  const words = label.split(' ').filter(Boolean).length;
  return words > 0 && words <= 6 && label.length <= 60 ? label : null;
};

const priceDeltaOf = (before, after) => {
  const previous = moneyIn(before);
  const current = moneyIn(after);
  for (let i = 0; i < previous.length; i += 1) {
    const match = current[i]?.currency === previous[i].currency
      ? current[i]
      : current.find((item) => item.currency === previous[i].currency);
    if (!match || match.amount === previous[i].amount || previous[i].amount <= 0) continue;
    const diff = Number((match.amount - previous[i].amount).toFixed(2));
    return {
      item: priceOwner(after, match.index),
      currency: previous[i].currency,
      previous: previous[i].amount,
      current: match.amount,
      fromAmount: previous[i].amount,
      toAmount: match.amount,
      fromText: previous[i].text,
      toText: match.text,
      diff,
      percentChange: Number(((diff / previous[i].amount) * 100).toFixed(2)),
      direction: diff < 0 ? 'decrease' : 'increase',
    };
  }
  return null;
};

// ── Line diff ─────────────────────────────────────────────────────────────────

const words = (line) => display(line).toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) || [];
/** Numbers and amounts count as equal here, so "Pro $29" still pairs with "Pro $35". */
const shape = (line) => words(display(line).replace(MONEY, ' amountmark ').replace(/\d[\d,.]*/g, ' numbermark '));

const similarity = (a, b) => {
  const left = shape(a);
  const right = [...shape(b)];
  if (!left.length || !right.length) return 0;
  const total = left.length + right.length;
  let shared = 0;
  for (const word of left) {
    const at = right.indexOf(word);
    if (at >= 0) { shared += 1; right.splice(at, 1); }
  }
  return (2 * shared) / total;
};

const matchPairs = (a, b) => {
  const pairs = [];
  let start = 0;
  while (start < a.length && start < b.length && a[start].key === b[start].key) { pairs.push([start, start]); start += 1; }
  let endA = a.length;
  let endB = b.length;
  const tail = [];
  while (endA > start && endB > start && a[endA - 1].key === b[endB - 1].key) { endA -= 1; endB -= 1; tail.unshift([endA, endB]); }
  const n = endA - start;
  const m = endB - start;
  if (n && m) {
    const width = m + 1;
    const table = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i * width + j] = a[start + i].key === b[start + j].key
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[start + i].key === b[start + j].key) { pairs.push([start + i, start + j]); i += 1; j += 1; }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
      else j += 1;
    }
  }
  return [...pairs, ...tail];
};

const toEntries = (text, literal) => {
  let section = null;
  return String(text || '').split('\n').filter(Boolean).map((line) => {
    const entry = { line, section, key: literal ? line.toLowerCase() : comparisonKey(line) };
    if (isHeading(line)) section = display(line);
    return entry;
  }).filter((entry) => entry.key);
};

/**
 * Real edits between two normalized texts, in page order. Moved lines are not edits.
 * `literal` also reports dates and counters (used for high sensitivity).
 */
export const diffLines = (previousText, currentText, { literal = false } = {}) => {
  const before = toEntries(previousText, literal);
  const after = toEntries(currentText, literal);
  const beforeKeys = new Set(before.map((entry) => entry.key));
  const afterKeys = new Set(after.map((entry) => entry.key));
  const hunks = [];
  const neighbour = (list, index) => (list[index] ? clip(display(list[index].line), 200) : null);
  const add = (type, removedAt, addedAt) => {
    const source = addedAt != null ? after : before;
    const at = addedAt ?? removedAt;
    hunks.push({
      type,
      before: removedAt != null ? clip(display(before[removedAt].line), 400) : null,
      after: addedAt != null ? clip(display(after[addedAt].line), 400) : null,
      section: source[at].section,
      contextBefore: neighbour(source, at - 1),
      contextAfter: neighbour(source, at + 1),
      isHeading: isHeading(source[at].line),
    });
  };
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of [...matchPairs(before, after), [before.length, after.length]]) {
    const removed = [];
    const added = [];
    for (; i < nextI; i += 1) if (!afterKeys.has(before[i].key)) removed.push(i);
    for (; j < nextJ; j += 1) if (!beforeKeys.has(after[j].key)) added.push(j);
    i = nextI + 1;
    j = nextJ + 1;
    const partner = new Map();
    for (const at of removed) {
      let best = null;
      for (const candidate of added) {
        if (partner.has(candidate)) continue;
        const score = similarity(before[at].line, after[candidate].line);
        if (score >= 0.5 && (!best || score > best.score)) best = { candidate, score };
      }
      if (best) partner.set(best.candidate, at);
    }
    const paired = new Set(partner.values());
    // Page order: a removed line is reported where it stood, before the next edit that was below it.
    const unpaired = removed.filter((at) => !paired.has(at));
    for (const at of added) {
      if (!partner.has(at)) { add('added', null, at); continue; }
      while (unpaired.length && unpaired[0] < partner.get(at)) add('removed', unpaired.shift(), null);
      add('modified', partner.get(at), at);
    }
    unpaired.forEach((at) => add('removed', at, null));
  }
  return hunks;
};

// ── Meaning of the change ─────────────────────────────────────────────────────

const STOCK = /\b(?:out of stock|in stock|back in stock|sold out|unavailable|pre-?order|available now|only \d+ left)\b/i;
const TOPICS = [
  ['Policies', /\b(?:privacy policy|terms (?:of|and)|policy|policies|warranty|refunds?|returns?|compliance|legal|sla)\b/i],
  ['Documentation', /\b(?:documentation|docs|api|endpoint|sdk|changelog|release notes|deprecated|version \d)/i],
  ['Products', /\b(?:new (?:product|model|feature)|launch(?:es|ed|ing)?|catalog(?:ue)?|specifications?|sku)\b/i],
  ['Announcements', /\b(?:announc\w+|introducing|breaking|notice|alert)\b/i],
  ['Public business information', /\b(?:contact|phone|e-?mail|address|office hours|opening hours|head office)\b/i],
];
const OBJECTIVE_STOP_WORDS = new Set(('about after alert alerts any change changed changes changing check content detect find from have into know monitor '
  + 'monitoring notify page pages site tell that their them there these they this track tracking update updates watch website when where which with your')
  .split(' '));
const RANK = ['low', 'medium', 'high', 'critical'];
const atLeast = (current, minimum) => (RANK.indexOf(current) >= RANK.indexOf(minimum) ? current : minimum);

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const matchKeywords = (text, keywords = []) => keywords.filter((keyword) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(keyword)}(?![\\p{L}\\p{N}])`, 'iu').test(text));

/** Only the words that differ: a reworded sentence is not about "plans" just because it contains the word. */
const changedText = (hunk) => {
  if (hunk.type !== 'modified') return hunk.after || hunk.before || '';
  const old = new Set(words(hunk.before));
  const now = new Set(words(hunk.after));
  return [...words(hunk.after).filter((word) => !old.has(word)), ...words(hunk.before).filter((word) => !now.has(word))].join(' ');
};

const stockState = (line) => (/\b(?:out of stock|sold out|unavailable)\b/i.test(line || '') ? 'out' : STOCK.test(line || '') ? 'in' : null);

/** The first number that differs when nothing but numbers changed, such as "7,281,803 articles". */
const numberChange = (hunk) => {
  if (shape(hunk.before).join(' ') !== shape(hunk.after).join(' ')) return null;
  const [from, to] = [hunk.before, hunk.after].map((line) => line.match(/\d[\d,.]*/g) || []);
  const at = from.findIndex((value, index) => value !== to[index]);
  return at >= 0 && to[at] ? { from: from[at], to: to[at] } : null;
};

const kindOf = (hunk) => {
  if (hunk.type === 'modified') {
    // An amount inside a sentence counts too when only the amount changed ("orders above Rs. 2,500 ship free").
    const priceLine = isPriceLine(hunk.after) || isPriceLine(hunk.before);
    const delta = priceLine || shape(hunk.before).join(' ') === shape(hunk.after).join(' ') ? priceDeltaOf(hunk.before, hunk.after) : null;
    if (delta) return { kind: 'price_change', delta: priceLine ? delta : { ...delta, item: null, inSentence: clip(hunk.after, 90) } };
    if (stockState(hunk.before) !== stockState(hunk.after)) return { kind: 'stock' };
    const numbers = numberChange(hunk);
    return numbers ? { kind: 'number', numbers } : { kind: 'reworded' };
  }
  const line = hunk.after || hunk.before;
  if (isPriceLine(line)) return { kind: hunk.type === 'added' ? 'price_added' : 'price_removed' };
  if (line.length <= 120 && stockState(line)) return { kind: 'stock' };
  return { kind: hunk.type };
};

const quote = (text, max = 90) => `"${clip(String(text), max).replace(/\.$/, '')}"`;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const headlineFor = (items, deltas) => {
  const first = (kind) => items.find((item) => item.kind === kind)?.hunk;
  if (deltas.length) {
    const [delta] = deltas;
    const sign = delta.percentChange > 0 ? '+' : '−';
    const more = deltas.length > 1 ? `, and ${plural(deltas.length - 1, 'more price change')}` : '';
    return `${delta.item ? `${delta.item} price` : delta.inSentence ? 'Amount' : 'Price'} ${delta.direction === 'increase' ? 'raised' : 'lowered'} from ${delta.fromText} to ${delta.toText} (${sign}${Math.abs(delta.percentChange).toFixed(1)}%)${more}`;
  }
  if (first('price_added')) return `New price listed: ${quote(first('price_added').after)}`;
  if (first('price_removed')) return `Price no longer listed: ${quote(first('price_removed').before)}`;
  if (first('stock')) {
    const hunk = first('stock');
    return hunk.after ? `Availability changed: ${quote(hunk.after)}` : `Availability text removed: ${quote(hunk.before)}`;
  }
  const added = items.filter((item) => item.kind === 'added');
  const removed = items.filter((item) => item.kind === 'removed');
  const lead = (added.find((item) => item.hunk.isHeading) || added[0])?.hunk.after;
  if (added.length && removed.length) return `${plural(added.length, 'line')} added and ${removed.length} removed, for example ${quote(lead)}`;
  if (added.length === 1) return `New text: ${quote(lead)}`;
  if (added.length) return `${plural(added.length, 'new line')}, for example ${quote(lead)}`;
  if (removed.length) return removed.length === 1 ? `Text removed: ${quote(removed[0].hunk.before)}` : `${removed.length} lines removed, for example ${quote(removed[0].hunk.before)}`;
  const number = items.find((item) => item.kind === 'number');
  if (number) return `Number changed from ${number.numbers.from} to ${number.numbers.to}: ${quote(number.hunk.after)}`;
  const reworded = items[0].hunk;
  return reworded.section ? `Wording changed under ${quote(reworded.section, 60)}` : `Wording changed: ${quote(reworded.after)}`;
};

const summaryFor = (items, deltas) => {
  const count = (kinds) => items.filter((item) => kinds.includes(item.kind)).length;
  const parts = [
    ...deltas.slice(0, 3).map((delta) => `${delta.item || (delta.inSentence ? 'An amount' : 'A price')} went from ${delta.fromText} to ${delta.toText}${delta.inSentence ? ` in ${quote(delta.inSentence)}` : ''}.`),
    ...items.filter((item) => item.kind === 'price_added').slice(0, 2).map((item) => `New price line: ${quote(item.hunk.after, 110)}.`),
    ...items.filter((item) => item.kind === 'price_removed').slice(0, 2).map((item) => `Price line removed: ${quote(item.hunk.before, 110)}.`),
    ...items.filter((item) => item.kind === 'stock' && item.hunk.after).slice(0, 2).map((item) => `The page now says ${quote(item.hunk.after, 110)}.`),
  ];
  const texts = [
    count(['added']) ? `${plural(count(['added']), 'line')} added` : null,
    count(['removed']) ? `${plural(count(['removed']), 'line')} removed` : null,
    count(['number']) ? `${plural(count(['number']), 'line')} with a new number` : null,
    count(['reworded']) ? `${plural(count(['reworded']), 'line')} reworded` : null,
  ].filter(Boolean);
  if (texts.length) parts.push(`${parts.length ? 'Other text' : 'On this page'}: ${texts.join(', ')}.`);
  const example = items.find((item) => item.kind === 'reworded')?.hunk;
  const added = items.filter((item) => item.kind === 'added').map((item) => item.hunk);
  if (added.length && parts.length === 1) parts.push(`New: ${(added.some((hunk) => hunk.isHeading) ? added.filter((hunk) => hunk.isHeading) : added).slice(0, 3).map((hunk) => quote(hunk.after, 90)).join(', ')}.`);
  if (example && parts.length === 1) parts.push(`It now reads ${quote(example.after, 200)}.`);
  return parts.join(' ').slice(0, 480);
};

const ACTIONS = {
  price: 'Compare the new price with your own and decide whether to react.',
  Availability: 'Check whether the stock change affects your own demand or orders.',
  Policies: 'Read the changed clause in full before you rely on the old terms.',
  Documentation: 'Check whether your integration uses the part that changed.',
  Products: 'Look at what is new and compare it with your own range.',
  Announcements: 'Read the new entries and share the relevant ones with your team.',
  'Public business information': 'Update your records if you use these contact details.',
  reworded: 'No action needed unless the exact wording matters to you.',
  number: 'No action needed unless you follow this number.',
  other: 'Look at the highlighted lines and decide whether they matter to you.',
};

export const describeChange = (hunks, { objective = '', objectiveCategory = 'general', watchKeywords = [] } = {}) => {
  const items = hunks.map((hunk) => ({ hunk, ...kindOf(hunk) }));
  const deltas = items.filter((item) => item.delta).map((item) => item.delta);
  const kinds = new Set(items.map((item) => item.kind));
  const fullText = hunks.map((hunk) => `${hunk.before || ''} ${hunk.after || ''}`).join('\n');
  const topicText = hunks.map(changedText).join('\n');
  const matchedKeywords = matchKeywords(fullText, watchKeywords);
  const onlyReworded = [...kinds].every((kind) => kind === 'reworded' || kind === 'number');
  const isPrice = ['price_change', 'price_added', 'price_removed'].some((kind) => kinds.has(kind));

  let category = 'Other content';
  let importance = 'low';
  if (isPrice) [category, importance] = ['Pricing', 'high'];
  else if (kinds.has('stock')) [category, importance] = ['Availability', 'high'];
  else if (objectiveCategory === 'new_articles' && kinds.has('added')) [category, importance] = ['Announcements', 'medium'];
  else {
    const topic = TOPICS.find(([, pattern]) => pattern.test(topicText));
    if (topic) category = topic[0];
    if (!onlyReworded) {
      const added = items.filter((item) => item.kind === 'added');
      if (category === 'Policies') importance = 'high';
      else if (topic || added.length >= 3 || added.some((item) => item.hunk.isHeading)) importance = 'medium';
    }
  }

  const priorities = { competitor_pricing: ['Pricing', 'Availability'], policy_changes: ['Policies'], documentation_updates: ['Documentation'], product_launches: ['Products'], product_availability: ['Availability'] };
  if (priorities[objectiveCategory]?.includes(category)) {
    importance = objectiveCategory === 'documentation_updates' || objectiveCategory === 'product_launches' ? atLeast(importance, 'high') : 'critical';
  }
  const objectiveWords = String(objective || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 4 && !OBJECTIVE_STOP_WORDS.has(word));
  const matchesObjective = matchKeywords(topicText, objectiveWords).length > 0
    || (isPrice && objectiveWords.some((word) => /^pric|discount|cost/.test(word)));
  if (matchesObjective && !onlyReworded) importance = RANK[Math.min(RANK.length - 1, RANK.indexOf(importance) + 1)];
  if (matchedKeywords.length) importance = atLeast(importance, 'high');

  const count = (types) => hunks.filter((hunk) => types.includes(hunk.type)).length;
  return {
    category,
    importance,
    headline: clip(headlineFor(items, deltas), 290),
    meaningfulSummary: summaryFor(items, deltas),
    relevanceReason: matchedKeywords.length
      ? `Matched your watched keywords: ${matchedKeywords.join(', ')}.`
      : matchesObjective ? 'Related to the goal you set for this monitor.'
        : onlyReworded ? `Only ${kinds.has('number') ? 'a number' : 'wording'} changed. No price, stock or new section was found.`
          : `Classified as ${category.toLowerCase()} from the lines that changed.`,
    recommendedAction: isPrice ? ACTIONS.price : onlyReworded && category !== 'Policies' ? (kinds.has('number') ? ACTIONS.number : ACTIONS.reworded) : (ACTIONS[category] || ACTIONS.other),
    priceDelta: deltas[0] || null,
    matchedKeywords,
    addedCount: count(['added', 'modified']),
    removedCount: count(['removed', 'modified']),
    addedLines: hunks.map((hunk) => hunk.after).filter(Boolean).slice(0, MAX_HUNKS),
    removedLines: hunks.map((hunk) => hunk.before).filter(Boolean).slice(0, MAX_HUNKS),
    // Prices first, so the most useful edit is on screen before a long list of text edits.
    diffHunks: [...items].sort((a, b) => Number(/^price|stock/.test(b.kind)) - Number(/^price|stock/.test(a.kind)))
      .slice(0, MAX_HUNKS)
      .map(({ hunk: { isHeading: _heading, ...hunk } }) => hunk),
  };
};

/** Every price that changed in the stored edits, in the order they are shown. */
export const priceChangesOf = (hunks) => (hunks || []).filter((hunk) => hunk.before && hunk.after)
  .map((hunk) => kindOf({ ...hunk, type: 'modified' }).delta).filter(Boolean)
  .map(({ item, currency, fromAmount, toAmount, fromText, toText, percentChange }) => ({ item: item || null, currency, fromAmount, toAmount, fromText, toText, percentChange }));

/** A change is muted when all of its edits are in muted sections. A cut-off list of edits proves nothing. */
export const isMutedChange = (hunks, mutedSections) => Boolean(mutedSections?.length) && hunks?.length > 0 && hunks.length < MAX_HUNKS
  && hunks.every((hunk) => hunk.section && mutedSections.includes(hunk.section));

export const describeNoise = (previousText, currentText) => {
  const sameText = previousText === currentText;
  return {
    category: 'Other content',
    importance: 'low',
    headline: sameText ? 'Only spacing or page code changed' : 'Only dates, counters or the order of lines changed',
    meaningfulSummary: sameText
      ? 'The visible text is the same as before. Only spacing or page code is different.'
      : 'The text is the same as before, apart from dates, counters or the order of lines.',
    relevanceReason: 'Nothing on the page changed in meaning.',
    recommendedAction: 'No action needed.',
    priceDelta: null,
    matchedKeywords: [],
    addedCount: 0,
    removedCount: 0,
    addedLines: [],
    removedLines: [],
    diffHunks: [],
  };
};
