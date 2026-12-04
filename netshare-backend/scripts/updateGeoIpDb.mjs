#!/usr/bin/env node
/**
 * Offline GeoIP MMDB updater and verifier for NetShare.
 *
 * Supports:
 *   1. DB-IP Country Lite MMDB (CC BY 4.0) monthly snapshots:
 *        node scripts/updateGeoIpDb.mjs --source dbip [--month YYYY-MM]
 *   2. Licensed MaxMind GeoLite2-Country MMDB (or any local .mmdb / .mmdb.gz file):
 *        node scripts/updateGeoIpDb.mjs --source maxmind --file /path/to/GeoLite2-Country.mmdb
 *
 * Atomically verifies the MMDB buffer using `maxmind` Reader before replacing the
 * target database and writes provenance metadata to <target>.meta.json (or
 * geoip-country.meta.json).
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Reader } from "maxmind";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATA_DIR = path.resolve(__dirname, "..", "data");
const DEFAULT_MMDB_PATH = path.join(DEFAULT_DATA_DIR, "geoip-country.mmdb");
const DEFAULT_META_PATH = path.join(DEFAULT_DATA_DIR, "geoip-country.meta.json");

const parseArgs = (argv) => {
  const args = {
    source: "dbip",
    month: "",
    file: "",
    out: process.env.GEOIP_MMDB_PATH || DEFAULT_MMDB_PATH,
    meta: DEFAULT_META_PATH,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--source" && argv[i + 1]) {
      args.source = String(argv[++i]).trim().toLowerCase();
    } else if (token === "--month" && argv[i + 1]) {
      args.month = String(argv[++i]).trim();
    } else if (token === "--file" && argv[i + 1]) {
      args.file = String(argv[++i]).trim();
    } else if (token === "--out" && argv[i + 1]) {
      args.out = path.resolve(String(argv[++i]).trim());
    } else if (token === "--meta" && argv[i + 1]) {
      args.meta = path.resolve(String(argv[++i]).trim());
    }
  }

  return args;
};

const formatYearMonth = (date) => {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
};

const getCandidateMonths = (explicitMonth) => {
  if (explicitMonth) {
    return [explicitMonth];
  }
  const now = new Date();
  const current = formatYearMonth(now);
  const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const prev = formatYearMonth(prevDate);
  return current === prev ? [current] : [current, prev];
};

const maybeGunzip = (buffer, hint = "") => {
  const isGzipMagic = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
  if (isGzipMagic || hint.toLowerCase().endsWith(".gz")) {
    return zlib.gunzipSync(buffer);
  }
  return buffer;
};

const fetchDbIpBuffer = async (explicitMonth) => {
  const months = getCandidateMonths(explicitMonth);
  let lastError = null;

  for (const month of months) {
    const url = `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;
    console.log(`Downloading DB-IP Country Lite MMDB (${month}) from ${url}...`);
    const response = await fetch(url, {
      headers: {
        "User-Agent": "NetShare-GeoIP-Updater/1.0",
      },
    });
    if (response.ok) {
      const arrayBuffer = await response.arrayBuffer();
      const rawBuffer = Buffer.from(arrayBuffer);
      const mmdbBuffer = maybeGunzip(rawBuffer, url);
      return {
        mmdbBuffer,
        downloadUrl: url,
        releaseMonth: month,
        provider: "DB-IP Country Lite",
        license: "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)",
        attributionRequired: true,
        attributionHtml: '<a href="https://db-ip.com">IP Geolocation by DB-IP</a>',
        attributionText: "IP Geolocation by DB-IP (https://db-ip.com)",
      };
    }
    lastError = new Error(`HTTP ${response.status} fetching ${url}`);
  }

  throw lastError || new Error("Unable to download DB-IP Country Lite MMDB.");
};

const loadLocalMmdbBuffer = (filePath, sourceName) => {
  if (!filePath) {
    throw new Error("--file is required when reading a local MMDB file.");
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Input MMDB file not found: ${resolved}`);
  }
  const rawBuffer = fs.readFileSync(resolved);
  const mmdbBuffer = maybeGunzip(rawBuffer, resolved);
  const isMaxMind = sourceName === "maxmind";
  return {
    mmdbBuffer,
    downloadUrl: isMaxMind
      ? "https://www.maxmind.com/en/geolite2/eula (local licensed file)"
      : `file://${resolved}`,
    releaseMonth: null,
    provider: isMaxMind ? "MaxMind GeoLite2 Country" : "Custom MMDB",
    license: isMaxMind
      ? "MaxMind GeoLite2 End User License Agreement"
      : "Operator-supplied MMDB",
    attributionRequired: true,
    attributionHtml: isMaxMind
      ? 'This product includes GeoLite2 Data created by MaxMind, available from <a href="https://www.maxmind.com">https://www.maxmind.com</a>.'
      : null,
    attributionText: isMaxMind
      ? "GeoLite2 Data created by MaxMind (https://www.maxmind.com)"
      : null,
  };
};

const verifyMmdbBuffer = (mmdbBuffer) => {
  const reader = new Reader(mmdbBuffer);
  const meta = reader.metadata || {};
  if (!meta.databaseType || !meta.nodeCount || meta.nodeCount < 1000) {
    throw new Error(`Invalid MMDB metadata: ${JSON.stringify(meta)}`);
  }

  // Generic sanity checks across well-known global public IPs (v4, v4-mapped v6, v6)
  // without encoding any ISP-specific rule.
  const sanityIps = ["8.8.8.8", "::ffff:8.8.8.8", "2001:4860:4860::8888"];
  const results = {};
  for (const ip of sanityIps) {
    const rec = reader.get(ip);
    const iso = rec?.country?.iso_code || null;
    if (!iso || !/^[A-Z]{2}$/.test(iso)) {
      throw new Error(`Sanity lookup failed for ${ip}: got ${JSON.stringify(rec)}`);
    }
    results[ip] = iso;
  }

  const buildEpochMs = meta.buildEpoch instanceof Date
    ? meta.buildEpoch.getTime()
    : Number(meta.buildEpoch || 0) * 1000;
  const buildEpochIso = Number.isFinite(buildEpochMs) && buildEpochMs > 0
    ? new Date(buildEpochMs).toISOString()
    : new Date().toISOString();

  return {
    databaseType: meta.databaseType,
    buildEpochIso,
    versionId: `${meta.databaseType}:${buildEpochIso}`,
    ipVersion: meta.ipVersion,
    nodeCount: meta.nodeCount,
    sanityChecks: results,
  };
};

const writeAtomic = (targetPath, contentBufferOrString) => {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, contentBufferOrString);
  fs.renameSync(tempPath, targetPath);
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));

  const payload = args.file || args.source === "maxmind" || args.source === "file"
    ? loadLocalMmdbBuffer(args.file, args.source)
    : await fetchDbIpBuffer(args.month);

  const verified = verifyMmdbBuffer(payload.mmdbBuffer);
  const sha256 = crypto.createHash("sha256").update(payload.mmdbBuffer).digest("hex");

  writeAtomic(args.out, payload.mmdbBuffer);

  const metadata = {
    provider: payload.provider,
    license: payload.license,
    attributionRequired: payload.attributionRequired,
    attributionText: payload.attributionText,
    attributionHtml: payload.attributionHtml,
    sourceUrl: payload.downloadUrl,
    releaseMonth: payload.releaseMonth,
    databaseType: verified.databaseType,
    buildEpoch: verified.buildEpochIso,
    versionId: verified.versionId,
    ipVersion: verified.ipVersion,
    nodeCount: verified.nodeCount,
    sha256,
    fileSizeBytes: payload.mmdbBuffer.length,
    updatedAt: new Date().toISOString(),
  };

  writeAtomic(args.meta, `${JSON.stringify(metadata, null, 2)}\n`);

  console.log("GeoIP MMDB updated and verified successfully:");
  console.log(JSON.stringify({ out: args.out, meta: args.meta, ...metadata, sanityChecks: verified.sanityChecks }, null, 2));
};

main().catch((err) => {
  console.error("GeoIP MMDB update failed:", err);
  process.exit(1);
});
