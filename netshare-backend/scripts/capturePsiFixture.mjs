#!/usr/bin/env node
/**
 * Captures a real PageSpeed Insights v5 response into tests/fixtures/psi-sample.json.
 *
 * Usage:  node scripts/capturePsiFixture.mjs <url> [desktop|mobile]
 * Needs:  PAGESPEED_API_KEY in the environment or netshare-backend/.env.
 *
 * The API key is sent only to Google and is never written to the fixture or logged.
 * After capturing, re-run `npx vitest run tests/cloudPerformance.test.js` and update
 * the fixture-specific expectations if the captured site differs.
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { fetchPageSpeed } from '../services/cloudPerformanceService.js';

const [url, strategy = 'desktop'] = process.argv.slice(2);
if (!url) {
  console.error('Usage: node scripts/capturePsiFixture.mjs <url> [desktop|mobile]');
  process.exit(1);
}

const json = await fetchPageSpeed({ url, strategy, apiKey: process.env.PAGESPEED_API_KEY || '', requireKey: true });
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/fixtures/psi-sample.json');
writeFileSync(out, JSON.stringify({
  _fixtureProvenance: `Live PageSpeed Insights v5 capture of ${url} (${strategy}) on ${new Date().toISOString()}.`,
  ...json,
}));
console.log(`Saved ${out} (Lighthouse ${json?.lighthouseResult?.lighthouseVersion || 'unknown'}).`);
