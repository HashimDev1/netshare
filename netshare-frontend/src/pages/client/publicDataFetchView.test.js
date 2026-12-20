import test from "node:test";
import assert from "node:assert/strict";
import {
  PUBLIC_FETCH_MAX_BYTES,
  extractPublicDocument,
  preparePublicFetchResult,
  publicFetchDownload,
  sanitizeHtmlForPreview,
} from "./publicDataFetchView.js";

test("preparePublicFetchResult accepts full blog payloads up to 1 MiB and rejects invalid sizes or charsets", () => {
  assert.equal(PUBLIC_FETCH_MAX_BYTES, 1024 * 1024);
  const largeHtml = `<html><head><title>Large Blog</title></head><body><p>${"hello ".repeat(8000)}</p></body></html>`;
  const ready = preparePublicFetchResult(
    {
      httpStatus: 200,
      contentType: "text/html; charset=UTF-8",
      responseSizeBytes: new TextEncoder().encode(largeHtml).length,
      finalUrl: "https://blog.example.com/post",
      content: largeHtml,
    },
    { httpStatus: 200 },
    true,
  );
  assert.equal(ready.state, "ready");
  assert.equal(ready.mediaType, "text/html");

  const latin1 = preparePublicFetchResult(
    {
      httpStatus: 200,
      contentType: "text/html; charset=iso-8859-1",
      responseSizeBytes: 5,
      content: "hello",
    },
    {},
    true,
  );
  assert.equal(latin1.state, "invalid");
});

test("extractPublicDocument parses HTML blogs into title, metadata, semantic blocks, links, and strips scripts", () => {
  const html = `<!doctype html>
  <html><head>
    <title>How NetShare Routes Traffic</title>
    <meta name="description" content="A deep dive into encrypted WebRTC residential routing.">
    <meta property="og:site_name" content="NetShare Engineering">
    <script>window.evil = "steal()";</script>
  </head><body>
    <main>
      <h1>How NetShare Routes Traffic</h1>
      <p>Every request exits through verified residential nodes using &amp; strict /32 routing.</p>
      <h2>Architecture Highlights</h2>
      <ul><li>WebRTC DataChannel chunking</li><li>TLS certificate checks</li></ul>
      <blockquote>Zero fake metrics &mdash; real device execution only.</blockquote>
      <a href="/docs">Read Docs</a>
      <a href="javascript:alert(1)">Bad Link</a>
    </main>
  </body></html>`;

  const doc = extractPublicDocument(html, "text/html; charset=utf-8", "https://blog.example.com/routing");
  assert.equal(doc.kind, "html");
  assert.equal(doc.title, "How NetShare Routes Traffic");
  assert.equal(doc.description, "A deep dive into encrypted WebRTC residential routing.");
  assert.equal(doc.siteName, "NetShare Engineering");
  assert.ok(doc.blocks.some((b) => b.type === "h2" && b.text === "Architecture Highlights"));
  assert.ok(doc.blocks.some((b) => b.type === "blockquote" && b.text.includes("Zero fake metrics —")));
  assert.ok(!doc.plainText.includes("window.evil"));
  assert.equal(doc.links.length, 1);
  assert.equal(doc.links[0].url, "https://blog.example.com/docs");

  const preview = sanitizeHtmlForPreview(html, "https://blog.example.com/routing");
  assert.ok(!/<script\b/i.test(preview));
  assert.ok(!/javascript:alert/i.test(preview));
  assert.ok(preview.includes('<base href="https://blog.example.com/routing"'));
});

test("publicFetchDownload returns proper extensions for html, json, and text", () => {
  assert.equal(publicFetchDownload("text/html; charset=utf-8", "abc").filename, "netshare-task-abc.html");
  assert.equal(publicFetchDownload("application/json", "abc").filename, "netshare-task-abc.json");
  assert.equal(publicFetchDownload("text/plain", "abc").filename, "netshare-task-abc.txt");
});

test("buildFetchDatasets extracts real HTML facts, links, JSON records, and never invents fields", async () => {
  const { buildFetchDatasets, extractHtmlPageMeta, PUBLIC_FETCH_TABS } = await import("./publicDataFetchView.js");
  assert.deepEqual(PUBLIC_FETCH_TABS.map((t) => t.id), ["data", "page", "evidence"]);

  const html = `<!doctype html><html lang="en"><head>
    <title>Shop List</title>
    <link rel="canonical" href="https://shop.example.com/list" />
    <script type="application/ld+json">{"@type":"CollectionPage"}</script>
  </head><body><main><h1>Products</h1><a href="/item-1">Item 1</a><a href="https://other.org/x">Other</a></main></body></html>`;
  const meta = extractHtmlPageMeta(html, "https://shop.example.com/list");
  assert.equal(meta.language, "en");
  assert.equal(meta.canonicalUrl, "https://shop.example.com/list");
  assert.deepEqual(meta.schemaTypes, ["CollectionPage"]);

  const doc = extractPublicDocument(html, "text/html", "https://shop.example.com/list");
  const built = buildFetchDatasets({ doc, rawContent: html, mediaType: "text/html", finalUrl: "https://shop.example.com/list" });
  const linksDs = built.datasets.find((d) => d.id === "links");
  assert.equal(linksDs.count, 2);
  assert.equal(linksDs.rows[0].Type, "Same site");
  assert.equal(linksDs.rows[1].Type, "External");

  const jsonContent = JSON.stringify({ products: [{ name: "Earbuds", price: 50 }, { name: "Case", price: 15 }] });
  const jsonDoc = extractPublicDocument(jsonContent, "application/json", "https://api.example.com/p");
  const jsonBuilt = buildFetchDatasets({ doc: jsonDoc, rawContent: jsonContent, mediaType: "application/json" });
  assert.equal(jsonBuilt.datasets[0].label, "products");
  assert.equal(jsonBuilt.datasets[0].count, 2);
});
