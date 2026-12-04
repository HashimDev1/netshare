import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractText } from 'unpdf';
import config from '../config/env.js';
import ResearchProject from '../models/ResearchProject.js';
import CrawlFrontierItem from '../models/CrawlFrontierItem.js';
import CollectedDocument from '../models/CollectedDocument.js';
import ExportArtifact from '../models/ExportArtifact.js';
import {
  LocalPrivateObjectStore,
  configureIntelligenceObjectStore,
} from '../services/storageAdapterService.js';
import {
  EXPORT_JSON_SCHEMA_VERSION,
  csvSafeCell,
  generateProjectExport,
  readExportArtifactBytes,
  sanitizeOriginalHtmlSnapshot,
} from '../services/intelligenceExportService.js';

describe('Phase C — Multi-Format Export & Ownership Controls', () => {
  let tempDir;
  let ownerId;
  let attackerId;
  let project;
  let doc;

  beforeAll(async () => {
    await mongoose.connect(config.mongoUri);
    await CollectedDocument.syncIndexes();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'netshare-intel-export-'));
    configureIntelligenceObjectStore(new LocalPrivateObjectStore(tempDir));

    ownerId = new mongoose.Types.ObjectId();
    attackerId = new mongoose.Types.ObjectId();

    const suffix = Date.now();
    project = await ResearchProject.create({
      clientId: ownerId,
      title: 'Pakistan Smartphone Export Audit',
      objective: 'Collect smartphone pricing and verify structured exports.',
      startUrl: `https://export-test-${suffix}.example.com`,
      canonicalStartUrl: `https://export-test-${suffix}.example.com/`,
      seedDomain: `export-test-${suffix}.example.com`,
      allowedDomains: [`export-test-${suffix}.example.com`],
      targetRegion: 'Pakistan',
      collectionMode: 'controlled',
      maxPages: 5,
      crawlDepth: 1,
      maxCreditBudget: 100,
      spentCredits: 16,
      status: 'completed',
    });

    const store = new LocalPrivateObjectStore(tempDir);
    const rawHtml = '<html><body><script>alert(1)</script><h1 onclick="evil()">Official Catalog</h1><a href="javascript:alert(2)">Bad</a><p>Galaxy A55 - PKR 139,999</p></body></html>';
    const rawSaved = await store.put(`raw/${project._id}/raw.html`, Buffer.from(rawHtml, 'utf8'));

    const item = await CrawlFrontierItem.create({
      projectId: project._id,
      clientId: ownerId,
      url: `https://export-test-${suffix}.example.com/phones`,
      canonicalUrl: `https://export-test-${suffix}.example.com/phones`,
      domain: `export-test-${suffix}.example.com`,
      title: 'Official Catalog',
      category: 'product',
      depth: 0,
      selected: true,
      status: 'collected',
      creditCost: 8,
      httpStatus: 200,
    });

    doc = await CollectedDocument.create({
      projectId: project._id,
      clientId: ownerId,
      frontierItemId: item._id,
      sourceUrl: item.url,
      finalUrl: item.url,
      canonicalUrl: item.canonicalUrl,
      domain: item.domain,
      documentType: 'html',
      contentType: 'text/html',
      httpStatus: 200,
      responseSizeBytes: rawHtml.length,
      rawStorageKey: rawSaved.key,
      title: 'Official Catalog',
      author: 'Market Research',
      headings: [{ level: 'h1', text: 'Official Catalog', anchorId: 'official-catalog' }],
      paragraphs: [{ headingRef: 'Official Catalog', text: 'Galaxy A55 - PKR 139,999 · £51.77' }],
      blocks: [
        { id: 'b-1', type: 'h1', anchorId: 'official-catalog', text: 'Official Catalog' },
        { id: 'b-2', type: 'p', text: 'Galaxy A55 - PKR 139,999 · £51.77' },
        { id: 'b-3', type: 'image', src: 'https://cdn.example.com/galaxy-a55.jpg', alt: 'Galaxy A55', caption: 'Front view' },
      ],
      images: [{ src: 'https://cdn.example.com/galaxy-a55.jpg', alt: 'Galaxy A55', caption: 'Front view' }],
      tables: [{ caption: 'Prices', headers: ['Model', 'Price'], rows: [['Galaxy A55', 'PKR 139,999']] }],
      extractedRecords: [{ name: '=cmd|calc', price: '139999', currency: 'PKR' }],
      plainText: 'Official Catalog\nGalaxy A55 - PKR 139,999',
      wordCount: 6,
      observedExitCountry: 'Pakistan',
      observedExitCountryCode: 'PK',
      collectionSource: 'PUBLIC_DATA_FETCH',
      executedAt: new Date(),
    });
  });

  afterAll(async () => {
    if (project?._id) {
      await ExportArtifact.deleteMany({ projectId: project._id });
      await CollectedDocument.deleteMany({ projectId: project._id });
      await CrawlFrontierItem.deleteMany({ projectId: project._id });
      await ResearchProject.deleteOne({ _id: project._id });
    }
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await mongoose.disconnect();
  });

  it('generates real multi-section PDF, HTML (original sanitized / reader / index), versioned JSON, formula-safe CSV, Markdown, and TXT exports with strict ownership enforcement', async () => {
    // 1. PDF
    const pdfArt = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'pdf' });
    const pdfLoaded = await readExportArtifactBytes({ exportId: pdfArt.exportId, userId: ownerId });
    expect(pdfLoaded.bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const parsedPdf = await extractText(new Uint8Array(pdfLoaded.bytes), { mergePages: true });
    expect(parsedPdf.text).toContain('Pakistan Smartphone Export Audit');
    expect(parsedPdf.text).toContain('PKR 139,999');
    expect(parsedPdf.text).toContain('Page 1 of');

    // 2. HTML (index + reader + sanitized original)
    const htmlOrig = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'html', variant: 'original', documentId: doc._id });
    const origBytes = (await readExportArtifactBytes({ exportId: htmlOrig.exportId, userId: ownerId })).bytes.toString('utf8');
    expect(origBytes).not.toContain('<script');
    expect(origBytes).not.toContain('onclick=');
    expect(origBytes).not.toContain('javascript:');

    const sanitized = sanitizeOriginalHtmlSnapshot('<base href="https://evil.com"><svg onload="x()"></svg><a href=javascript:alert(1)>x</a><div onload="bad()"><script>x()</script><p>Safe</p></div>');
    expect(sanitized).toBe('<a href="#">x</a><div><p>Safe</p></div>');

    const htmlIdx = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'html', variant: 'index' });
    const idxStr = (await readExportArtifactBytes({ exportId: htmlIdx.exportId, userId: ownerId })).bytes.toString('utf8');
    expect(idxStr).toContain('Collection Index (1 documents)');
    expect(idxStr).toContain('Official Catalog');
    expect(idxStr).toContain('https://cdn.example.com/galaxy-a55.jpg');

    // 3. JSON Schema
    const jsonArt = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'json' });
    const jsonParsed = JSON.parse((await readExportArtifactBytes({ exportId: jsonArt.exportId, userId: ownerId })).bytes.toString('utf8'));
    expect(jsonParsed.schemaVersion).toBe(EXPORT_JSON_SCHEMA_VERSION);
    expect(jsonParsed.documents[0].provenance.observedExitCountry).toBe('Pakistan');

    // 4. CSV + UTF-8 BOM + whitespace formula injection prevention
    expect(csvSafeCell('=SUM(A1:A2)')).toBe('"\'=SUM(A1:A2)"');
    expect(csvSafeCell(' =SUM(A1:A2)')).toBe('"\' =SUM(A1:A2)"');
    const csvArt = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'csv', variant: 'records' });
    const csvBuf = (await readExportArtifactBytes({ exportId: csvArt.exportId, userId: ownerId })).bytes;
    expect(csvBuf.subarray(0, 3).equals(Buffer.from([0xEF, 0xBB, 0xBF]))).toBe(true);
    const csvStr = csvBuf.toString('utf8');
    expect(csvStr).toContain('"\'=cmd|calc"');
    expect(csvStr).toContain('139999');

    // 5. Markdown & TXT
    const mdArt = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'markdown' });
    const mdStr = (await readExportArtifactBytes({ exportId: mdArt.exportId, userId: ownerId })).bytes.toString('utf8');
    expect(mdStr).toContain('# Pakistan Smartphone Export Audit');
    expect(mdStr).toContain('| Model | Price |');

    const txtArt = await generateProjectExport({ projectId: project._id, clientId: ownerId, format: 'txt' });
    const txtStr = (await readExportArtifactBytes({ exportId: txtArt.exportId, userId: ownerId })).bytes.toString('utf8');
    expect(txtStr).toContain('Pakistan Smartphone Export Audit');

    // 6. Unauthorized user blocked from export download
    await expect(readExportArtifactBytes({ exportId: pdfArt.exportId, userId: attackerId })).rejects.toThrow(/not authorized/i);
  });
});
