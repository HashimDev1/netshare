import crypto from 'node:crypto';
import fsSync from 'node:fs';
import PDFDocument from 'pdfkit';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import ExportArtifact from '../models/ExportArtifact.js';
import AgentSession from '../models/AgentSession.js';
import { getIntelligenceObjectStore } from './storageAdapterService.js';
import { buildClientResearchDataset } from './clientResearchDataService.js';

export const EXPORT_JSON_SCHEMA_VERSION = 'netshare.intelligence.export.v1';
export const EXPORT_MAX_BYTES = 20 * 1024 * 1024; // 20 MiB

const fail = (message, status = 400, code = 'INVALID_EXPORT') =>
  Object.assign(new Error(message), { status, statusCode: status, code, isOperational: true });

export const safeFilenameBase = (raw) => {
  const cleaned = String(raw || 'netshare-report')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || 'netshare-report';
};

export const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const sanitizeOriginalHtmlSnapshot = (rawHtml) => {
  return String(rawHtml || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<(?:iframe|frame|frameset|object|embed|applet|svg)\b[^>]*>[\s\S]*?<\/(?:iframe|frame|frameset|object|embed|applet|svg)>/gi, '')
    .replace(/<(?:iframe|frame|embed|svg)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+style\s*=\s*(?:"[^"]*(?:expression|javascript:|vbscript:|-moz-binding)[^"]*"|'[^']*(?:expression|javascript:|vbscript:|-moz-binding)[^']*')/gi, '')
    .replace(/(href|src|srcset|poster|action|formaction)\s*=\s*(?:(['"])\s*(?:javascript|vbscript|data\s*:|&#x?0*(?:106|74|6a);)[^'"]*\2|[^\s>]*?(?:javascript|vbscript|data\s*:)[^\s>]*)/gi, '$1="#"');
};

export const csvSafeCell = (value) => {
  const raw = value == null ? '' : String(value).replace(/\r?\n/g, ' ');
  const formulaProtected = /^[\s\u0000-\u001F]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${formulaProtected.replace(/"/g, '""')}"`;
};

const isSafePublicHttpUrl = (raw) => {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
};

const renderBlocksToHtml = (doc) => {
  const parts = [];
  for (const b of doc.blocks || []) {
    if (/^h[1-4]$/.test(b.type)) {
      parts.push(`<${b.type} id="${escapeHtml(b.anchorId || '')}">${escapeHtml(b.text)}</${b.type}>`);
    } else if (b.type === 'p') {
      parts.push(`<p>${escapeHtml(b.text)}</p>`);
    } else if (b.type === 'blockquote') {
      parts.push(`<blockquote>${escapeHtml(b.text)}</blockquote>`);
    } else if (b.type === 'pre') {
      parts.push(`<pre><code>${escapeHtml(b.text)}</code></pre>`);
    } else if (b.type === 'ul' || b.type === 'ol') {
      const tag = b.type === 'ol' ? 'ol' : 'ul';
      const itemsHtml = (b.items || []).map(it => `<li>${escapeHtml(it.text)}</li>`).join('');
      parts.push(`<${tag}>${itemsHtml}</${tag}>`);
    } else if (b.type === 'table') {
      const headers = (b.headers || []).map(h => `<th>${escapeHtml(typeof h === 'string' ? h : h.text)}</th>`).join('');
      const rows = (b.rows || []).map(r =>
        `<tr>${(r || []).map(c => `<td>${escapeHtml(typeof c === 'string' ? c : c.text)}</td>`).join('')}</tr>`
      ).join('');
      parts.push(`<div class="tbl-wrap"><table>${b.caption ? `<caption>${escapeHtml(b.caption)}</caption>` : ''}${headers ? `<thead><tr>${headers}</tr></thead>` : ''}<tbody>${rows}</tbody></table></div>`);
    } else if (b.type === 'image' && isSafePublicHttpUrl(b.src)) {
      const cap = b.caption || b.alt || '';
      parts.push(`<figure><img src="${escapeHtml(b.src)}" alt="${escapeHtml(b.alt || 'Collected visual asset')}" loading="lazy" referrerpolicy="no-referrer"/>${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ''}</figure>`);
    }
  }
  if ((doc.extractedRecords || []).length > 0) {
    const rowsHtml = doc.extractedRecords.slice(0, 40).map(r =>
      `<tr><td>${escapeHtml(r.name || r.title || r.Model || '')}</td><td>${escapeHtml(r.price != null ? `${r.currency ? `${r.currency} ` : ''}${r.price}` : '')}</td><td>${escapeHtml(r.availability || '')}</td><td><a href="${escapeHtml(r.url || doc.finalUrl)}" rel="noopener noreferrer">${escapeHtml(r.url || doc.finalUrl)}</a></td></tr>`
    ).join('');
    parts.push(`<div class="tbl-wrap"><h3>Extracted Structured Records</h3><table><thead><tr><th>Item</th><th>Price</th><th>Availability</th><th>Source</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`);
  }
  if (!parts.length && doc.plainText) {
    parts.push(`<pre>${escapeHtml(doc.plainText.slice(0, 80000))}</pre>`);
  }
  return parts.join('\n');
};

const buildDocumentCsv = ({ project, docs, frontier, products = [], variant }) => {
  const normalizedVariant = variant === 'auto'
    ? ((docs.some(d => (d.extractedRecords?.length || 0) > 0 || (d.tables?.length || 0) > 0) || products.length > 0) ? 'records' : 'documents')
    : variant;

  if (normalizedVariant === 'links') {
    const header = ['URL', 'Domain', 'Category', 'Depth', 'Status', 'Robots Allowed', 'HTTP Status', 'Content Type', 'Credit Cost', 'Failure or Skip Reason', 'Title'];
    const lines = [header.map(csvSafeCell).join(',')];
    for (const item of frontier) {
      lines.push([
        item.url,
        item.domain,
        item.category,
        item.depth,
        item.status,
        item.robotsAllowed,
        item.httpStatus ?? '',
        item.contentType ?? '',
        item.creditCost ?? 0,
        item.failureReason || item.skipReason || '',
        item.title || '',
      ].map(csvSafeCell).join(','));
    }
    return { csv: lines.join('\n'), resolvedVariant: 'links' };
  }

  if (normalizedVariant === 'records') {
    const recordKeys = new Set();
    const collectedRows = [];
    for (const d of docs) {
      for (const rec of d.extractedRecords || []) {
        if (rec && typeof rec === 'object') {
          Object.keys(rec).slice(0, 12).forEach(k => recordKeys.add(k));
          collectedRows.push({ doc: d, rec });
        }
      }
      if ((d.extractedRecords?.length || 0) === 0 && d.tables?.length > 0) {
        const tbl = d.tables[0];
        const hdrs = tbl.headers || [];
        for (const row of tbl.rows || []) {
          const obj = Object.fromEntries(hdrs.map((h, i) => [h || `Column_${i + 1}`, row[i] ?? '']));
          Object.keys(obj).slice(0, 12).forEach(k => recordKeys.add(k));
          collectedRows.push({ doc: d, rec: obj });
        }
      }
    }
    for (const p of products) {
      if (!p) continue;
      const rec = {
        name: p.productName || 'Product',
        price: p.formattedPrice || (p.numericPrice != null ? `${p.currency || ''} ${p.numericPrice}`.trim() : (p.priceText || '')),
        currency: p.currency || '',
        discountPercent: p.discountPercent ?? '',
        availability: p.stockStatus || p.availability || '',
        sourceKind: p.sourceKind || 'ecommerce',
      };
      Object.keys(rec).forEach(k => recordKeys.add(k));
      collectedRows.push({
        doc: {
          finalUrl: p.sourceUrl || '',
          sourceUrl: p.sourceUrl || '',
          domain: p.website || '',
          title: p.productName || 'Stored Product',
          observedExitCountry: project.targetRegion || 'Unknown',
          executedAt: p.collectedAt || null,
        },
        rec,
      });
    }
    if (collectedRows.length > 0) {
      const dynamicCols = [...recordKeys].slice(0, 15);
      const header = ['Source URL', 'Domain', 'Document Title', 'Exit Country', 'Collected At', ...dynamicCols];
      const lines = [header.map(csvSafeCell).join(',')];
      for (const { doc, rec } of collectedRows) {
        lines.push([
          doc.finalUrl || doc.sourceUrl,
          doc.domain,
          doc.title,
          doc.observedExitCountry || 'Unknown',
          doc.executedAt ? new Date(doc.executedAt).toISOString() : '',
          ...dynamicCols.map(k => (typeof rec[k] === 'object' && rec[k] != null ? JSON.stringify(rec[k]) : (rec[k] ?? ''))),
        ].map(csvSafeCell).join(','));
      }
      return { csv: lines.join('\n'), resolvedVariant: 'records' };
    }
  }

  // Default: documents summary CSV
  const header = [
    'Project Title', 'Document Title', 'Source URL', 'Final URL', 'Domain', 'Document Type',
    'HTTP Status', 'Response Size Bytes', 'Word Count', 'Extraction Status', 'Observed Exit Country',
    'Collection Source', 'Executed At', 'Failure or Note',
  ];
  const lines = [header.map(csvSafeCell).join(',')];
  for (const d of docs) {
    lines.push([
      project.title,
      d.title,
      d.sourceUrl,
      d.finalUrl,
      d.domain,
      d.documentType,
      d.httpStatus,
      d.responseSizeBytes,
      d.wordCount,
      d.extractionStatus,
      d.observedExitCountry || 'Unknown',
      d.collectionSource,
      d.executedAt ? new Date(d.executedAt).toISOString() : '',
      d.failureReason || d.extractionNote || '',
    ].map(csvSafeCell).join(','));
  }
  return { csv: lines.join('\n'), resolvedVariant: 'documents' };
};

const UNICODE_FONT_CANDIDATES = [
  'C:\\Windows\\Fonts\\segoeui.ttf',
  'C:\\Windows\\Fonts\\arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
];

const resolveUnicodeFont = () => {
  for (const p of UNICODE_FONT_CANDIDATES) {
    try {
      if (fsSync.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return null;
};

const buildTenSectionReport = ({ project, docs, frontier, latestAiSummary, dataset, datasetLoadError = null }) => {
  const generatedAt = new Date().toISOString();
  const analysis = latestAiSummary?.analysis || null;
  const products = Array.isArray(dataset?.products) ? dataset.products : [];
  const evidenceItems = Array.isArray(dataset?.evidence) ? dataset.evidence : [];
  const uptimeSummaries = Array.isArray(dataset?.uptimeSummaries) ? dataset.uptimeSummaries : [];
  const performanceSummaries = Array.isArray(dataset?.performanceSummaries) ? dataset.performanceSummaries : [];
  const accessibilityAudits = Array.isArray(dataset?.accessibilityAudits) ? dataset.accessibilityAudits : [];
  const localizationAudits = Array.isArray(dataset?.localizationAudits) ? dataset.localizationAudits : [];
  const sslItems = evidenceItems.filter(e => e.kind === 'ssl_certificate' || e.serviceType === 'SSL_CERTIFICATE_CHECK');
  const contentChangeItems = evidenceItems.filter(e => e.kind === 'content_change' || e.serviceType === 'CONTENT_CHANGE_MONITOR');

  const serviceSpecificResults = {
    publicData: docs.map(d => ({
      title: d.title || d.finalUrl,
      url: d.finalUrl || d.sourceUrl,
      httpStatus: d.httpStatus,
      documentType: d.documentType,
      wordCount: d.wordCount || 0,
      observedExitCountry: d.observedExitCountry || null,
      observedConnectionClass: d.observedConnectionClass || 'unknown',
      observedExternalVpn: Boolean(d.observedExternalVpn),
      collectedAt: d.executedAt || d.createdAt || null,
    })),
    regionalUptime: uptimeSummaries.map(u => ({
      targetUrl: u.targetUrl,
      regions: Array.isArray(u.regions) ? u.regions : [],
      uptimePercentage: u.uptimePercentage ?? null,
      avgLatencyMs: u.avgLatencyMs ?? null,
      completedRuns: u.completedRuns ?? 0,
      failedRuns: u.failedRuns ?? 0,
    })),
    contentChange: contentChangeItems.map(c => ({
      sourceUrl: c.sourceUrl,
      changeStatus: c.structuredData?.changeStatus || c.processingStatus || null,
      totalChanges: c.structuredData?.totalChanges ?? 0,
      completedRuns: c.structuredData?.completedRuns ?? 0,
      collectedAt: c.collectedAt || null,
    })),
    ecommerce: products.map(p => ({
      productName: p.productName,
      sourceUrl: p.sourceUrl,
      price: p.formattedPrice || (p.numericPrice != null ? `${p.currency || ''} ${p.numericPrice}`.trim() : null),
      discountPercent: p.discountPercent ?? null,
      availability: p.stockStatus || p.availability || 'Unknown',
      historyPointsCount: Array.isArray(p.historyPoints) ? p.historyPoints.length : 0,
    })),
    sslCertificates: sslItems.map(s => ({
      hostname: s.structuredData?.hostname || s.website,
      status: s.structuredData?.certificateStatus || s.processingStatus || null,
      trusted: s.structuredData?.trusted ?? null,
      daysRemaining: s.structuredData?.daysRemaining ?? null,
      issuer: s.structuredData?.issuer || null,
      tlsProtocol: s.structuredData?.tlsProtocol || null,
      caveat: 'SSL certificate validity confirms transport identity/encryption only, not full website application security.',
    })),
    performance: performanceSummaries,
    accessibility: accessibilityAudits,
    localization: localizationAudits,
  };

  const historicalTrends = [
    ...products
      .filter(p => Array.isArray(p.historyPoints) && p.historyPoints.length >= 2)
      .slice(0, 5)
      .map(p => ({
        kind: 'ecommerce_price_history',
        label: p.productName || p.sourceUrl,
        currency: p.currency || '',
        points: p.historyPoints
          .slice()
          .reverse()
          .map(pt => ({
            timestamp: pt.completedAt ? new Date(pt.completedAt).toISOString() : null,
            value: pt.price,
            display: pt.formattedPrice || (pt.price != null ? String(pt.price) : ''),
          })),
      })),
  ];

  const failedOrBlocked = frontier.filter(f => ['failed', 'blocked', 'skipped'].includes(f.status));
  const limitedDocs = docs.filter(d => ['limited', 'blocked', 'failed'].includes(d.extractionStatus));
  const regions = [...new Set(docs.map(d => d.observedExitCountry).filter(Boolean))];
  const connectionClasses = [...new Set(docs.map(d => d.observedConnectionClass).filter(c => c && c !== 'unknown'))];
  const methods = [...new Set(evidenceItems.map(e => e.collectionMethod).filter(Boolean))];

  const executiveSummary =
    analysis?.executiveSummary ||
    (docs.length > 0
      ? `Analyzed ${docs.length} collected document(s) and ${products.length} structured product record(s) for "${project.title}" from ${regions.join(', ') || project.targetRegion || 'configured regions'}. All synthesis and report generation ran on stored client data with zero additional Android node credits.`
      : `Project "${project.title}" initialized for "${project.startUrl}". No collected documents are stored yet.`);

  const comparisonTable = (!analysis?.comparisonTable?.rows?.length && products.length > 0)
    ? {
        headers: ['Product / Item', 'Price', 'Discount', 'Availability', 'Source Domain'],
        rows: products.slice(0, 20).map(p => [
          p.productName || 'Item',
          p.formattedPrice || (p.numericPrice != null ? `${p.currency || ''} ${p.numericPrice}`.trim() : (p.priceText || 'N/A')),
          p.discountPercent != null ? `${p.discountPercent}%` : '—',
          p.stockStatus || p.availability || 'Unknown',
          (() => { try { return new URL(p.sourceUrl).hostname; } catch { return p.sourceUrl || ''; } })(),
        ]),
      }
    : (analysis?.comparisonTable || null);

  const structuredMetricsSummary = analysis?.numericMetrics?.valid
    ? [
        { label: 'Comparable Metrics Count', value: String(analysis.numericMetrics.count) },
        { label: 'Minimum Value', value: `${analysis.numericMetrics.currency ? `${analysis.numericMetrics.currency} ` : ''}${analysis.numericMetrics.min}` },
        { label: 'Maximum Value', value: `${analysis.numericMetrics.currency ? `${analysis.numericMetrics.currency} ` : ''}${analysis.numericMetrics.max}` },
        { label: 'Average Value', value: `${analysis.numericMetrics.currency ? `${analysis.numericMetrics.currency} ` : ''}${analysis.numericMetrics.average}` },
        { label: 'Price / Metric Spread', value: `${analysis.numericMetrics.spreadPctMinMax}%` },
      ]
    : [];

  const numericMetrics = Array.isArray(analysis?.numericMetrics) && analysis.numericMetrics.length
    ? analysis.numericMetrics
    : [
        { label: 'Collected Documents', value: String(docs.length) },
        { label: 'Discovered Frontier Links', value: String(frontier.length) },
        { label: 'Structured Product Records', value: String(products.length) },
        { label: 'Verified Evidence Items', value: String(evidenceItems.length) },
        ...(performanceSummaries.length > 0 ? [{ label: 'Performance Tests', value: String(performanceSummaries.length) }] : []),
        ...(accessibilityAudits.length > 0 ? [{ label: 'Accessibility Scans', value: String(accessibilityAudits.length) }] : []),
        ...(localizationAudits.length > 0 ? [{ label: 'Localization Scans', value: String(localizationAudits.length) }] : []),
        { label: 'Collection Credits Spent', value: `${project.spentCredits || 0} / ${project.maxCreditBudget || 0}` },
        ...(analysis?.coverageScore != null ? [{ label: 'Evidence Coverage Score', value: `${analysis.coverageScore}%` }] : []),
        ...structuredMetricsSummary,
      ];

  const pricedProducts = products.filter(p => Number.isFinite(Number(p.numericPrice)));
  const groupedCharts = [];
  if (!Array.isArray(analysis?.charts) || !analysis.charts.length) {
    const byCurrency = new Map();
    for (const p of pricedProducts) {
      const curr = String(p.currency || 'UNKNOWN').toUpperCase();
      if (!byCurrency.has(curr)) byCurrency.set(curr, []);
      byCurrency.get(curr).push(p);
    }
    for (const [curr, group] of byCurrency.entries()) {
      if (group.length >= 2) {
        groupedCharts.push({
          title: byCurrency.size > 1
            ? `Stored Product Price Comparison (${curr})`
            : 'Stored Product Price Comparison',
          type: 'bar',
          unit: curr === 'UNKNOWN' ? '' : curr,
          items: group
            .slice(0, 10)
            .map(p => ({ label: String(p.productName || 'Item').slice(0, 32), value: Number(p.numericPrice) })),
        });
      }
    }
    for (const trend of historicalTrends.slice(0, 2)) {
      const validPts = (trend.points || []).filter(pt => Number.isFinite(Number(pt.value)));
      if (validPts.length >= 2) {
        groupedCharts.push({
          title: `Historical Price Trend: ${trend.label}`,
          type: 'line',
          unit: trend.currency || '',
          items: validPts.map(pt => ({
            label: pt.timestamp ? pt.timestamp.slice(0, 10) : 'Point',
            value: Number(pt.value),
          })),
        });
      }
    }
    const uptimeChartItems = uptimeSummaries
      .filter(u => Number.isFinite(Number(u.avgLatencyMs)))
      .slice(0, 8)
      .map(u => ({
        label: `${(() => { try { return new URL(u.targetUrl).hostname; } catch { return u.targetUrl || 'target'; } })()} (${Array.isArray(u.regions) && u.regions[0] ? u.regions[0] : 'Region'})`,
        value: Number(u.avgLatencyMs),
      }));
    if (uptimeChartItems.length >= 1) {
      groupedCharts.push({
        title: 'Measured Regional Latency',
        type: 'bar',
        unit: 'ms',
        items: uptimeChartItems,
      });
    }
  }
  const charts = Array.isArray(analysis?.charts) && analysis.charts.length
    ? analysis.charts
    : groupedCharts;

  const truncated = products.length > 20 || evidenceItems.length > 25 || failedOrBlocked.length > 15;
  const risksAndLimitations = [
    ...(datasetLoadError ? [`Dataset warning: ${datasetLoadError}`] : []),
    ...(Array.isArray(analysis?.disagreements) ? analysis.disagreements.map(d => `Source Disagreement: ${typeof d === 'string' ? d : JSON.stringify(d)}`) : []),
    ...(Array.isArray(analysis?.limitations) ? analysis.limitations : []),
    ...limitedDocs.slice(0, 10).map(d => `${d.finalUrl} [${d.extractionStatus}]: ${d.extractionNote || d.failureReason || 'Limited extraction'}`),
    ...failedOrBlocked.slice(0, 15).map(f => `${f.url} [${f.status}]: ${f.failureReason || f.skipReason || 'Not collected'}`),
    ...(truncated ? ['Report preview tables/charts are capped (top 20 products / 25 evidence refs / 15 frontier items); download JSON or CSV for complete rows.'] : []),
    ...(docs.length === 0 ? ['No documents have been collected yet; run approved Android node collection first.'] : []),
  ];

  const internalChanges = [];
  const docsByCanonicalUrl = new Map();
  for (const d of docs) {
    const key = String(d.canonicalUrl || d.finalUrl || d.sourceUrl || '').trim().toLowerCase().replace(/\/+$/, '');
    if (!key) continue;
    const prev = docsByCanonicalUrl.get(key);
    if (prev && d.contentSha256 && prev.contentSha256 && d.contentSha256 !== prev.contentSha256) {
      internalChanges.push({
        url: d.finalUrl || d.sourceUrl,
        previousCapturedAt: prev.executedAt || prev.createdAt || null,
        latestCapturedAt: d.executedAt || d.createdAt || null,
        previousHash: prev.contentSha256,
        latestHash: d.contentSha256,
      });
    }
    docsByCanonicalUrl.set(key, d);
  }

  const opportunities = [
    ...(products.filter(p => Number(p.discountPercent) > 0).slice(0, 5).map(p => `${p.productName}: active ${p.discountPercent}% discount observed at ${p.formattedPrice || p.sourceUrl}.`)),
    ...(frontier.filter(f => f.status === 'discovered' && f.robotsAllowed).length > 0
      ? [`${frontier.filter(f => f.status === 'discovered' && f.robotsAllowed).length} additional permitted frontier link(s) remain available for follow-up collection.`]
      : []),
    ...(uptimeSummaries.filter(u => Number(u.uptimePercentage) === 100).length > 0
      ? [`${uptimeSummaries.filter(u => Number(u.uptimePercentage) === 100).length} monitored regional endpoint(s) demonstrated 100% uptime in stored checks.`]
      : []),
  ];

  const timestamps = [
    { label: 'Project Created', timestamp: project.createdAt ? new Date(project.createdAt).toISOString() : null },
    { label: 'Latest Collection Completed', timestamp: project.lastCollectionAt ? new Date(project.lastCollectionAt).toISOString() : null },
    { label: 'Report Export Generated', timestamp: generatedAt },
    ...docs.slice(0, 25).map((d, idx) => ({
      label: `[${idx + 1}] ${d.title || d.finalUrl}`,
      url: d.finalUrl || d.sourceUrl,
      timestamp: d.executedAt ? new Date(d.executedAt).toISOString() : (d.createdAt ? new Date(d.createdAt).toISOString() : generatedAt),
    })),
  ].filter(t => t.timestamp);

  const scopeAndMethodology = {
    startUrl: project.startUrl,
    targetRegion: project.targetRegion,
    collectionMode: project.collectionMode,
    documentsCollected: docs.length,
    linksDiscovered: frontier.length,
    exitRegionsObserved: regions,
    connectionClassesObserved: connectionClasses,
    servicesUsed: [...new Set([
      ...(docs.length > 0 ? ['PUBLIC_DATA_FETCH'] : []),
      ...(uptimeSummaries.length > 0 ? ['REGIONAL_UPTIME_MONITOR'] : []),
      ...(contentChangeItems.length > 0 ? ['CONTENT_CHANGE_MONITOR'] : []),
      ...(products.length > 0 ? ['ECOMMERCE_MONITOR'] : []),
      ...(sslItems.length > 0 ? ['SSL_CERTIFICATE_CHECK'] : []),
      ...(performanceSummaries.length > 0 ? ['PERFORMANCE_TESTING'] : []),
      ...(accessibilityAudits.length > 0 ? ['ACCESSIBILITY_TESTING'] : []),
      ...(localizationAudits.length > 0 ? ['LOCALIZATION_TESTING'] : []),
    ])],
    collectionMethods: methods,
    analysisModel: latestAiSummary?.model || 'netshare-local-evidence-v1',
    analysisMode: latestAiSummary?.mode || 'local_deterministic',
    analysisNodeCreditsCharged: 0,
  };
  const evidenceReferences = evidenceItems.length
    ? evidenceItems.slice(0, 50).map(e => ({
        evidenceId: e.evidenceId,
        title: e.title,
        url: e.url || e.sourceUrl || '',
        method: e.collectionMethod,
        quality: e.quality?.level || 'medium',
        capturedAt: (e.capturedAt || e.collectedAt) ? new Date(e.capturedAt || e.collectedAt).toISOString() : null,
      }))
    : docs.map((d, idx) => ({
        evidenceId: `DOC-${idx + 1}`,
        title: d.title || d.finalUrl,
        url: d.finalUrl || d.sourceUrl,
        method: d.collectionSource || 'collected_document',
        quality: 'medium',
        capturedAt: d.executedAt ? new Date(d.executedAt).toISOString() : generatedAt,
      }));
  const recommendations = latestAiSummary?.recommendations?.length
    ? latestAiSummary.recommendations
    : ['Validate top source findings against original URLs before final procurement or pricing decisions.'];

  const twelveSectionReport = {
    executiveSummary,
    investigationObjective: project.objective,
    methodology: scopeAndMethodology,
    keyFindings: latestAiSummary?.facts || [],
    verifiedObservations: evidenceReferences.slice(0, 25),
    analysis: {
      interpretations: latestAiSummary?.interpretations || [],
      numericMetrics,
      charts,
    },
    comparisons: {
      comparisonTable,
      historicalChanges: internalChanges,
      disagreements: Array.isArray(analysis?.disagreements) ? analysis.disagreements : [],
    },
    risksAndOpportunities: {
      risks: risksAndLimitations,
      opportunities,
    },
    recommendations,
    evidenceReferences,
    limitations: risksAndLimitations,
    collectionTimestamps: timestamps,
  };

  return {
    generatedAt,
    executiveSummary,
    researchObjective: project.objective,
    scopeAndMethodology,
    findings: {
      facts: latestAiSummary?.facts || [],
      interpretations: latestAiSummary?.interpretations || [],
    },
    comparisonTable,
    numericMetrics,
    charts,
    truncated,
    serviceSpecificResults,
    historicalTrends,
    uptimeSummaries,
    opportunities,
    historicalChanges: internalChanges,
    twelveSectionReport,
    evidenceReferences,
    risksAndLimitations,
    recommendations,
    timestamps,
  };
};

const renderPdfBuffer = async ({ project, docs, frontier, latestAiSummary, report }) => {
  const chunks = [];
  const pdf = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true });
  const fontPath = resolveUnicodeFont();
  if (fontPath) {
    try {
      pdf.registerFont('NetShareUnicode', fontPath);
      pdf.font('NetShareUnicode');
    } catch { /* keep Helvetica fallback */ }
  }
  pdf.on('data', chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  pdf.info.Title = `${project.title} — NetShare Intelligence Report`;
  pdf.info.Author = 'NetShare Distributed Intelligence Platform';
  pdf.info.Subject = project.objective;

  // Header
  pdf.fontSize(20).fillColor('#0F172A').text(project.title);
  pdf.moveDown(0.3);
  pdf.fontSize(9.5).fillColor('#475569')
    .text(`Generated: ${report.generatedAt}  |  Last Collection: ${project.lastCollectionAt ? new Date(project.lastCollectionAt).toISOString() : 'N/A'}`)
    .text(`Seed URL: ${project.startUrl}  |  Region: ${project.targetRegion}  |  Collection Credits: ${project.spentCredits}/${project.maxCreditBudget}  |  AI Analysis Credits: 0`);

  const sectionHeading = (title) => {
    pdf.moveDown(0.75);
    pdf.fontSize(13).fillColor('#0F172A').text(title);
    pdf.moveDown(0.2);
  };

  // 1. Executive Summary
  sectionHeading('1. Executive Summary');
  pdf.fontSize(10).fillColor('#1E293B').text(report.executiveSummary, { lineGap: 2 });

  // 2. Research Objective
  sectionHeading('2. Research Objective');
  pdf.fontSize(10).fillColor('#1E293B').text(report.researchObjective, { lineGap: 2 });

  // 3. Scope & Methodology
  sectionHeading('3. Scope & Methodology');
  const sm = report.scopeAndMethodology;
  pdf.fontSize(9.5).fillColor('#334155')
    .text(`• Collection Strategy: Distributed Android node capture (${sm.collectionMethods.join(', ') || 'public_data_fetch'}) targeting ${sm.targetRegion}.`)
    .text(`• Corpus Size: ${sm.documentsCollected} collected document(s) across ${sm.linksDiscovered} discovered link(s); observed regions: ${sm.exitRegionsObserved.join(', ') || sm.targetRegion}${sm.connectionClassesObserved?.length ? ` (connection: ${sm.connectionClassesObserved.join(', ')})` : ''}.`)
    .text(`• Services Used: ${(sm.servicesUsed || []).join(', ') || 'PUBLIC_DATA_FETCH'}.`)
    .text(`• Analysis Engine: ${sm.analysisMode} (${sm.analysisModel}) operating strictly on authenticated client stored data (0 node credits consumed).`);

  // 4. Important Findings
  sectionHeading('4. Important Findings (Facts Separated from Interpretation)');
  pdf.fontSize(11).fillColor('#0369A1').text('AI Analysis & Synthesis — Observed Facts (With Citations)');
  if (report.findings.facts.length > 0) {
    for (const item of report.findings.facts.slice(0, 14)) {
      pdf.fontSize(9.5).fillColor('#1E293B').text(`• ${item.statement} [Source: ${item.citationUrl || 'collection'}]`);
    }
  } else {
    pdf.fontSize(9.5).fillColor('#475569').text('• No structured facts synthesized yet; see collected document summaries below.');
  }
  if (report.findings.interpretations.length > 0) {
    pdf.moveDown(0.3);
    pdf.fontSize(11).fillColor('#6D28D9').text('Interpretations (Analyst / AI Synthesis)');
    for (const line of report.findings.interpretations.slice(0, 8)) {
      pdf.fontSize(9.5).fillColor('#1E293B').text(`• ${line}`);
    }
  }

  // 4b. Service-Specific Results
  sectionHeading('4b. Service-Specific Results');
  const ssr = report.serviceSpecificResults || {};
  let hasServiceRows = false;
  if (ssr.regionalUptime?.length) {
    hasServiceRows = true;
    pdf.fontSize(10.5).fillColor('#0369A1').text(`Regional Uptime Monitoring (${ssr.regionalUptime.length})`);
    for (const u of ssr.regionalUptime.slice(0, 10)) {
      pdf.fontSize(9).fillColor('#1E293B').text(`• ${u.targetUrl} [${(u.regions || []).join(', ') || 'Configured'}]: uptime=${u.uptimePercentage ?? 'n/a'}%, avgLatency=${u.avgLatencyMs ?? 'n/a'}ms, failedRuns=${u.failedRuns ?? 0}`);
    }
  }
  if (ssr.sslCertificates?.length) {
    hasServiceRows = true;
    pdf.fontSize(10.5).fillColor('#0369A1').text(`SSL Certificate Intelligence (${ssr.sslCertificates.length})`);
    for (const s of ssr.sslCertificates.slice(0, 10)) {
      pdf.fontSize(9).fillColor('#1E293B').text(`• ${s.hostname}: status=${s.status || 'pending'}, trusted=${s.trusted ?? 'n/a'}, daysRemaining=${s.daysRemaining ?? 'n/a'}, issuer=${s.issuer || 'n/a'} (Note: SSL validates transport identity only)`);
    }
  }
  if (ssr.contentChange?.length) {
    hasServiceRows = true;
    pdf.fontSize(10.5).fillColor('#0369A1').text(`Content Change Monitoring (${ssr.contentChange.length})`);
    for (const c of ssr.contentChange.slice(0, 10)) {
      const st = c.completedRuns <= 1 ? 'Baseline created' : (c.changeStatus || 'monitored');
      pdf.fontSize(9).fillColor('#1E293B').text(`• ${c.sourceUrl}: status=${st}, changes=${c.totalChanges ?? 0}`);
    }
  }
  if (ssr.ecommerce?.length) {
    hasServiceRows = true;
    pdf.fontSize(10.5).fillColor('#0369A1').text(`E-Commerce Intelligence (${ssr.ecommerce.length})`);
    for (const e of ssr.ecommerce.slice(0, 10)) {
      pdf.fontSize(9).fillColor('#1E293B').text(`• ${e.productName}: price=${e.price || 'N/A'}, stock=${e.availability}${e.discountPercent != null ? `, discount=${e.discountPercent}%` : ''}`);
    }
  }
  if (!hasServiceRows && !docs.length) {
    pdf.fontSize(9).fillColor('#475569').text('No service-specific monitoring runs or documents stored yet.');
  } else if (!hasServiceRows && docs.length) {
    pdf.fontSize(9).fillColor('#475569').text(`Public Data Fetch captured ${docs.length} document(s); details are listed in the appendices below.`);
  }

  // 5. Comparison Tables
  sectionHeading('5. Comparison Tables');
  const pdfCols = report.comparisonTable?.headers?.length
    ? report.comparisonTable.headers
    : (report.comparisonTable?.columns?.length ? report.comparisonTable.columns : []);
  if (pdfCols.length && report.comparisonTable?.rows?.length) {
    pdf.fontSize(9.5).fillColor('#0F172A').text(pdfCols.join('  |  '));
    pdf.fontSize(8.5).fillColor('#64748B').text('-'.repeat(92));
    for (const row of report.comparisonTable.rows.slice(0, 25)) {
      pdf.fontSize(9).fillColor('#1E293B').text(row.map(c => String(c ?? '—')).join('  |  '));
    }
  } else {
    pdf.fontSize(9.5).fillColor('#475569').text('No cross-source comparison matrix rows available.');
  }

  // 6. Charts & Quantitative Metrics
  sectionHeading('6. Charts & Quantitative Metrics');
  for (const m of report.numericMetrics.slice(0, 12)) {
    pdf.fontSize(9.5).fillColor('#1E293B').text(`• ${m.label}: ${m.value}`);
  }
  for (const ch of report.charts.slice(0, 3)) {
    pdf.moveDown(0.25);
    pdf.fontSize(10).fillColor('#0369A1').text(`${ch.title || 'Chart'}${ch.unit ? ` (${ch.unit})` : ''}`);
    const items = Array.isArray(ch.items) ? ch.items : [];
    const maxVal = Math.max(1, ...items.map(i => Number(i.value) || 0));
    for (const it of items.slice(0, 10)) {
      const blocks = Math.max(1, Math.round(((Number(it.value) || 0) / maxVal) * 24));
      pdf.fontSize(8.5).fillColor('#334155').text(`  ${String(it.label).padEnd(28, ' ').slice(0, 28)}  ${'█'.repeat(blocks)}  ${it.value}${ch.unit ? ` ${ch.unit}` : ''}`);
    }
  }

  // 7. Evidence & Source References
  sectionHeading('7. Evidence & Source References');
  for (const ev of report.evidenceReferences.slice(0, 30)) {
    pdf.fontSize(8.5).fillColor('#1E293B').text(`• [${ev.evidenceId}] ${ev.title} — ${ev.url} (${ev.method}, quality: ${ev.quality})`);
  }

  // 8. Risks & Limitations (keep 'Collection Limitations' phrasing clear)
  sectionHeading('8. Risks & Collection Limitations');
  if (report.risksAndLimitations.length > 0) {
    for (const r of report.risksAndLimitations.slice(0, 20)) {
      pdf.fontSize(9).fillColor('#78350F').text(`• ${r}`);
    }
  } else {
    pdf.fontSize(9.5).fillColor('#475569').text('• No major blocked/failed URLs recorded; automated extraction reflects static/permitted markup.');
  }

  // 9. Recommendations
  sectionHeading('9. Recommendations');
  for (const rec of report.recommendations.slice(0, 8)) {
    pdf.fontSize(9.5).fillColor('#047857').text(`• ${rec}`);
  }

  // 10. Collection Timestamps
  sectionHeading('10. Collection Timestamps & Provenance Log');
  for (const t of report.timestamps.slice(0, 30)) {
    pdf.fontSize(8.5).fillColor('#334155').text(`• ${t.label}: ${t.timestamp}`);
  }

  // 11. Opportunities & Historical Comparisons
  sectionHeading('11. Opportunities & Historical Comparisons');
  for (const op of (report.opportunities || []).slice(0, 8)) {
    pdf.fontSize(9.5).fillColor('#0369A1').text(`• Opportunity: ${op}`);
  }
  for (const ch of (report.historicalChanges || []).slice(0, 8)) {
    pdf.fontSize(8.5).fillColor('#475569').text(`• Change detected on ${ch.url}: content hash ${ch.previousHash.slice(0, 8)} -> ${ch.latestHash.slice(0, 8)}`);
  }
  if (!(report.opportunities || []).length && !(report.historicalChanges || []).length) {
    pdf.fontSize(9).fillColor('#475569').text('• No additional historical deltas or promotions recorded in this snapshot.');
  }

  // 12. Verified Observations & Analysis Summary
  sectionHeading('12. Verified Observations & Analysis Summary');
  pdf.fontSize(9).fillColor('#334155')
    .text(`• Verified observations cataloged: ${(report.twelveSectionReport?.verifiedObservations || []).length}`)
    .text(`• Methodology: ${sm.collectionMode} collection targeting ${sm.targetRegion}; analysis model ${sm.analysisModel} (0 credits).`);

  // Document Appendix (Readable Summaries, Tables & Excerpts)
  docs.forEach((doc, idx) => {
    pdf.addPage();
    pdf.fontSize(13).fillColor('#0F172A').text(`Appendix Document [${idx + 1}]: ${doc.title || doc.finalUrl}`);
    pdf.fontSize(9).fillColor('#475569')
      .text(`Source URL: ${doc.finalUrl || doc.sourceUrl}`)
      .text(`Type: ${doc.documentType.toUpperCase()}  |  HTTP ${doc.httpStatus}  |  Exit: ${doc.observedExitCountry || 'Unknown'} (${doc.collectionSource})  |  Collected: ${new Date(doc.executedAt).toISOString()}`);
    pdf.moveDown(0.35);

    if (doc.extractedRecords?.length) {
      pdf.fontSize(10.5).fillColor('#0369A1').text('Extracted Structured Records');
      for (const rec of doc.extractedRecords.slice(0, 20)) {
        const formattedPrice = rec.price != null ? `${rec.currency ? `${rec.currency} ` : ''}${rec.price}` : null;
        const line = [rec.name || rec.title || rec.Model, formattedPrice, rec.availability].filter(Boolean).join(' — ');
        if (line) pdf.fontSize(8.5).fillColor('#1E293B').text(`  • ${line}`);
      }
      pdf.moveDown(0.25);
    }

    const excerpt = String(doc.plainText || '').slice(0, 4500);
    if (excerpt) {
      pdf.fontSize(9.5).fillColor('#1E293B').text(excerpt, { align: 'left', lineGap: 2 });
    }
  });

  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    pdf.fontSize(8).fillColor('#64748B').text(
      `Page ${i + 1} of ${range.count}  ·  NetShare Distributed Intelligence Report`,
      48,
      pdf.page.height - 34,
      { width: pdf.page.width - 96, align: 'center', lineBreak: false }
    );
  }

  pdf.end();
  return done;
};

const extractLatestAiStructured = (sessions = []) => {
  let latestEvidence = null;
  let mergedAnalysis = null;
  let mode = 'local_deterministic';
  let model = 'netshare-local-evidence-v1';

  for (const s of sessions) {
    const msgs = [...(s.messages || [])].reverse();
    for (const m of msgs) {
      if (m.role !== 'assistant') continue;
      if (!latestEvidence && m.structuredEvidence) {
        latestEvidence = m.structuredEvidence;
        mode = m.providerMode || mode;
        model = m.modelUsed || model;
      }
      if (m.structuredAnalysis) {
        if (!mergedAnalysis) {
          mergedAnalysis = { ...m.structuredAnalysis };
        } else {
          if (!mergedAnalysis.comparisonTable?.rows?.length && m.structuredAnalysis.comparisonTable?.rows?.length) {
            mergedAnalysis.comparisonTable = m.structuredAnalysis.comparisonTable;
          }
          if (!mergedAnalysis.charts?.length && m.structuredAnalysis.charts?.length) {
            mergedAnalysis.charts = m.structuredAnalysis.charts;
          }
          if (!mergedAnalysis.disagreements?.length && m.structuredAnalysis.disagreements?.length) {
            mergedAnalysis.disagreements = m.structuredAnalysis.disagreements;
          }
        }
      }
    }
  }

  if (!latestEvidence && !mergedAnalysis) return null;
  return {
    mode,
    model,
    facts: latestEvidence?.facts || [],
    interpretations: latestEvidence?.interpretations || [],
    recommendations: latestEvidence?.recommendations || mergedAnalysis?.recommendations || [],
    citations: latestEvidence?.citations || [],
    analysis: mergedAnalysis,
  };
};

export const generateProjectExport = async ({
  projectId,
  clientId,
  format,
  variant = 'default',
  documentId = null,
  includeAiAnalysis = true,
}) => {
  if (!['pdf', 'html', 'json', 'csv', 'markdown', 'txt'].includes(format)) {
    throw fail('Unsupported export format. Allowed: pdf, html, json, csv, markdown, txt.');
  }
  const project = await ResearchProject.findOne({ _id: projectId, clientId, deletedAt: null });
  if (!project) throw fail('Research project not found.', 404, 'PROJECT_NOT_FOUND');

  let datasetLoadError = null;
  const [docs, frontier, agentSessions, dataset] = await Promise.all([
    CollectedDocument.find({ projectId: project._id }).sort({ createdAt: 1 }).lean(),
    CrawlFrontierItem.find({ projectId: project._id, isRobotsFile: { $ne: true } }).sort({ depth: 1, createdAt: 1 }).lean(),
    includeAiAnalysis ? AgentSession.find({ projectId: project._id, clientId }).sort({ updatedAt: -1 }).limit(3).lean() : [],
    buildClientResearchDataset({ projectId: project._id, clientId, includeClientMonitors: true, limit: 100 }).catch((err) => {
      datasetLoadError = err?.message || 'Unable to load unified monitor and task telemetry dataset.';
      return null;
    }),
  ]);

  const latestAiSummary = includeAiAnalysis ? extractLatestAiStructured(agentSessions) : null;
  const report = buildTenSectionReport({ project, docs, frontier, latestAiSummary, dataset, datasetLoadError });
  let targetDoc = null;
  if (documentId) {
    targetDoc = docs.find(d => String(d._id) === String(documentId));
    if (!targetDoc) throw fail('Requested document not found in project.', 404, 'DOCUMENT_NOT_FOUND');
  }

  const baseName = safeFilenameBase(project.title);
  let bytes;
  let contentType;
  let ext;
  let resolvedVariant = variant || 'default';

  if (format === 'json') {
    ext = 'json';
    contentType = 'application/json; charset=utf-8';
    const payload = {
      schemaVersion: EXPORT_JSON_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      project: {
        id: String(project._id),
        title: project.title,
        objective: project.objective,
        startUrl: project.startUrl,
        seedDomain: project.seedDomain,
        allowedDomains: project.allowedDomains,
        collectionMode: project.collectionMode,
        maxPages: project.maxPages,
        crawlDepth: project.crawlDepth,
        targetRegion: project.targetRegion,
        maxCreditBudget: project.maxCreditBudget,
        spentCredits: project.spentCredits,
        stats: project.stats,
        createdAt: project.createdAt,
        lastCollectionAt: project.lastCollectionAt,
      },
      aiAnalysis: latestAiSummary,
      tenSectionReport: report,
      twelveSectionReport: report.twelveSectionReport,
      serviceSpecificResults: report.serviceSpecificResults || {},
      historicalTrends: report.historicalTrends || [],
      products: Array.isArray(dataset?.products) ? dataset.products : [],
      uptimeSummaries: Array.isArray(dataset?.uptimeSummaries) ? dataset.uptimeSummaries : [],
      performanceSummaries: Array.isArray(dataset?.performanceSummaries) ? dataset.performanceSummaries : [],
      accessibilityAudits: Array.isArray(dataset?.accessibilityAudits) ? dataset.accessibilityAudits : [],
      localizationAudits: Array.isArray(dataset?.localizationAudits) ? dataset.localizationAudits : [],
      warnings: datasetLoadError ? [datasetLoadError] : [],
      limitations: {
        robotsPolicyStatus: project.robotsPolicy?.status || 'unchecked',
        blockedOrFailedUrls: frontier
          .filter(f => ['failed', 'blocked', 'skipped'].includes(f.status))
          .map(f => ({ url: f.url, status: f.status, reason: f.failureReason || f.skipReason || '' })),
      },
      documents: docs.map((d, idx) => ({
        referenceId: `doc-${idx + 1}`,
        id: String(d._id),
        sourceUrl: d.sourceUrl,
        finalUrl: d.finalUrl,
        canonicalUrl: d.canonicalUrl,
        domain: d.domain,
        documentType: d.documentType,
        contentType: d.contentType,
        httpStatus: d.httpStatus,
        responseSizeBytes: d.responseSizeBytes,
        contentSha256: d.contentSha256,
        collectionTimestamp: d.executedAt,
        collectionStatus: d.extractionStatus,
        extractionNote: d.extractionNote,
        metadata: {
          title: d.title,
          description: d.description,
          author: d.author,
          publishedAt: d.publishedAt,
          siteName: d.siteName,
          language: d.language,
          pageCount: d.pageCount,
          wordCount: d.wordCount,
        },
        headings: d.headings,
        paragraphs: d.paragraphs,
        links: d.links,
        tables: d.tables,
        images: d.images,
        extractedRecords: d.extractedRecords,
        provenance: {
          assignedNodeId: d.assignedNodeId ? String(d.assignedNodeId) : null,
          nodeExecutionStatus: d.nodeExecutionStatus,
          observedExitCountry: d.observedExitCountry,
          observedExitCountryCode: d.observedExitCountryCode,
          observedConnectionClass: d.observedConnectionClass || 'unknown',
          observedExternalVpn: Boolean(d.observedExternalVpn),
          collectionSource: d.collectionSource,
        },
      })),
    };
    bytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  } else if (format === 'csv') {
    ext = 'csv';
    contentType = 'text/csv; charset=utf-8';
    const res = buildDocumentCsv({
      project,
      docs,
      frontier,
      products: Array.isArray(dataset?.products) ? dataset.products : [],
      variant: resolvedVariant === 'default' ? 'auto' : resolvedVariant,
    });
    resolvedVariant = res.resolvedVariant;
    bytes = Buffer.from(`\uFEFF${res.csv}`, 'utf8');
  } else if (format === 'pdf') {
    ext = 'pdf';
    contentType = 'application/pdf';
    bytes = await renderPdfBuffer({ project, docs, frontier, latestAiSummary, report });
  } else if (format === 'html') {
    ext = 'html';
    contentType = 'text/html; charset=utf-8';
    if (resolvedVariant === 'original' && targetDoc) {
      if (!targetDoc.rawStorageKey) throw fail('Original raw HTML was not retained for this document.', 404, 'RAW_NOT_AVAILABLE');
      const rawBytes = await getIntelligenceObjectStore().get(targetDoc.rawStorageKey);
      bytes = Buffer.from(sanitizeOriginalHtmlSnapshot(rawBytes.toString('utf8')), 'utf8');
    } else if (resolvedVariant === 'reader' && targetDoc) {
      const htmlStr = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(targetDoc.title)}</title>
<style>body{font-family:Georgia,serif;max-width:780px;margin:40px auto;padding:0 20px;line-height:1.7;color:#111827}
h1,h2,h3,h4{font-family:system-ui,sans-serif;color:#0f172a}.tbl-wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:16px 0}
th,td{border:1px solid #cbd5e1;padding:8px 10px;text-align:left;font-size:14px;word-break:break-word}blockquote{border-left:4px solid #06b6d4;padding-left:14px;color:#475569}
figure{margin:16px 0}img{max-width:100%;height:auto;border-radius:8px}figcaption{font-size:12px;color:#475569;margin-top:4px}
pre{background:#f1f5f9;padding:12px;border-radius:8px;overflow:auto}.meta{color:#475569;font-size:13px;border-bottom:1px solid #e2e8f0;padding-bottom:12px;margin-bottom:24px;word-break:break-all}</style>
</head><body><h1>${escapeHtml(targetDoc.title)}</h1><div class="meta">Source: <a href="${escapeHtml(targetDoc.finalUrl)}">${escapeHtml(targetDoc.finalUrl)}</a> · Captured: ${escapeHtml(new Date(targetDoc.executedAt).toISOString())} · Exit: ${escapeHtml(targetDoc.observedExitCountry)}</div>${renderBlocksToHtml(targetDoc)}</body></html>`;
      bytes = Buffer.from(htmlStr, 'utf8');
    } else {
      resolvedVariant = 'index';
      const sm = report.scopeAndMethodology;
      const htmlCols = report.comparisonTable?.headers?.length
        ? report.comparisonTable.headers
        : (report.comparisonTable?.columns?.length ? report.comparisonTable.columns : []);
      const tableHtml = htmlCols.length && report.comparisonTable?.rows?.length
        ? `<div class="tbl-wrap"><table><thead><tr>${htmlCols.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${report.comparisonTable.rows.slice(0, 25).map(r => `<tr>${r.map(c => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : '<p>No comparison matrix rows available.</p>';
      const chartsHtml = report.charts.slice(0, 3).map((ch) => {
        const items = Array.isArray(ch.items) ? ch.items : [];
        const maxVal = Math.max(1, ...items.map(i => Number(i.value) || 0));
        return `<div><h4>${escapeHtml(ch.title || 'Chart')}${ch.unit ? ` (${escapeHtml(ch.unit)})` : ''}</h4>${items.slice(0, 10).map((it) => {
          const pct = Math.max(4, Math.min(100, Math.round(((Number(it.value) || 0) / maxVal) * 100)));
          return `<div class="bar-row"><span class="bar-lbl">${escapeHtml(it.label)}</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div><span class="bar-val">${escapeHtml(it.value)}</span></div>`;
        }).join('')}</div>`;
      }).join('');
      const aiBlock = `<section id="executive-summary"><h2>1. Executive Summary</h2><p>${escapeHtml(report.executiveSummary)}</p></section>
<section id="objective"><h2>2. Research Objective</h2><p>${escapeHtml(report.researchObjective)}</p></section>
<section id="scope"><h2>3. Scope &amp; Methodology</h2><ul>
<li>Starting URL: <a href="${escapeHtml(sm.startUrl)}">${escapeHtml(sm.startUrl)}</a></li>
<li>Requested Region: ${escapeHtml(sm.targetRegion)} · Verified Regions: ${escapeHtml((sm.exitRegionsObserved || []).join(', ') || sm.targetRegion)}${sm.connectionClassesObserved?.length ? ` · Connection: ${escapeHtml(sm.connectionClassesObserved.join(', '))}` : ''} · Documents: ${sm.documentsCollected} · Links: ${sm.linksDiscovered}</li>
<li>Services Used: ${escapeHtml((sm.servicesUsed || []).join(', ') || 'PUBLIC_DATA_FETCH')}</li>
<li>Analysis Engine: ${escapeHtml(sm.analysisMode)} (${escapeHtml(sm.analysisModel)}) — 0 Android node credits charged</li>
</ul></section>
<section id="ai-analysis"><h2>4. Important Findings — AI Analysis &amp; Synthesis (${escapeHtml(sm.analysisMode)})</h2>
${report.findings.facts.length ? `<h3>Collected Facts (With Citations)</h3><ul>${report.findings.facts.slice(0, 14).map(f => `<li>${escapeHtml(f.statement)} — <a href="${escapeHtml(f.citationUrl)}">${escapeHtml(f.pageTitle || f.citationUrl)}</a></li>`).join('')}</ul>` : '<p>No synthesized facts stored yet.</p>'}
${report.findings.interpretations.length ? `<h3>Interpretations</h3><ul>${report.findings.interpretations.map(i => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : ''}
</section>
<section id="comparison"><h2>5. Comparison Tables</h2>${tableHtml}</section>
<section id="service-results"><h2>5b. Service-Specific Results</h2>
${(() => {
  const ssr = report.serviceSpecificResults || {};
  const blocks = [];
  if (ssr.regionalUptime?.length) blocks.push(`<h3>Regional Uptime (${ssr.regionalUptime.length})</h3><ul>${ssr.regionalUptime.map(u => `<li>${escapeHtml(u.targetUrl)} [${escapeHtml((u.regions || []).join(', '))}]: uptime ${escapeHtml(u.uptimePercentage ?? 'n/a')}%, avg latency ${escapeHtml(u.avgLatencyMs ?? 'n/a')} ms, failed runs ${escapeHtml(u.failedRuns ?? 0)}</li>`).join('')}</ul>`);
  if (ssr.sslCertificates?.length) blocks.push(`<h3>SSL Certificate Intelligence (${ssr.sslCertificates.length})</h3><ul>${ssr.sslCertificates.map(s => `<li><strong>${escapeHtml(s.hostname)}</strong>: status=${escapeHtml(s.status || 'pending')}, daysRemaining=${escapeHtml(s.daysRemaining ?? 'n/a')}, issuer=${escapeHtml(s.issuer || 'n/a')} <em>(${escapeHtml(s.caveat)})</em></li>`).join('')}</ul>`);
  if (ssr.contentChange?.length) blocks.push(`<h3>Content Change Monitors (${ssr.contentChange.length})</h3><ul>${ssr.contentChange.map(c => `<li>${escapeHtml(c.sourceUrl)}: ${escapeHtml(c.completedRuns <= 1 ? 'Baseline created' : (c.changeStatus || 'monitored'))} (${escapeHtml(c.totalChanges ?? 0)} changes)</li>`).join('')}</ul>`);
  if (ssr.ecommerce?.length) blocks.push(`<h3>E-commerce Products (${ssr.ecommerce.length})</h3><ul>${ssr.ecommerce.map(e => `<li><strong>${escapeHtml(e.productName)}</strong>: ${escapeHtml(e.price || 'N/A')} · ${escapeHtml(e.availability)}</li>`).join('')}</ul>`);
  return blocks.length ? blocks.join('') : `<p>Public Data Intelligence documents collected: ${docs.length}.</p>`;
})()}
</section>
<section id="metrics-charts"><h2>6. Charts &amp; Quantitative Metrics</h2><ul>${report.numericMetrics.map(m => `<li><strong>${escapeHtml(m.label)}:</strong> ${escapeHtml(m.value)}</li>`).join('')}</ul>${chartsHtml}</section>
<section id="evidence"><h2>7. Evidence &amp; Source References</h2><ul>${report.evidenceReferences.slice(0, 30).map(e => `<li><code>${escapeHtml(e.evidenceId)}</code> <a href="${escapeHtml(e.url)}">${escapeHtml(e.title)}</a> (${escapeHtml(e.method)}, quality: ${escapeHtml(e.quality)})</li>`).join('')}</ul></section>
<section id="limitations"><h2>8. Risks &amp; Collection Limitations</h2>${report.risksAndLimitations.length ? `<ul>${report.risksAndLimitations.slice(0, 20).map(r => `<li>${escapeHtml(r)}</li>`).join('')}</ul>` : '<p>No major risks or blocked pages recorded.</p>'}</section>
<section id="recommendations"><h2>9. Recommendations</h2><ul>${report.recommendations.map(r => `<li>${escapeHtml(r)}</li>`).join('')}</ul></section>
<section id="timestamps"><h2>10. Collection Timestamps</h2><ul>${report.timestamps.slice(0, 25).map(t => `<li><strong>${escapeHtml(t.label)}:</strong> ${escapeHtml(t.timestamp)}</li>`).join('')}</ul></section>
<section id="opportunities-comparisons"><h2>11. Opportunities &amp; Historical Comparisons</h2>${(report.opportunities?.length || report.historicalChanges?.length) ? `<ul>${(report.opportunities || []).map(o => `<li><strong>Opportunity:</strong> ${escapeHtml(o)}</li>`).join('')}${(report.historicalChanges || []).map(c => `<li><strong>Historical Delta:</strong> ${escapeHtml(c.url)} (${escapeHtml(c.previousHash.slice(0, 8))} &rarr; ${escapeHtml(c.latestHash.slice(0, 8))})</li>`).join('')}</ul>` : '<p>No historical deltas or promotional opportunities recorded yet.</p>'}</section>
<section id="verified-observations-analysis"><h2>12. Verified Observations &amp; Methodology Verification</h2><p>Verified observations cataloged: <strong>${(report.twelveSectionReport?.verifiedObservations || []).length}</strong>. Analysis ran via <code>${escapeHtml(sm.analysisMode)}</code> (${escapeHtml(sm.analysisModel)}) with zero node credits deducted.</p></section>`;
      const navItems = docs.map((d, i) => `<li><a href="#doc-${i + 1}">${escapeHtml(d.title || d.finalUrl)}</a> <span>(${escapeHtml(d.documentType)})</span></li>`).join('');
      const sections = docs.map((d, i) => `<section id="doc-${i + 1}"><h2>[${i + 1}] ${escapeHtml(d.title || d.finalUrl)}</h2>
<p class="meta">Source: <a href="${escapeHtml(d.finalUrl)}">${escapeHtml(d.finalUrl)}</a> · Type: ${escapeHtml(d.documentType)} · Exit: ${escapeHtml(d.observedExitCountry)} · Captured: ${escapeHtml(new Date(d.executedAt).toISOString())}</p>
${d.extractionNote ? `<p class="note">${escapeHtml(d.extractionNote)}</p>` : ''}
${renderBlocksToHtml(d)}</section>`).join('<hr/>');
      const fullHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(project.title)} — NetShare Intelligence Report</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;margin:0;color:#0f172a;background:#f8fafc}
.wrap{max-width:1100px;margin:0 auto;padding:32px 24px}.nav{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:20px;margin-bottom:28px}
section{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px;margin-bottom:24px}.tbl-wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin:16px 0}th,td{border:1px solid #cbd5e1;padding:8px;text-align:left;font-size:14px;word-break:break-word}
th{background:#f1f5f9}.bar-row{display:flex;align-items:center;gap:12px;margin:6px 0;font-size:13px}.bar-lbl{width:200px;flex-shrink:0}.bar-track{flex:1;height:10px;background:#e2e8f0;border-radius:999px;overflow:hidden}.bar-fill{height:100%;background:#0284c7}.bar-val{width:80px;text-align:right;font-weight:600}
figure{margin:16px 0}img{max-width:100%;height:auto;border-radius:8px}figcaption{font-size:12px;color:#475569}
.meta{color:#475569;font-size:13px;word-break:break-all}.note{background:#fef3c7;border:1px solid #f59e0b;padding:10px;border-radius:8px;font-size:13px}
pre{background:#f1f5f9;padding:12px;border-radius:8px;overflow:auto}</style></head>
<body><div class="wrap"><h1>${escapeHtml(project.title)}</h1><p>${escapeHtml(project.objective)}</p>
${aiBlock}<div class="nav"><h3>Collection Index (${docs.length} documents)</h3><ol>${navItems}</ol></div>${sections}</div></body></html>`;
      bytes = Buffer.from(fullHtml, 'utf8');
    }
  } else if (format === 'markdown') {
    ext = 'md';
    contentType = 'text/markdown; charset=utf-8';
    const sm = report.scopeAndMethodology;
    const mdCols = report.comparisonTable?.headers?.length
      ? report.comparisonTable.headers
      : (report.comparisonTable?.columns?.length ? report.comparisonTable.columns : []);
    const compTableMd = mdCols.length && report.comparisonTable?.rows?.length
      ? [
          `| ${mdCols.join(' | ')} |`,
          `| ${mdCols.map(() => '---').join(' | ')} |`,
          ...report.comparisonTable.rows.slice(0, 25).map(r => `| ${r.map(c => String(c ?? '—').replace(/\|/g, '\\|')).join(' | ')} |`),
        ]
      : ['_No comparison rows recorded._'];
    const md = [
      `# ${project.title}`,
      ``,
      `## 1. Executive Summary`,
      report.executiveSummary,
      ``,
      `## 2. Research Objective`,
      report.researchObjective,
      ``,
      `## 3. Scope & Methodology`,
      `- **Starting URL**: ${sm.startUrl}`,
      `- **Target Region**: ${sm.targetRegion}`,
      `- **Documents Collected**: ${sm.documentsCollected} (${sm.linksDiscovered} discovered links)`,
      `- **Analysis Mode**: ${sm.analysisMode} (\`${sm.analysisModel}\`) · Node Credits Charged for Analysis: 0`,
      ``,
      `## 4. Important Findings — AI Analysis & Synthesis`,
      ...(report.findings.facts.length
        ? report.findings.facts.slice(0, 14).map(f => `- ${f.statement} ([${f.pageTitle || 'Source'}](${f.citationUrl}))`)
        : ['- No synthesized facts yet.']),
      ...report.findings.interpretations.map(i => `- **Interpretation**: ${i}`),
      ``,
      `## 5. Comparison Tables`,
      ...compTableMd,
      ``,
      `## 5b. Service-Specific Results`,
      ...(report.serviceSpecificResults?.regionalUptime || []).map(u => `- **Uptime** ${u.targetUrl}: ${u.uptimePercentage ?? 'n/a'}% uptime, avg ${u.avgLatencyMs ?? 'n/a'}ms (${(u.regions || []).join(', ')})`),
      ...(report.serviceSpecificResults?.sslCertificates || []).map(s => `- **SSL** ${s.hostname}: ${s.status || 'pending'}, expires in ${s.daysRemaining ?? 'n/a'}d, issuer ${s.issuer || 'n/a'}`),
      ...(report.serviceSpecificResults?.contentChange || []).map(c => `- **Content Change** ${c.sourceUrl}: ${c.completedRuns <= 1 ? 'Baseline created' : (c.changeStatus || 'monitored')} (${c.totalChanges ?? 0} changes)`),
      ...(report.serviceSpecificResults?.ecommerce || []).map(e => `- **Product** ${e.productName}: ${e.price || 'N/A'} (${e.availability})`),
      ...(!report.serviceSpecificResults?.regionalUptime?.length && !report.serviceSpecificResults?.sslCertificates?.length && !report.serviceSpecificResults?.contentChange?.length && !report.serviceSpecificResults?.ecommerce?.length
        ? [`- Public Data Fetch collected ${docs.length} document(s).`]
        : []),
      ``,
      `## 6. Charts & Quantitative Metrics`,
      ...report.numericMetrics.map(m => `- **${m.label}**: ${m.value}`),
      ``,
      `## 7. Evidence & Source References`,
      ...report.evidenceReferences.slice(0, 30).map(e => `- \`${e.evidenceId}\` [${e.title}](${e.url}) (${e.method}, quality: ${e.quality})`),
      ``,
      `## 8. Risks & Collection Limitations`,
      ...(report.risksAndLimitations.length ? report.risksAndLimitations.slice(0, 20).map(r => `- ${r}`) : ['- No blocked or failed links reported.']),
      ``,
      `## 9. Recommendations`,
      ...report.recommendations.map(r => `- ${r}`),
      ``,
      `## 10. Collection Timestamps`,
      ...report.timestamps.slice(0, 25).map(t => `- **${t.label}**: ${t.timestamp}`),
      ``,
      `## 11. Opportunities & Historical Comparisons`,
      ...(report.opportunities?.length ? report.opportunities.map(o => `- **Opportunity**: ${o}`) : []),
      ...(report.historicalChanges?.length ? report.historicalChanges.map(c => `- **Historical Delta**: ${c.url} (\`${c.previousHash.slice(0, 8)}\` -> \`${c.latestHash.slice(0, 8)}\`)`) : []),
      ...(!report.opportunities?.length && !report.historicalChanges?.length ? ['- No historical deltas or opportunities recorded yet.'] : []),
      ``,
      `## 12. Verified Observations & Analysis Summary`,
      `- **Verified Observations**: ${(report.twelveSectionReport?.verifiedObservations || []).length}`,
      `- **Collection Mode**: ${sm.collectionMode} | **Analysis Credits**: 0`,
      ``,
      ...docs.flatMap((d, idx) => [
        `---`,
        `## [${idx + 1}] ${d.title || d.finalUrl}`,
        `- Source: ${d.finalUrl || d.sourceUrl}`,
        `- Type: \`${d.documentType}\` | HTTP ${d.httpStatus} | Exit: ${d.observedExitCountry} | Collected: ${new Date(d.executedAt).toISOString()}`,
        d.extractionNote ? `> Note: ${d.extractionNote}` : '',
        ...(d.extractedRecords?.length ? ['', '### Extracted Records', ...d.extractedRecords.slice(0, 20).map(r => `- **${r.name || r.title || r.Model || 'Item'}**: ${[r.price != null ? `${r.currency ? `${r.currency} ` : ''}${r.price}` : null, r.availability].filter(Boolean).join(' · ')} (${r.url || d.finalUrl})`)] : []),
        ...(d.images?.length ? ['', `### Images (${d.images.length})`, ...d.images.slice(0, 8).map(im => `- ![${im.alt || 'image'}](${im.src})`)] : []),
        ...(d.tables || []).slice(0, 5).flatMap(t => {
          const hdrs = t.headers?.length ? t.headers : (t.rows?.[0]?.map((_, i) => `Col ${i + 1}`) || []);
          if (!hdrs.length) return [];
          return [
            '',
            `| ${hdrs.join(' | ')} |`,
            `| ${hdrs.map(() => '---').join(' | ')} |`,
            ...(t.rows || []).slice(0, 30).map(r => `| ${r.map(c => String(c || '').replace(/\|/g, '\\|')).join(' | ')} |`),
          ];
        }),
        '',
        String(d.plainText || '').slice(0, 12000),
        '',
      ]),
    ].filter(line => line !== null).join('\n');
    bytes = Buffer.from(md, 'utf8');
  } else {
    ext = 'txt';
    contentType = 'text/plain; charset=utf-8';
    const sm = report.scopeAndMethodology;
    const txt = [
      `${project.title}`,
      `${'='.repeat(Math.min(80, project.title.length))}`,
      `1. EXECUTIVE SUMMARY: ${report.executiveSummary}`,
      `2. RESEARCH OBJECTIVE: ${report.researchObjective}`,
      `3. SCOPE & METHODOLOGY: Start ${sm.startUrl} | Region ${sm.targetRegion} | Collected ${sm.documentsCollected} docs | Analysis Node Credits: 0`,
      `4. IMPORTANT FINDINGS:`,
      ...report.findings.facts.slice(0, 14).map(f => `  * ${f.statement} [${f.citationUrl}]`),
      ...report.findings.interpretations.map(i => `  Interpretation: ${i}`),
      `5. COMPARISON ROWS: ${(report.comparisonTable?.rows || []).length} row(s)`,
      ...(report.comparisonTable?.rows || []).slice(0, 20).map(r => `  - ${r.join(' | ')}`),
      `6. QUANTITATIVE METRICS: ${report.numericMetrics.map(m => `${m.label}=${m.value}`).join(', ')}`,
      `7. EVIDENCE REFERENCES: ${report.evidenceReferences.length} item(s)`,
      `8. RISKS & LIMITATIONS: ${report.risksAndLimitations.slice(0, 10).join(' ; ') || 'None'}`,
      `9. RECOMMENDATIONS:`,
      ...report.recommendations.map(r => `  - ${r}`),
      `10. GENERATED AT: ${report.generatedAt}`,
      `11. OPPORTUNITIES & HISTORICAL CHANGES: ${(report.opportunities || []).length} opportunity note(s), ${(report.historicalChanges || []).length} historical delta(s)`,
      `12. VERIFIED OBSERVATIONS: ${(report.twelveSectionReport?.verifiedObservations || []).length} item(s) | Analysis Node Credits: 0`,
      '',
      ...docs.flatMap((d, idx) => [
        `------------------------------------------------------------`,
        `[${idx + 1}] ${d.title || d.finalUrl}`,
        `URL: ${d.finalUrl || d.sourceUrl}`,
        `Type: ${d.documentType} | Status: HTTP ${d.httpStatus} | Exit: ${d.observedExitCountry} | Captured: ${new Date(d.executedAt).toISOString()}`,
        ...(d.extractedRecords?.length ? ['', 'Extracted Records:', ...d.extractedRecords.slice(0, 20).map(r => `  - ${r.name || r.title || r.Model || 'Item'}: ${[r.price != null ? `${r.currency ? `${r.currency} ` : ''}${r.price}` : null, r.availability].filter(Boolean).join(' | ')}`)] : []),
        ...(d.images?.length ? ['', `Images (${d.images.length}):`, ...d.images.slice(0, 8).map(im => `  - ${im.alt || 'Image'}: ${im.src}`)] : []),
        '',
        String(d.plainText || '').slice(0, 12000),
        '',
      ]),
    ].join('\n');
    bytes = Buffer.from(txt, 'utf8');
  }

  if (bytes.length > EXPORT_MAX_BYTES) {
    throw fail(`Generated export exceeds maximum ${EXPORT_MAX_BYTES} byte limit.`, 413, 'EXPORT_TOO_LARGE');
  }

  const exportId = crypto.randomBytes(16).toString('hex');
  const filename = `${baseName}-${resolvedVariant}.${ext}`;
  const storageKey = `exports/${project._id}/${exportId}.${ext}`;
  const stored = await getIntelligenceObjectStore().put(storageKey, bytes, {
    projectId: String(project._id),
    format,
    variant: resolvedVariant,
  });

  const artifact = await ExportArtifact.create({
    exportId,
    projectId: project._id,
    clientId,
    documentId: targetDoc?._id || null,
    format,
    variant: resolvedVariant,
    filename,
    contentType,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    storageKey: stored.key,
    storageProvider: stored.storageProvider,
    includeAiAnalysis: Boolean(includeAiAnalysis),
    documentCount: docs.length,
  });

  await ResearchProject.updateOne({ _id: project._id }, { $inc: { 'stats.reportsGenerated': 1 } });
  return artifact;
};

export const readExportArtifactBytes = async ({ exportId, userId, isAdmin = false }) => {
  const artifact = await ExportArtifact.findOne({ exportId });
  if (!artifact) throw fail('Export artifact not found.', 404, 'EXPORT_NOT_FOUND');
  if (!isAdmin && String(artifact.clientId) !== String(userId)) {
    throw fail('You are not authorized to download this export.', 403, 'FORBIDDEN');
  }
  if (artifact.expiresAt && artifact.expiresAt <= new Date()) {
    throw fail('Export artifact has expired.', 410, 'EXPORT_EXPIRED');
  }
  const bytes = await getIntelligenceObjectStore().get(artifact.storageKey);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== artifact.sizeBytes || sha !== artifact.sha256) {
    throw fail('Export artifact integrity check failed.', 500, 'INTEGRITY_ERROR');
  }
  return { artifact, bytes };
};

export const generateUniversalAgentSessionExport = async ({
  sessionId,
  clientId,
  format = 'pdf',
  includeAiAnalysis = true,
}) => {
  const normalizedFormat = format === 'md' ? 'markdown' : String(format || 'pdf').toLowerCase();
  if (!['pdf', 'html', 'json', 'csv', 'markdown', 'txt'].includes(normalizedFormat)) {
    throw fail('Unsupported export format. Allowed: pdf, html, json, csv, markdown, txt.');
  }
  const session = await AgentSession.findOne({ _id: sessionId, clientId }).lean();
  if (!session) throw fail('Agent conversation session not found.', 404, 'SESSION_NOT_FOUND');

  const importedIds = [
    ...(session.projectId ? [session.projectId] : []),
    ...((Array.isArray(session.importedProjectIds) ? session.importedProjectIds : [])),
  ];
  const uniqueIds = [...new Set(importedIds.map(String))];
  const projects = uniqueIds.length
    ? await ResearchProject.find({ _id: { $in: uniqueIds }, clientId, deletedAt: null }).lean()
    : [];

  const projectIds = projects.map((p) => p._id);
  const [docs, frontier, dataset] = await Promise.all([
    projectIds.length ? CollectedDocument.find({ projectId: { $in: projectIds } }).sort({ createdAt: 1 }).limit(100).lean() : [],
    projectIds.length ? CrawlFrontierItem.find({ projectId: { $in: projectIds }, isRobotsFile: { $ne: true } }).sort({ depth: 1, createdAt: 1 }).limit(150).lean() : [],
    buildClientResearchDataset({
      projectId: projects.length === 1 ? projects[0]._id : null,
      projectIds: projects.length > 1 ? projectIds : undefined,
      clientId,
      includeClientMonitors: true,
      limit: 100,
    }).catch(() => null),
  ]);

  const wf = session.workflowConfig && typeof session.workflowConfig === 'object' ? session.workflowConfig : {};
  const syntheticProject = {
    _id: projects[0]?._id || session._id,
    title: session.title || (projects.length ? projects.map((p) => p.title).join(' vs ') : 'Universal AI Agent Intelligence Brief'),
    objective: session.objective || (projects.map((p) => p.objective).filter(Boolean).join(' | ')) || 'Cross-service distributed research synthesis.',
    startUrl: projects[0]?.startUrl || wf.targetUrls?.[0] || 'https://netshare.local/agent',
    seedDomain: projects[0]?.seedDomain || '',
    allowedDomains: projects.flatMap((p) => p.allowedDomains || []),
    collectionMode: projects[0]?.collectionMode || (wf.templateId || 'controlled'),
    maxPages: projects.reduce((sum, p) => sum + (p.maxPages || 0), 0),
    crawlDepth: projects[0]?.crawlDepth ?? 1,
    targetRegion: [...new Set([
      ...projects.map((p) => p.targetRegion).filter(Boolean),
      ...(Array.isArray(wf.targetRegions) ? wf.targetRegions : []),
    ])].join(', ') || 'Multi-Region',
    maxCreditBudget: wf.maxEstimatedCredits ?? projects.reduce((sum, p) => sum + (p.maxCreditBudget || 0), 0),
    spentCredits: projects.reduce((sum, p) => sum + (p.spentCredits || 0), 0),
    createdAt: session.createdAt,
    lastCollectionAt: projects.map((p) => p.lastCollectionAt).filter(Boolean).sort().pop() || session.updatedAt,
  };

  const latestAiSummary = includeAiAnalysis ? extractLatestAiStructured([session]) : null;
  const report = buildTenSectionReport({
    project: syntheticProject,
    docs,
    frontier,
    latestAiSummary,
    dataset,
  });

  const planSteps = Array.isArray(session.researchPlan) ? session.researchPlan : [];
  const invokedTools = [...new Set((session.toolInvocations || []).filter((t) => t.allowed !== false).map((t) => t.toolName))];
  const servicesUsed = [...new Set([
    ...(Array.isArray(wf.services) ? wf.services : []),
    ...invokedTools,
  ])];
  const lastAssistantMsg = [...(session.messages || [])].reverse().find((m) => m.role === 'assistant' && m.content);
  const unifiedSummary = {
    customerObjective: report.researchObjective,
    executiveConclusion: lastAssistantMsg?.content
      ? String(lastAssistantMsg.content).slice(0, 1200)
      : report.executiveSummary,
    servicesUsed,
    keyFindings: Array.isArray(report.keyFindings) ? report.keyFindings : [],
    comparisons: Array.isArray(report.comparisons) ? report.comparisons : [],
    evidence: Array.isArray(report.evidenceReferences) ? report.evidenceReferences : [],
    recommendedActions: Array.isArray(report.recommendations) ? report.recommendations : [],
    collectionConditions: {
      workflowTemplate: wf.templateLabel || wf.templateId || 'Custom / Conversational',
      regions: syntheticProject.targetRegion,
      targetUrls: wf.targetUrls || projects.map((p) => p.startUrl).filter(Boolean),
      runStatus: session.runStatus,
    },
    limitations: [
      ...(Array.isArray(report.risksAndLimitations) ? report.risksAndLimitations : []),
      ...(Array.isArray(wf.executionConstraints) ? wf.executionConstraints : []),
    ],
    actualExecutionCoverage: {
      plannedStepsTotal: planSteps.length,
      completedSteps: planSteps.filter((s) => s.status === 'completed').length,
      documentsCollected: docs.length,
      invokedToolsCount: invokedTools.length,
      maxEstimatedCredits: syntheticProject.maxCreditBudget || 0,
      spentCredits: syntheticProject.spentCredits || 0,
    },
  };

  const baseName = safeFilenameBase(syntheticProject.title);
  let bytes;
  let contentType;
  let ext;
  const resolvedVariant = 'session-report';

  if (normalizedFormat === 'json') {
    ext = 'json';
    contentType = 'application/json; charset=utf-8';
    bytes = Buffer.from(JSON.stringify({
      schemaVersion: EXPORT_JSON_SCHEMA_VERSION,
      generatedAt: report.generatedAt,
      sessionId: String(session._id),
      importedProjects: projects.map((p) => ({ id: String(p._id), title: p.title, startUrl: p.startUrl, objective: p.objective })),
      unifiedSummary,
      report,
      conversationMessages: (session.messages || []).map((m) => ({
        role: m.role,
        content: m.content,
        modelUsed: m.modelUsed || null,
        citations: m.citations || [],
        createdAt: m.createdAt || null,
      })),
    }, null, 2), 'utf8');
  } else if (normalizedFormat === 'csv') {
    ext = 'csv';
    contentType = 'text/csv; charset=utf-8';
    const res = buildDocumentCsv({
      project: syntheticProject,
      docs,
      frontier,
      products: Array.isArray(dataset?.products) ? dataset.products : [],
      variant: 'auto',
    });
    bytes = Buffer.from(`\uFEFF${res.csv}`, 'utf8');
  } else if (normalizedFormat === 'pdf') {
    ext = 'pdf';
    contentType = 'application/pdf';
    bytes = await renderPdfBuffer({ project: syntheticProject, docs, frontier, latestAiSummary, report });
  } else if (normalizedFormat === 'html') {
    ext = 'html';
    contentType = 'text/html; charset=utf-8';
    const msgsHtml = (session.messages || [])
      .map((m) => `<div style="margin:12px 0;padding:12px;border:1px solid #cbd5e1;border-radius:8px;"><strong>${escapeHtml(m.role.toUpperCase())}</strong><pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(m.content || '')}</pre></div>`)
      .join('');
    const findingsHtml = unifiedSummary.keyFindings.length
      ? `<ul>${unifiedSummary.keyFindings.slice(0, 15).map((f) => `<li><strong>${escapeHtml(f.title || f.topic || 'Finding')}:</strong> ${escapeHtml(f.summary || f.detail || JSON.stringify(f))}</li>`).join('')}</ul>`
      : '<p>No structured findings extracted yet.</p>';
    const fullHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(syntheticProject.title)}</title><style>body{font-family:system-ui,sans-serif;max-width:980px;margin:32px auto;padding:0 20px;color:#0f172a}section{margin-bottom:24px}.meta{color:#475569;font-size:13px}</style></head><body><h1>${escapeHtml(syntheticProject.title)}</h1><p class="meta">Regions: ${escapeHtml(unifiedSummary.collectionConditions.regions)} | Services: ${escapeHtml(servicesUsed.join(', ') || 'Conversation')} | Steps Completed: ${unifiedSummary.actualExecutionCoverage.completedSteps}/${unifiedSummary.actualExecutionCoverage.plannedStepsTotal}</p><section><h2>1. Customer Objective</h2><p>${escapeHtml(unifiedSummary.customerObjective)}</p></section><section><h2>2. Executive Conclusion</h2><pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(unifiedSummary.executiveConclusion)}</pre></section><section><h2>3. Key Findings</h2>${findingsHtml}</section><section><h2>4. Recommended Actions</h2><ul>${unifiedSummary.recommendedActions.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></section><section><h2>5. Limitations & Conditions</h2><ul>${unifiedSummary.limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('') || '<li>None recorded.</li>'}</ul></section><section><h2>6. Conversation Transcript</h2>${msgsHtml}</section></body></html>`;
    bytes = Buffer.from(fullHtml, 'utf8');
  } else {
    ext = normalizedFormat === 'markdown' ? 'md' : 'txt';
    contentType = normalizedFormat === 'markdown' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8';
    const md = [
      `# ${syntheticProject.title}`,
      ``,
      `## 1. Customer Objective`,
      unifiedSummary.customerObjective,
      ``,
      `## 2. Executive Conclusion`,
      unifiedSummary.executiveConclusion,
      ``,
      `## 3. Services Used`,
      servicesUsed.length ? servicesUsed.map((s) => `- ${s}`).join('\n') : '- AI Conversational Synthesis',
      ``,
      `## 4. Collection Conditions & Coverage`,
      `- Workflow: ${unifiedSummary.collectionConditions.workflowTemplate}`,
      `- Regions: ${unifiedSummary.collectionConditions.regions}`,
      `- Documents Collected: ${unifiedSummary.actualExecutionCoverage.documentsCollected}`,
      `- Steps Completed: ${unifiedSummary.actualExecutionCoverage.completedSteps}/${unifiedSummary.actualExecutionCoverage.plannedStepsTotal}`,
      ``,
      `## 5. Key Findings`,
      ...(unifiedSummary.keyFindings.length
        ? unifiedSummary.keyFindings.slice(0, 15).map((f) => `- **${f.title || f.topic || 'Finding'}:** ${f.summary || f.detail || ''}`)
        : ['- See conversation findings below.']),
      ``,
      `## 6. Recommended Actions`,
      ...(unifiedSummary.recommendedActions.length ? unifiedSummary.recommendedActions.map((r) => `- ${r}`) : ['- None recorded.']),
      ``,
      `## 7. Conversation Findings`,
      ...(session.messages || []).map((m) => `### ${m.role.toUpperCase()}\n${m.content || ''}\n`),
      ``,
      `## 8. Evidence Sources (${unifiedSummary.evidence.length})`,
      ...unifiedSummary.evidence.slice(0, 30).map((e) => `- ${e.title} (${e.url})`),
      ``,
      `## 9. Limitations`,
      ...(unifiedSummary.limitations.length ? unifiedSummary.limitations.map((l) => `- ${l}`) : ['- None recorded.']),
    ].join('\n');
    bytes = Buffer.from(md, 'utf8');
  }

  if (bytes.length > EXPORT_MAX_BYTES) {
    throw fail(`Generated export exceeds maximum ${EXPORT_MAX_BYTES} byte limit.`, 413, 'EXPORT_TOO_LARGE');
  }

  const exportId = crypto.randomBytes(16).toString('hex');
  const filename = `${baseName}-${resolvedVariant}.${ext}`;
  const storageKey = `exports/sessions/${session._id}/${exportId}.${ext}`;
  const stored = await getIntelligenceObjectStore().put(storageKey, bytes, {
    sessionId: String(session._id),
    format: normalizedFormat,
    variant: resolvedVariant,
  });

  return ExportArtifact.create({
    exportId,
    projectId: projects[0]?._id || null,
    sessionId: session._id,
    clientId,
    format: normalizedFormat,
    variant: resolvedVariant,
    filename,
    contentType,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    storageKey: stored.key,
    storageProvider: stored.storageProvider,
    includeAiAnalysis: Boolean(includeAiAnalysis),
    documentCount: docs.length,
  });
};
