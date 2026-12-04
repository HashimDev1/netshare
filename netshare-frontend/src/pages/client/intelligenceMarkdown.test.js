import test from "node:test";
import assert from "node:assert/strict";
import {
  parseInlineTokens,
  parseMarkdownBlocks,
  sanitizeSafeHttpUrl,
} from "./intelligenceMarkdown.js";

test("sanitizeSafeHttpUrl rejects javascript and data URLs", () => {
  assert.equal(sanitizeSafeHttpUrl("https://example.com/pricing?a=1"), "https://example.com/pricing?a=1");
  assert.equal(sanitizeSafeHttpUrl("http://docs.example.org/"), "http://docs.example.org/");
  assert.equal(sanitizeSafeHttpUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeSafeHttpUrl("data:text/html,<script>alert(1)</script>"), null);
});

test("parseMarkdownBlocks parses headings, GFM comparison tables, lists, code blocks, and blockquotes", () => {
  const md = [
    "### Executive Summary",
    "Price spread is **PKR 4,501** across [Store 1](https://store1.example.com) and [Store 2](javascript:bad()).",
    "",
    "| Ref | Source | Price |",
    "| --- | --- | --- |",
    "| S1 | Store 1 | PKR 139,999 |",
    "| S2 | Store 2 | PKR 144,500 |",
    "",
    "> Mode note: local deterministic test",
    "",
    "```json",
    '{"spread": 4501}',
    "```",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[0].level, 3);
  assert.equal(blocks[1].type, "paragraph");
  const inline = parseInlineTokens(blocks[1].text);
  assert.equal(inline.filter((t) => t.type === "link").length, 1);
  assert.equal(inline.some((t) => t.type === "bold" && t.value === "PKR 4,501"), true);

  const table = blocks.find((b) => b.type === "table");
  assert.ok(table);
  assert.deepEqual(table.headers, ["Ref", "Source", "Price"]);
  assert.equal(table.rows.length, 2);
  assert.equal(blocks.some((b) => b.type === "blockquote"), true);
  assert.equal(blocks.some((b) => b.type === "code" && b.lang === "json"), true);
});
