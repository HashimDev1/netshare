import { sanitizeUntrustedWebContent } from './aiProviderService.js';

export const cleanEvidenceText = (text, maxLen = 1000) => {
  const safe = String(text || '')
    .replace(/<\/?UNTRUSTED_WEB_EVIDENCE[^>]*>/gi, '[ESCAPED_TAG]')
    .replace(/<\s*(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[\s*(?:TOOL_CALL|SYSTEM|FUNCTION_CALL)\s*:[^\]]*\]/gi, '[ESCAPED_DIRECTIVE]')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\s+/g, ' ')
    .trim();
  return safe.length <= maxLen ? safe : `${safe.slice(0, maxLen - 1)}…`;
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'are', 'was', 'were',
  'how', 'who', 'why', 'when', 'where', 'which', 'will', 'can', 'does', 'did',
  'has', 'have', 'had', 'not', 'but', 'into', 'about', 'all', 'any', 'out',
  'also', 'more', 'some', 'such', 'than', 'then', 'them', 'their', 'they',
]);

const INSTRUCTION_WORDS = new Set([
  'compare', 'comparison', 'identify', 'difference', 'differences', 'extract', 'important',
  'fact', 'facts', 'explain', 'conflicting', 'conflict', 'conflicts', 'contradiction',
  'create', 'generate', 'make', 'write', 'build', 'professional', 'report', 'reports',
  'summarize', 'summary', 'overview', 'sources', 'source', 'pages', 'page', 'documents',
  'document', 'collected', 'information', 'data', 'evidence', 'everything', 'show', 'list',
  'find', 'tell', 'give', 'analyze', 'analysis', 'these', 'those', 'between', 'across',
  'two', 'three', 'four', 'five', 'ten', 'multiple', 'key', 'main', 'findings', 'cited',
  'collect', 'fetch', 'scrape', 'crawl', 'read', 'discover', 'http', 'https', 'www',
  'now', 'please', 'could', 'would', 'should', 'can', 'next', 'links', 'link',
  'export', 'download', 'table', 'matrix', 'chart', 'pdf', 'csv', 'html', 'json', 'markdown', 'txt',
]);

export const tokenizeQuery = (text, { stripInstructions = false } = {}) => {
  const cleaned = stripInstructions
    ? String(text || '').replace(/https?:\/\/[^\s"'<>]+/gi, ' ')
    : String(text || '');
  return cleaned
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w) && (!stripInstructions || !INSTRUCTION_WORDS.has(w)));
};

export const isBroadOverviewOrCompareQuery = (query) => {
  const q = String(query || '').trim();
  if (!q) return true;
  const contentTerms = tokenizeQuery(q, { stripInstructions: true });
  const rawTerms = tokenizeQuery(q);
  const hasComparativeCue = /\b(?:compare|differences|conflicting|contradict|overview|summary|summarize|create\s+a\s+(?:professional\s+)?report|extract\s+important\s+facts|across\s+these)\b/i.test(q);
  return contentTerms.length === 0 || (hasComparativeCue && contentTerms.length <= Math.max(1, rawTerms.length * 0.25));
};

const PRICE_MENTION_RE = /(?:(?:PKR|Rs\.?|USD|\$|EUR|€|GBP|£)\s*[0-9][0-9,.]*(?:\s*(?:k|m))?|[0-9][0-9,.]*\s*(?:PKR|Rs\.?|USD|Rupees))/gi;
const PERCENT_MENTION_RE = /[+-]?\d+(?:\.\d+)?\s*%/g;

const parseNumericPrice = (raw) => {
  if (raw == null) return null;
  const str = String(raw).trim();
  const numMatch = str.replace(/,/g, '').match(/([0-9]+(?:\.[0-9]+)?)/);
  if (!numMatch) return null;
  let val = Number(numMatch[1]);
  if (!Number.isFinite(val)) return null;
  if (/\d\s*k\b/i.test(str)) val *= 1000;
  else if (/\d\s*m\b/i.test(str)) val *= 1_000_000;
  const curMatch = str.match(/\b(PKR|Rs\.?|USD|EUR|GBP|Rupees)\b|[€£$]/i);
  const rawCur = curMatch ? curMatch[0].toUpperCase() : '';
  const currency = rawCur
    .replace(/^RS\.?$/, 'PKR')
    .replace(/^RUPEES$/, 'PKR')
    .replace(/^\$$/, 'USD')
    .replace(/^€$/, 'EUR')
    .replace(/^£$/, 'GBP');
  return { value: val, currency, formatted: cleanEvidenceText(str, 80) };
};

export const searchCollectionDocuments = (docs, query, limit = 10) => {
  const broadMode = isBroadOverviewOrCompareQuery(query);
  const terms = tokenizeQuery(query, { stripInstructions: true });
  const hits = [];

  for (const doc of docs) {
    const collectedAt = doc.executedAt ? new Date(doc.executedAt).toISOString() : '';
    const candidates = [
      ...(doc.extractedRecords || []).slice(0, 25).map(r => ({
        section: 'Structured Record',
        text: [r.name || r.title || r.Model, r.price ? `${r.currency ? `${r.currency} ` : ''}${r.price}` : null, r.availability].filter(Boolean).join(' — '),
      })),
      ...(doc.paragraphs || []).map(p => ({ section: p.headingRef || doc.title, text: p.text })),
      ...(doc.headings || []).map(h => ({ section: h.text, text: h.text })),
      ...(doc.tables || []).flatMap(t =>
        (t.rows || []).slice(0, 30).map(r => ({
          section: t.caption || 'Table',
          text: `${(t.headers || []).join(' | ')}: ${r.join(' | ')}`,
        }))
      ),
    ];
    if (candidates.length === 0 && doc.plainText) {
      candidates.push({ section: doc.title || 'Full Text', text: String(doc.plainText).slice(0, 800) });
    }

    if (broadMode) {
      let pickedForDoc = 0;
      const seenText = new Set();
      for (const chunk of candidates) {
        const clean = String(chunk.text || '').trim();
        if (!clean || seenText.has(clean)) continue;
        seenText.add(clean);
        hits.push({
          score: Number(Math.max(0.4, 1 - pickedForDoc * 0.1).toFixed(3)),
          documentId: doc._id,
          url: doc.finalUrl || doc.sourceUrl,
          title: doc.title || doc.finalUrl,
          collectedAt,
          section: String(chunk.section || 'Body').slice(0, 240),
          excerpt: clean.slice(0, 420),
        });
        pickedForDoc += 1;
        if (pickedForDoc >= Math.max(2, Math.ceil(limit / Math.max(1, docs.length)))) break;
      }
      continue;
    }

    for (const chunk of candidates) {
      const lower = String(chunk.text || '').toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (lower.includes(t)) score += 1;
      }
      if (score > 0) {
        hits.push({
          score: Number((score / Math.max(1, terms.length)).toFixed(3)),
          documentId: doc._id,
          url: doc.finalUrl || doc.sourceUrl,
          title: doc.title || doc.finalUrl,
          collectedAt,
          section: String(chunk.section || 'Body').slice(0, 240),
          excerpt: String(chunk.text || '').slice(0, 420),
        });
      }
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
};

export const extractStructuredRecordsFromDocs = (docs) => {
  const records = [];
  for (const doc of docs) {
    const collectedAt = doc.executedAt ? new Date(doc.executedAt).toISOString() : '';
    for (const r of doc.extractedRecords || []) {
      if (r && typeof r === 'object') {
        const parsedPrice = parseNumericPrice(r.price != null ? `${r.currency ? `${r.currency} ` : ''}${r.price}` : null);
        records.push({
          documentId: doc._id,
          sourceUrl: doc.finalUrl || doc.sourceUrl,
          pageTitle: doc.title || doc.finalUrl,
          collectedAt,
          section: 'Structured Metadata / Dataset',
          item: cleanEvidenceText(r.name || r.title || r.Model || doc.title, 200),
          price: r.price != null ? cleanEvidenceText(`${r.currency ? `${r.currency} ` : ''}${r.price}`, 60) : null,
          numericPrice: parsedPrice?.value ?? null,
          currency: parsedPrice?.currency || (String(r.currency || '').toUpperCase()),
          availability: r.availability ?? (r.stock != null ? cleanEvidenceText(String(r.stock), 60) : null),
          raw: r,
        });
      }
    }
    for (const p of doc.paragraphs || []) {
      const mentions = String(p.text || '').match(PRICE_MENTION_RE);
      if (mentions && mentions.length > 0) {
        const parsedPrice = parseNumericPrice(mentions[0]);
        records.push({
          documentId: doc._id,
          sourceUrl: doc.finalUrl || doc.sourceUrl,
          pageTitle: doc.title || doc.finalUrl,
          collectedAt,
          section: cleanEvidenceText(p.headingRef || doc.title || 'Text Excerpt', 160),
          item: cleanEvidenceText(String(p.text), 120),
          price: mentions[0],
          numericPrice: parsedPrice?.value ?? null,
          currency: parsedPrice?.currency || '',
          availability: /out of stock|unavailable/i.test(p.text) ? 'Out of stock' : (/in stock|available/i.test(p.text) ? 'In stock' : null),
          excerpt: cleanEvidenceText(String(p.text), 320),
        });
      }
    }
    for (const t of doc.tables || []) {
      for (const row of (t.rows || []).slice(0, 25)) {
        const joined = row.join(' ');
        const mentions = joined.match(PRICE_MENTION_RE);
        if (mentions && mentions.length > 0) {
          const parsedPrice = parseNumericPrice(mentions[0]);
          records.push({
            documentId: doc._id,
            sourceUrl: doc.finalUrl || doc.sourceUrl,
            pageTitle: doc.title || doc.finalUrl,
            collectedAt,
            section: cleanEvidenceText(t.caption || 'Table Row', 160),
            item: cleanEvidenceText(String(row[0] || doc.title), 120),
            price: mentions[0],
            numericPrice: parsedPrice?.value ?? null,
            currency: parsedPrice?.currency || '',
            availability: /out of stock|unavailable/i.test(joined) ? 'Out of stock' : (/in stock|available/i.test(joined) ? 'In stock' : null),
            excerpt: cleanEvidenceText(joined, 240),
          });
        }
      }
    }
  }
  return records;
};

export const compareCollectedSources = (docs) => {
  const extracted = extractStructuredRecordsFromDocs(docs);
  const bySource = new Map();
  for (const d of docs) {
    bySource.set(String(d._id), {
      documentId: String(d._id),
      title: d.title || d.finalUrl,
      url: d.finalUrl || d.sourceUrl,
      domain: d.domain,
      collectedAt: d.executedAt ? new Date(d.executedAt).toISOString() : '',
      wordCount: d.wordCount || 0,
      documentType: d.documentType,
      extractionStatus: d.extractionStatus,
      records: extracted.filter(r => String(r.documentId) === String(d._id)),
    });
  }

  const agreements = [];
  const disagreements = [];
  let hasMixedCurrencies = false;
  const entityMap = new Map();
  for (const r of extracted) {
    const rawName = r.raw?.name || r.raw?.title || r.raw?.Model || r.item || '';
    const leadSubject = String(rawName)
      .split(/\b(?:is priced at|is listed at|costs|listed at|available at|price:?)\b/i)[0]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .slice(0, 48);
    if (!leadSubject) continue;
    if (!entityMap.has(leadSubject)) entityMap.set(leadSubject, []);
    entityMap.get(leadSubject).push({
      url: r.sourceUrl,
      title: r.pageTitle,
      price: r.price,
      numericPrice: r.numericPrice,
      currency: r.currency,
      availability: r.availability,
    });
  }

  for (const [key, list] of entityMap.entries()) {
    const withPrice = list.filter(x => x.price);
    const distinctPrices = [...new Set(withPrice.map(x => x.price))];
    if (withPrice.length >= 2 && distinctPrices.length === 1) {
      agreements.push(`Sources agree on '${key}' pricing: ${distinctPrices[0]} (${withPrice.map(x => x.url).join(', ')})`);
    } else if (distinctPrices.length > 1) {
      const currenciesPresent = [...new Set(withPrice.map(x => String(x.currency || '').toUpperCase()).filter(Boolean))];
      let spreadNote = '';
      if (currenciesPresent.length > 1) {
        hasMixedCurrencies = true;
        spreadNote = ` (incompatible currencies: ${currenciesPresent.join(' vs ')} — numeric spread omitted without exchange rate)`;
      } else {
        const nums = withPrice.map(x => x.numericPrice).filter(v => v != null && v > 0);
        if (nums.length >= 2) {
          const minV = Math.min(...nums);
          const maxV = Math.max(...nums);
          const pct = (((maxV - minV) / minV) * 100).toFixed(1);
          spreadNote = ` (spread: ${(maxV - minV).toLocaleString()} / +${pct}%)`;
        }
      }
      disagreements.push(`Conflicting price values for '${key}': ${withPrice.map(x => `${x.price} at ${x.url}`).join(' vs ')}${spreadNote}`);
    }

    const withStock = list.filter(x => x.availability);
    const distinctStocks = [...new Set(withStock.map(x => String(x.availability).toLowerCase()))];
    if (distinctStocks.length > 1) {
      disagreements.push(`Conflicting availability for '${key}': ${withStock.map(x => `${x.availability} at ${x.url}`).join(' vs ')}`);
    }
  }

  return {
    sourceCount: docs.length,
    sources: [...bySource.values()],
    extractedCount: extracted.length,
    mixedCurrencies: hasMixedCurrencies,
    agreements,
    disagreements,
  };
};

/**
 * Deterministic numeric calculator so exact deltas, percentages, sums, min/max, and averages are never approximated.
 */
export const calculateNumericMetrics = ({ values = [], operation = 'stats', labels = [], currencies = [] } = {}) => {
  const rawCurrencies = (Array.isArray(currencies) ? currencies : [])
    .map(c => String(c || '').trim().toUpperCase())
    .filter(Boolean);
  const distinctCurrencies = [...new Set(rawCurrencies)];
  if (distinctCurrencies.length > 1) {
    return {
      valid: false,
      currencyIncompatible: true,
      currencies: distinctCurrencies,
      error: `Cannot aggregate numbers across incompatible currencies (${distinctCurrencies.join(', ')}). Compare each currency separately.`,
    };
  }

  const parsedEntries = (Array.isArray(values) ? values : []).map(v => {
    if (typeof v === 'number') return { value: v, currency: '' };
    const p = parseNumericPrice(v);
    return { value: p?.value ?? null, currency: p?.currency || '' };
  });
  const parsedCurrencies = [...new Set(parsedEntries.map(e => e.currency).filter(Boolean))];
  if (parsedCurrencies.length > 1) {
    return {
      valid: false,
      currencyIncompatible: true,
      currencies: parsedCurrencies,
      error: `Cannot aggregate values with mixed currencies (${parsedCurrencies.join(', ')}).`,
    };
  }

  const nums = parsedEntries
    .map(e => e.value)
    .filter(v => typeof v === 'number' && Number.isFinite(v));

  if (nums.length === 0) {
    return { valid: false, error: 'No valid numeric values provided.' };
  }

  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const sum = nums.reduce((a, b) => a + b, 0);
  const average = sum / nums.length;
  const delta = nums.length >= 2 ? nums[nums.length - 1] - nums[0] : (max - min);
  const deltaPctFromFirst = (nums.length >= 2 && nums[0] !== 0)
    ? Number((((nums[nums.length - 1] - nums[0]) / Math.abs(nums[0])) * 100).toFixed(2))
    : null;
  const spreadPctMinMax = min !== 0 ? Number((((max - min) / Math.abs(min)) * 100).toFixed(2)) : null;

  return {
    valid: true,
    operation,
    currency: distinctCurrencies[0] || parsedCurrencies[0] || null,
    count: nums.length,
    labeledValues: nums.map((v, idx) => ({ label: labels[idx] || `Item ${idx + 1}`, value: v })),
    min,
    max,
    sum: Number(sum.toFixed(4)),
    average: Number(average.toFixed(4)),
    spread: Number((max - min).toFixed(4)),
    spreadPctMinMax,
    firstToLastDelta: Number(delta.toFixed(4)),
    firstToLastDeltaPct: deltaPctFromFirst,
  };
};

export const extractEntitiesAndSpecsFromDocs = (docs, focusKeys = []) => {
  const structured = extractStructuredRecordsFromDocs(docs);
  const lowerFocus = (Array.isArray(focusKeys) ? focusKeys : []).map(k => String(k || '').toLowerCase()).filter(Boolean);
  const perDocSpecs = docs.map((d, idx) => {
    const plain = String(d.plainText || '');
    const prices = [...new Set(plain.match(PRICE_MENTION_RE) || [])].slice(0, 8);
    const percentages = [...new Set(plain.match(PERCENT_MENTION_RE) || [])].slice(0, 8);
    const keyLines = (d.paragraphs || [])
      .map(p => p.text)
      .filter(t => {
        if (!t) return false;
        if (lowerFocus.length === 0) return /:|price|cost|sla|plan|gb|mbps|uptime|spec|feature|stock/i.test(t);
        const lt = t.toLowerCase();
        return lowerFocus.some(k => lt.includes(k));
      })
      .slice(0, 8)
      .map(t => cleanEvidenceText(t, 220));

    return {
      sourceRef: `S${idx + 1}`,
      documentId: String(d._id),
      title: cleanEvidenceText(d.title || d.finalUrl, 240),
      url: d.finalUrl || d.sourceUrl,
      domain: d.domain,
      documentType: d.documentType,
      wordCount: d.wordCount || 0,
      prices,
      percentages,
      structuredRecords: structured.filter(r => String(r.documentId) === String(d._id)).slice(0, 10),
      keyLines,
    };
  });

  return {
    sourceCount: docs.length,
    recordsCount: structured.length,
    perSource: perDocSpecs,
  };
};

export const buildComparisonTableFromDocs = (docs, { title = 'Collected Sources Comparison', focusKeys = [] } = {}) => {
  const specs = extractEntitiesAndSpecsFromDocs(docs, focusKeys);
  const columns = ['Ref', 'Source', 'Domain / Type', 'Word Count', 'Detected Prices / Metrics', 'Availability / Key Specs'];
  const rows = specs.perSource.map(s => {
    const stockValues = [...new Set(s.structuredRecords.map(r => r.availability).filter(Boolean))];
    const topPrice = s.prices.length > 0 ? s.prices.slice(0, 3).join(', ') : (s.percentages.slice(0, 3).join(', ') || 'None detected');
    const summarySpec = stockValues.length > 0
      ? stockValues.join(', ')
      : (s.keyLines[0] ? s.keyLines[0].slice(0, 120) : 'See source excerpts');
    return [
      s.sourceRef,
      s.title,
      `${s.domain || 'web'} (${s.documentType || 'html'})`,
      String(s.wordCount),
      topPrice,
      summarySpec,
    ];
  });
  return { title, columns, rows };
};

export const evaluateEvidenceCoverage = ({ project, docs = [], frontier = [], pendingApprovals = [], objective = '' }) => {
  const targetObj = String(objective || project?.objective || '').trim();
  const terms = tokenizeQuery(targetObj, { stripInstructions: true });
  const combinedCorpus = docs
    .map(d => `${d.title || ''} ${d.plainText || ''} ${(d.headings || []).map(h => h.text).join(' ')}`)
    .join(' ')
    .toLowerCase();

  const coveredTerms = terms.filter(t => combinedCorpus.includes(t));
  const missingTerms = terms.filter(t => !combinedCorpus.includes(t));

  const counts = {
    collectedDocs: docs.length,
    discoveredPendingSelection: frontier.filter(f => f.status === 'discovered').length,
    selectedAwaitingApproval: frontier.filter(f => f.status === 'selected').length,
    queuedOrRunning: frontier.filter(f => ['queued', 'collecting'].includes(f.status)).length,
    failedOrBlocked: frontier.filter(f => ['failed', 'blocked'].includes(f.status)).length,
    pendingApprovals: pendingApprovals.length,
  };

  let score = 0;
  if (docs.length > 0) {
    const termRatio = terms.length > 0 ? coveredTerms.length / terms.length : 1;
    const targetDepth = Math.min(3, Math.max(1, project?.maxPages || 3));
    const docRatio = Math.min(1, docs.length / targetDepth);
    score = Math.round((termRatio * 0.6 + docRatio * 0.4) * 100);
  }

  const limitations = [];
  if (counts.collectedDocs === 0) {
    limitations.push('No web pages or documents have been collected yet; discovered links have not been fetched.');
  }
  if (missingTerms.length > 0 && docs.length > 0) {
    limitations.push(`Objective keywords not strongly represented in collected pages: ${missingTerms.slice(0, 6).join(', ')}.`);
  }
  if (counts.discoveredPendingSelection + counts.selectedAwaitingApproval > 0) {
    limitations.push(`${counts.discoveredPendingSelection + counts.selectedAwaitingApproval} discovered link(s) remain uncollected and are NOT analyzed yet.`);
  }
  if (counts.failedOrBlocked > 0) {
    limitations.push(`${counts.failedOrBlocked} URL(s) failed or were blocked by site/robots policy.`);
  }
  if (docs.some(d => ['limited', 'partial'].includes(d.extractionStatus) || (d.wordCount || 0) < 40)) {
    limitations.push('One or more collected pages yielded limited text (possible JS-rendered shell or partial extraction).');
  }

  return {
    coverageScore: score,
    counts,
    coveredObjectiveTerms: coveredTerms,
    missingObjectiveTerms: missingTerms,
    limitations,
  };
};

/**
 * Guards paid collection tools against prompt-injection attacks hidden in untrusted web excerpts
 * attempting to redirect NetShare residential nodes to unrequested third-party URLs.
 */
export const detectPromptInjectionCollectionRisk = ({ url, canonicalUrl, domain, userPrompt = '', project = null, frontier = [] }) => {
  const lowerDomain = String(domain || '').trim().toLowerCase().replace(/\.$/, '');
  const seedDomain = String(project?.seedDomain || '').trim().toLowerCase().replace(/\.$/, '');
  const allowedDomains = Array.isArray(project?.allowedDomains)
    ? project.allowedDomains.map(d => String(d || '').trim().toLowerCase().replace(/\.$/, '')).filter(Boolean)
    : [];

  const hostMatches = (target, authorized) =>
    Boolean(target && authorized && (target === authorized || target.endsWith(`.${authorized}`)));

  if (hostMatches(lowerDomain, seedDomain) || allowedDomains.some(d => hostMatches(lowerDomain, d))) {
    return { safe: true, basis: 'project_seed_or_allowed_domain' };
  }
  const inFrontier = frontier.some(f => {
    const fDom = String(f.domain || '').trim().toLowerCase().replace(/\.$/, '');
    return f.canonicalUrl === canonicalUrl || (fDom && lowerDomain === fDom);
  });
  if (inFrontier) {
    return { safe: true, basis: 'existing_project_frontier' };
  }

  const combinedUserScope = `${userPrompt || ''} ${project?.objective || ''}`.toLowerCase();
  const explicitUrls = combinedUserScope.match(/https?:\/\/[^\s"'<>)]+/g) || [];
  const explicitHosts = new Set();
  for (const rawU of explicitUrls) {
    try {
      explicitHosts.add(new URL(rawU).hostname.toLowerCase().replace(/\.$/, ''));
    } catch {
      // ignore malformed URL token
    }
  }
  const domainTokens = combinedUserScope.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\b/g) || [];
  for (const tok of domainTokens) {
    explicitHosts.add(tok.replace(/\.$/, ''));
  }

  if ([...explicitHosts].some(h => hostMatches(lowerDomain, h))) {
    return { safe: true, basis: 'explicitly_named_by_user' };
  }

  return {
    safe: false,
    reason: `Blocked unrequested third-party domain '${domain}' not specified in user prompt, objective, or project frontier (prompt-injection protection).`,
  };
};

export const sanitizeDocForLlm = (doc, excerptMaxChars = 5000) => ({
  documentId: String(doc._id),
  title: String(doc.title || doc.finalUrl || '').slice(0, 240),
  url: doc.finalUrl || doc.sourceUrl,
  domain: doc.domain,
  documentType: doc.documentType,
  extractionStatus: doc.extractionStatus,
  wordCount: doc.wordCount || 0,
  collectedAt: doc.executedAt ? new Date(doc.executedAt).toISOString() : '',
  content: sanitizeUntrustedWebContent(
    doc.finalUrl || doc.sourceUrl || doc.title,
    doc.plainText || (doc.paragraphs || []).map(p => p.text).join('\n'),
    excerptMaxChars
  ),
});

export const AGENT_TOOL_DECLARATIONS = Object.freeze([
  {
    name: 'SearchCollection',
    description: 'Search already-collected HTML, PDF, CSV, and JSON documents in this project by keywords or topic. Zero credit cost.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query or topic keywords' },
        limit: { type: 'integer', description: 'Max matching excerpts to return (default 10)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'DiscoverLinks',
    description: 'Inspect discovered, selected, collected, and failed links on the crawl frontier. If the seed page is uncollected, requests a 3-minute client approval to collect it via NetShare Android nodes.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Max frontier links to return' },
      },
    },
  },
  {
    name: 'InspectPageMetadata',
    description: 'Inspect metadata (title, URL, wordCount, status code, node region, headings/tables count, date) for a collected document.',
    parameters: {
      type: 'object',
      properties: {
        documentId: { type: 'string', description: 'Collected document ID' },
        url: { type: 'string', description: 'Collected URL if documentId is unknown' },
      },
    },
  },
  {
    name: 'ReadDocumentChunks',
    description: 'Read chunked prose/text (wrapped safely as untrusted web evidence) from a collected HTML page or PDF document.',
    parameters: {
      type: 'object',
      properties: {
        documentId: { type: 'string', description: 'Collected document ID' },
        offset: { type: 'integer', description: 'Character offset (default 0)' },
        limit: { type: 'integer', description: 'Chunk character length (max 6000)' },
      },
      required: ['documentId'],
    },
  },
  {
    name: 'CollectWebPage',
    description: 'Request collection of a specific public URL via NetShare Android node network. Paid action: ALWAYS creates a 3-minute client approval request (unless opt-in auto-approve applies).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http/https URL to collect' },
        title: { type: 'string', description: 'Short label for approval UI' },
        preferDocumentFetch: { type: 'boolean', description: 'Set true for PDF/CSV/JSON documents' },
        forceRefresh: { type: 'boolean', description: 'Force fresh node collection even if URL is already stored in project evidence' },
      },
      required: ['url'],
    },
  },
  {
    name: 'DiscoverAndCollectLinks',
    description: 'Request approval to collect selected or discovered frontier URLs via NetShare Android nodes (Mode A batch or bounded Mode B crawl).',
    parameters: {
      type: 'object',
      properties: {
        frontierItemIds: { type: 'array', items: { type: 'string' }, description: 'Optional frontier item IDs to collect' },
        maxCount: { type: 'integer', description: 'Optional max count of candidate discovered links to include (1-10)' },
        title: { type: 'string', description: 'Approval title' },
        summary: { type: 'string', description: 'Approval summary' },
      },
    },
  },
  {
    name: 'ExtractEntitiesAndSpecs',
    description: 'Extract prices, percentages, availability, and structured product/technical specs across collected documents.',
    parameters: {
      type: 'object',
      properties: {
        focusKeys: { type: 'array', items: { type: 'string' }, description: 'Optional attribute keywords to prioritize' },
      },
    },
  },
  {
    name: 'CompareSources',
    description: 'Compare collected sources, identifying agreed facts and conflicting values/prices across sources.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'BuildComparisonTable',
    description: 'Build a structured Markdown & table comparison matrix across collected documents.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        focusKeys: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'DetectContradictions',
    description: 'Detect price, availability, or factual disagreements across collected documents with source URLs.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'CalculateNumericMetrics',
    description: 'Calculate exact min, max, sum, average, numeric spread, and percentage delta across numbers so math is 100% accurate.',
    parameters: {
      type: 'object',
      properties: {
        values: { type: 'array', items: { type: 'number' }, description: 'Numeric values to compute metrics on' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Optional label for each number' },
        currencies: { type: 'array', items: { type: 'string' }, description: 'Optional ISO currency code per value' },
        operation: { type: 'string', description: 'compare | delta_pct | average | min_max | sum | stats' },
      },
      required: ['values'],
    },
  },
  {
    name: 'EvaluateEvidenceCoverage',
    description: 'Assess evidence coverage score, covered/missing objective topics, and honest counts of discovered vs collected vs failed pages.',
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: 'Optional objective override' },
      },
    },
  },
  {
    name: 'GenerateChartSpec',
    description: 'Generate a validated bar/comparison chart specification rendered inline in the UI.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        chartType: { type: 'string', enum: ['bar', 'horizontal_bar'] },
        unit: { type: 'string' },
        labels: { type: 'array', items: { type: 'string' } },
        values: { type: 'array', items: { type: 'number' } },
        sourceRefs: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'labels', 'values'],
    },
  },
  {
    name: 'PrepareExport',
    description: 'Generate a downloadable report artifact in one of the 6 supported formats (pdf, html, json, csv, markdown, txt).',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['pdf', 'html', 'json', 'csv', 'markdown', 'txt'] },
        variant: { type: 'string', enum: ['default', 'original', 'reader'], description: 'Export layout variant (use original or reader with documentId for single-document HTML snapshots)' },
        documentId: { type: 'string', description: 'Optional collected document ID for single-document HTML export' },
      },
      required: ['format'],
    },
  },
  {
    name: 'RunPageInspection',
    description: 'Run a full real-browser Page Inspection (screenshot, rendered DOM structure, SEO/OpenGraph metadata, redirects, TTFB, blocked resources) via NetShare Android WebView nodes. Paid action: triggers a 3-minute client approval.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTPS URL on port 443 to inspect' },
        targetRegion: { type: 'string', description: 'Optional target country/region' },
        captureScreenshot: { type: 'boolean', description: 'Capture PNG visual screenshot (default true)' },
        viewportWidth: { type: 'integer', description: 'Optional viewport width in px (320-1920, e.g. 390, 768, 1365, 1920)' },
        viewportHeight: { type: 'integer', description: 'Optional viewport height in px (320-2160, e.g. 844, 1024, 768, 1080)' },
        deviceScaleFactor: { type: 'number', description: 'Optional DPR (1, 1.5, or 2)' },
        title: { type: 'string', description: 'Approval title' },
      },
    },
  },
  {
    name: 'GetPageInspectionResult',
    description: 'Read structured 7-section results from previously completed Browser Page Inspection tasks (overview, content, page structure, SEO metadata, headers, redirects, screenshot status).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Filter by URL substring' },
        taskId: { type: 'string', description: 'Optional specific TestingTask ID' },
        limit: { type: 'integer', description: 'Max settled inspections to return (default 5)' },
      },
    },
  },
  {
    name: 'CheckSslCertificate',
    description: 'Verify live HTTPS/TLS certificate chain, expiry, SHA-256 fingerprint, protocol, and trust via NetShare Android node. Paid action: triggers a 3-minute client approval.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTPS URL to inspect SSL/TLS certificate' },
        targetRegion: { type: 'string', description: 'Optional target country/region' },
        title: { type: 'string', description: 'Approval title' },
      },
    },
  },
  {
    name: 'GetSslIntelligence',
    description: 'Read completed SSL/TLS certificate check tasks and recurring SSL monitor runs (validity, days remaining, fingerprint changes, issuer/subject, trust alerts).',
    parameters: {
      type: 'object',
      properties: {
        hostname: { type: 'string', description: 'Optional hostname or URL filter' },
        limit: { type: 'integer', description: 'Max records to return (default 10)' },
      },
    },
  },
  {
    name: 'GetEcommerceIntelligence',
    description: 'Read the client’s E-Commerce price/stock monitors and latest observations (current vs previous prices, discounts, stock availability, currency, descriptions).',
    parameters: {
      type: 'object',
      properties: {
        productUrl: { type: 'string', description: 'Optional product URL or name filter' },
        monitorId: { type: 'string', description: 'Optional monitor ID' },
        limit: { type: 'integer', description: 'Max monitors to inspect (default 10)' },
      },
    },
  },
  {
    name: 'GetContentChangeHistory',
    description: 'Read Content Change monitors and recent run diffs/hashes (change frequency, baseline vs latest hash, previews, HTTP status, latency).',
    parameters: {
      type: 'object',
      properties: {
        targetUrl: { type: 'string', description: 'Optional target URL filter' },
        monitorId: { type: 'string', description: 'Optional monitor ID' },
        limit: { type: 'integer', description: 'Max monitors to inspect (default 10)' },
      },
    },
  },
  {
    name: 'GetUptimeIntelligence',
    description: 'Analyze stored Regional Uptime monitors, availability percentages, response latency metrics, and incident history for this client. Zero node dispatch or credit cost.',
    parameters: {
      type: 'object',
      properties: {
        targetUrl: { type: 'string', description: 'Optional URL or domain filter' },
        region: { type: 'string', description: 'Optional target region filter' },
        limit: { type: 'integer', description: 'Max uptime monitors to analyze (default 10)' },
      },
    },
  },
  {
    name: 'CheckRegionalAvailability',
    description: 'Inspect live verified Android node capacity by country (online nodes, eligible nodes, direct vs VPN breakdown, available slots, average latency, reliability, supported services).',
    parameters: {
      type: 'object',
      properties: {
        region: { type: 'string', description: 'Optional specific country name or ISO code' },
        regions: { type: 'array', items: { type: 'string' }, description: 'Optional list of countries/regions to check live node availability for' },
      },
    },
  },
  {
    name: 'GenerateComparisonReport',
    description: 'Build a structured executive comparison report (title, executive summary, comparison matrix, disagreements, recommendations, limitations) from already-collected documents.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Report title' },
        executiveSummary: { type: 'string', description: 'Grounded executive summary' },
        recommendations: { type: 'array', items: { type: 'string' }, description: 'Actionable grounded recommendations' },
        limitations: { type: 'array', items: { type: 'string' }, description: 'Observed evidence gaps or collection limitations' },
      },
    },
  },
  {
    name: 'AnalyzeChanges',
    description: 'Analyze content SHA-256 hash changes across re-collected pages in this project or diff against another owned baseline research project. Zero node credits.',
    parameters: {
      type: 'object',
      properties: {
        compareProjectId: { type: 'string', description: 'Optional baseline ResearchProject ID owned by the client' },
        limit: { type: 'integer', description: 'Maximum changed entries to return' },
      },
    },
  },
  {
    name: 'CreateMonitoringRequest',
    description: 'Request client manual authorization to create a recurring monitor (uptime, content_change, ecommerce, or ssl) requiring explicit confirmation for ongoing spend.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['uptime', 'content_change', 'ecommerce', 'ssl'], description: 'Monitor type' },
        targetUrl: { type: 'string', description: 'Public https:// target URL (port 443)' },
        targetRegion: { type: 'string', description: 'Target country name (defaults to project region)' },
        productName: { type: 'string', description: 'Required when kind=ecommerce (1-120 chars)' },
        priceFieldPath: { type: 'string', description: 'CSS selector or JSON path for e-commerce price extraction' },
        stockFieldPath: { type: 'string', description: 'Optional CSS/JSON selector for stock status' },
        currency: { type: 'string', description: 'Optional 3-letter ISO currency (e.g. PKR, USD)' },
        expectedStatusCode: { type: 'integer', description: 'Expected HTTP status for uptime checks (100-599, default 200)' },
        warningDays: { type: 'integer', description: 'Days before SSL expiry to warn (1-90, default 30)' },
        intervalMinutes: { type: 'integer', description: 'Check interval in minutes (default 60)' },
        maxRuns: { type: 'integer', description: 'Maximum scheduled runs (default 10)' },
        maxBudgetCredits: { type: 'integer', description: 'Maximum credit ceiling (default 50)' },
        monitorConfig: { type: 'object', description: 'Optional nested monitorConfig object for legacy compatibility' },
      },
    },
  },
  {
    name: 'RunServiceAudit',
    description: 'Request 3-minute client approval to dispatch a distributed Android technical audit for performance timing, accessibility checks, or regional localization checks on a public URL.',
    parameters: {
      type: 'object',
      properties: {
        serviceType: { type: 'string', enum: ['performance_testing', 'accessibility_testing', 'localization_testing'], description: 'Technical audit service to execute on Android network' },
        targetUrl: { type: 'string', description: 'Public http:// or https:// target URL' },
        targetRegion: { type: 'string', description: 'Target country name (defaults to project region)' },
        reason: { type: 'string', description: 'Why this service audit is needed for the research objective' },
      },
      required: ['serviceType', 'targetUrl'],
    },
  },
  {
    name: 'GetTechnicalServiceResults',
    description: 'Retrieve stored performance_testing, accessibility_testing, and localization_testing execution results owned by this client (both project-linked and standalone runs) with ZERO node credits.',
    parameters: {
      type: 'object',
      properties: {
        serviceTypes: { type: 'array', items: { type: 'string', enum: ['performance_testing', 'accessibility_testing', 'localization_testing'] }, description: 'Optional subset of technical service types to retrieve' },
        targetUrl: { type: 'string', description: 'Optional URL or domain filter' },
        limit: { type: 'integer', description: 'Max tasks to inspect (1-25, default 12)' },
      },
    },
  },
  {
    name: 'SearchImportedProjects',
    description: 'Search and retrieve bounded document chunks, extracted specs, and saved findings across all imported research projects without dispatching Android nodes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, product name, competitor domain, or topic to search across imported projects' },
        projectIds: { type: 'array', items: { type: 'string' }, description: 'Optional subset of imported ResearchProject IDs' },
        limit: { type: 'integer', description: 'Max matching records (1-25, default 12)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'CompareProjects',
    description: 'Compare 2 or more imported or owned projects side-by-side across products, pricing, collected evidence coverage, content changes, and technical findings. Zero node credits.',
    parameters: {
      type: 'object',
      properties: {
        projectIds: { type: 'array', items: { type: 'string' }, description: 'Optional explicit array of ResearchProject IDs (defaults to session imported projects)' },
      },
    },
  },
  {
    name: 'PlanHybridExecution',
    description: 'Plan a Cloud, Android Node, External Network (Globalping/PageSpeed), or Hybrid execution across supported NetShare services and compute exact credit estimates with ZERO spend.',
    parameters: {
      type: 'object',
      properties: {
        serviceType: { type: 'string', description: 'Service type e.g. performance_testing, PUBLIC_DATA_FETCH, accessibility_testing, ECOMMERCE_MONITOR, SSL_CERTIFICATE_CHECK, BROWSER_PAGE_INSPECT' },
        targetUrl: { type: 'string', description: 'Primary public http(s) URL' },
        targetUrls: { type: 'array', items: { type: 'string' }, description: 'Optional list of target URLs for distributed execution' },
        targetRegion: { type: 'string', description: 'Primary target region (e.g. Pakistan, Cloud, Germany)' },
        targetRegions: { type: 'array', items: { type: 'string' }, description: 'Optional multiple target regions' },
        executionMode: { type: 'string', enum: ['auto', 'cloud', 'node', 'external', 'hybrid'], description: 'Execution mode (defaults to auto)' },
        externalProvider: { type: 'string', enum: ['globalping', 'pagespeed', 'ripe_atlas'], description: 'Optional external network provider' },
        allocationStrategy: { type: 'string', enum: ['single_node', 'multi_node_verification', 'distributed_workload'], description: 'Optional multi-node strategy' },
        executionLimit: { type: 'integer', description: 'Executions per target (default 1)' },
        maxCreditBudget: { type: 'integer', description: 'Optional maximum budget ceiling' },
      },
      required: ['serviceType', 'targetUrl'],
    },
  },
  {
    name: 'GetConsolidatedReport',
    description: 'Retrieve consolidated intelligence report, cross-source comparison (Node vs Cloud vs External), verified findings, and methodology disclosures for a task or executionGroupId. Zero credits.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Optional TestingTask ObjectId' },
        executionGroupId: { type: 'string', description: 'Optional execution group identifier' },
      },
    },
  },
]);

export const analyzeStoredProducts = (products = [], { keyword = '' } = {}) => {
  const list = Array.isArray(products) ? products : [];
  const q = String(keyword || '').trim().toLowerCase();
  const filtered = q
    ? list.filter((p) =>
        [p.productName, p.sourceUrl, p.website, p.promotionText]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
    : list;

  const priced = filtered
    .filter(p => typeof p.numericPrice === 'number' && Number.isFinite(p.numericPrice))
    .sort((a, b) => a.numericPrice - b.numericPrice);
  const distinctCurrencies = [...new Set(priced.map(p => String(p.currency || '').toUpperCase()).filter(Boolean))];
  const mixedCurrencies = distinctCurrencies.length > 1;
  const discounted = filtered
    .filter(p => typeof p.discountPercent === 'number' && Number.isFinite(p.discountPercent) && p.discountPercent > 0)
    .sort((a, b) => b.discountPercent - a.discountPercent);

  const priceStats = (!mixedCurrencies && priced.length >= 2)
    ? calculateNumericMetrics({
        values: priced.map(p => p.numericPrice),
        labels: priced.map(p => `${p.productName} (${p.formattedPrice || p.numericPrice})`),
        currencies: priced.map(p => p.currency || ''),
        operation: 'compare',
      })
    : null;

  return {
    totalStoredProducts: list.length,
    matchedCount: filtered.length,
    filterKeyword: q || null,
    mixedCurrencies,
    currenciesDetected: distinctCurrencies,
    products: filtered,
    lowestPriced: mixedCurrencies ? null : (priced[0] || null),
    highestPriced: mixedCurrencies ? null : (priced[priced.length - 1] || null),
    largestDiscount: discounted[0] || null,
    discountedProducts: discounted,
    priceStats,
  };
};
