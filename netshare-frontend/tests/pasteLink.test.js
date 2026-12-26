import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { describeProduct } from "../src/pages/client/overview/overviewView.js";
import { describeLink, linkActions, linkFacts, readLink, splitLinks } from "../src/pages/client/pasteLink/linkView.js";
import { CATALOG_FILTERS, catalogCsv, catalogView, leadOffer, offerCash, productBoard, reduction, stillText } from "../src/pages/client/priceBoard/priceBoardView.js";

const offer = (price, extra = {}) => ({ shop: 0, url: `https://shop.example/${price}`, price: String(price), priceMinorUnits: price * 100, oldPriceMinorUnits: null, currency: "PKR", inStock: true, imageUrl: null, watched: false, ...extra });
const product = (name, ...offers) => ({ name, id: offers[0].url, offers, alsoWatchedAt: [] });

describe("a pasted link", () => {
  it("accepts what people copy and refuses what can't be an address", () => {
    assert.equal(readLink(" shop.com/earbuds "), "https://shop.com/earbuds");
    assert.equal(readLink("http://shop.com"), "http://shop.com/");
    for (const wrong of ["", "earbuds", "two words.com", "http://"]) assert.equal(readLink(wrong), null);
    assert.deepEqual(splitLinks("https://a.com\nhttps://b.com, https://a.com"), ["https://a.com", "https://b.com"]);
  });

  it("offers the services that fit the page, with the link filled in", () => {
    const first = (kind, url = "https://a.com/x") => linkActions({ kind, url })[0];
    assert.equal(first("shop").to, "/client/ecommerce-monitors/add?url=https%3A%2F%2Fa.com%2Fx");
    assert.equal(first("page").to, "/client/content-monitors/new?targetUrl=https%3A%2F%2Fa.com%2Fx");
    assert.equal(first("closed").id, "uptime");
    assert.ok(linkActions({ kind: "page", url: "https://a.com" }).some((action) => action.id === "certificate"));
    assert.ok(!linkActions({ kind: "page", url: "http://a.com" }).some((action) => action.id === "certificate"));
  });

  it("states only what was measured", () => {
    assert.deepEqual(linkFacts({ kind: "page", answerMs: null, certificate: null, linkCount: 0, pictures: [], videos: [] }), []);
    const facts = linkFacts({ kind: "page", answerMs: 4200, certificate: { trusted: true, daysRemaining: 9 }, linkCount: 1 });
    assert.deepEqual(facts.map((fact) => [fact.tone, fact.text]), [["warn", "Answered in 4.2 s"], ["warn", "Certificate valid for 9 days"], [undefined, "1 link"]]);
    assert.equal(linkFacts({ kind: "closed", certificate: { trusted: false, problem: "expired" } })[1].text, "Certificate has expired");
    assert.match(describeLink({ kind: "closed", site: "a.com", problem: "The website did not answer." }).lead, /did not answer/);
  });
});

describe("products of a shop", () => {
  const list = [product("Dear", offer(900)), product("Cheap", offer(100, { inStock: false })), product("Reduced", offer(300, { oldPriceMinorUnits: 40000 })), product("Both", offer(500, { inStock: false }), offer(520, { shop: 1 }))];
  const names = (options) => catalogView(list, options).map((entry) => entry.name);
  it("filters, searches and sorts without changing the order of the shop", () => {
    assert.deepEqual(names({ filter: "sold_out" }), ["Cheap"]);
    assert.deepEqual(names({ filter: "reduced" }), ["Reduced"]);
    assert.deepEqual(names({ filter: "compare" }), ["Both"]);
    assert.deepEqual(names({ sort: "cheap" }), ["Cheap", "Reduced", "Both", "Dear"]);
    assert.deepEqual(names({ sort: "reduced" })[0], "Reduced");
    assert.deepEqual(names({ search: "DEAR" }), ["Dear"]);
    assert.deepEqual(names(), ["Dear", "Cheap", "Reduced", "Both"]);
    assert.equal(CATALOG_FILTERS[0].id, "all");
  });
  it("leads with a shop that has stock, and shows a reduction only when there is one", () => {
    assert.equal(leadOffer(list[3]).price, "520");
    assert.equal(reduction(list[2].offers[0]), 25);
    assert.equal(reduction(offer(300, { oldPriceMinorUnits: 20000 })), null);
    assert.equal(offerCash(offer(4099)), "Rs4,099");
    assert.equal(offerCash({ currency: "JPY", priceMinorUnits: 1200 }), "¥1,200");
  });
  it("writes a file that a spreadsheet can open safely", () => {
    const csv = catalogCsv([product('=1+1 "x"', offer(300, { oldPriceMinorUnits: 40000 }))], [{ name: "North" }]);
    assert.match(csv, /"'=1\+1 ""x""","North","300","400","PKR","yes"/);
  });
});

describe("before the first check", () => {
  const now = Date.parse("2026-12-26T10:00:00Z");
  const monitor = (extra = {}) => ({ _id: "1", productName: "Watch", productUrl: "https://shop.example/w", websiteDomain: "shop.example", status: "active", currency: "USD", currencyPending: true, currencyFractionDigits: 2, currentPriceMinorUnits: null, createdAt: new Date(now - 60_000).toISOString(), listing: { priceMinorUnits: 409900, currency: "PKR", inStock: true, imageUrl: "https://shop.example/w.jpg" }, ...extra });
  it("shows the price and picture of the shop's list, never as a checked price", () => {
    const [entry] = productBoard([monitor()], now);
    assert.equal(entry.best, null);
    assert.equal(offerCash(entry.listed), "Rs4,099");
    assert.equal(entry.imageUrl, "https://shop.example/w.jpg");
    assert.equal(stillText(entry, now), "First check is running");
    assert.match(describeProduct({ monitor: monitor(), board: [], now }).title, /list says Rs4,099/);
  });
  it("uses the checked price once there is one", () => {
    const [entry] = productBoard([monitor({ currency: "PKR", currencyPending: false, currentPriceMinorUnits: 400000, stockAvailable: true, lastObservedAt: new Date(now).toISOString() })], now);
    assert.equal(entry.listed, null);
    assert.equal(entry.best.price, 400000);
    assert.equal(stillText(entry, now), "No change yet");
    assert.equal(stillText({ ...entry, since: now - 20 * 86_400_000 }, now), "No change in 14 days");
  });
});

describe("the result page", () => {
  let server; let LinkResult;
  before(async () => {
    server = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "error" });
    LinkResult = (await server.ssrLoadModule("/src/pages/client/pasteLink/LinkStart.jsx")).LinkResult;
  });
  after(() => server.close());
  const html = (preview) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(LinkResult, { preview })));
  it("draws a shop, a product and a page that can't be read", () => {
    const base = { url: "https://a.com/x", site: "a.com", answerMs: 300, certificate: null, pictures: [], videos: [], products: [] };
    const shop = html({ ...base, kind: "shop", title: "Watches", productCount: 1, products: [{ name: "Curren", url: "https://a.com/c", price: "4099", oldPrice: "5000", currency: "PKR", inStock: true, imageUrl: "https://a.com/c.jpg" }] });
    assert.match(shop, /Curren[\s\S]*4,099[\s\S]*5,000/);
    assert.match(html({ ...base, kind: "product", product: { name: "Curren", currency: "PKR", priceMinorUnits: 409900, inStock: false } }), /Rs4,099[\s\S]*Sold out/);
    assert.match(html({ kind: "closed", url: "https://a.com/x", site: "a.com", problem: "The website did not answer.", certificate: null }), /did not answer[\s\S]*Watch if it is online/);
  });
});
