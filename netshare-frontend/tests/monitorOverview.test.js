import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  answerNote, browserChecks, certificateHistory, certificateLife, dayStrip, describeCertificate, describeContent, describeProduct, describeUptime, pageDiary, pageOutline, priceEvents, priceLadder, shareOfDays,
} from "../src/pages/client/overview/overviewView.js";
import { redline } from "../src/pages/client/live/liveInsights.js";
import { boardSummary, freeOffers, moveText, planCost, productBoard, RHYTHMS } from "../src/pages/client/priceBoard/priceBoardView.js";
import { clickLevels, describeWebsite, highestCost, pathOf, priceText, withProtocol } from "../src/pages/client/websiteData/websiteDataView.js";

const now = Date.parse("2026-12-21T12:00:00Z");
const ago = (hours) => new Date(now - hours * 3_600_000).toISOString();
const DAY = 24;

describe("uptime overview", () => {
  const monitor = { name: "Shop", targetUrl: "https://shop.example/", status: "active", latencyThresholdMs: 800 };
  const up = { sequence: 3, status: "up", isUp: true, httpStatus: 200, responseLatencyMs: 120, completedAt: ago(0.1) };
  it("waits for the first check and tells an outage from a working site", () => {
    assert.equal(describeUptime({ monitor, now }).label, "Starting");
    const outage = { ongoing: true, startedAt: ago(2), lastHttpStatus: 503 };
    const down = describeUptime({ monitor, latest: up, incidents: [outage], now });
    assert.equal(down.tone, "bad");
    assert.match(down.title, /has been down for 2 h/);
    assert.equal(down.incident, outage);
    assert.match(describeUptime({ monitor: { ...monitor, status: "completed" }, latest: up, incidents: [outage], now }).title, /was down at the last check/);
  });
  it("shows a day without checks as not checked", () => {
    const trends = [{ date: "2026-12-20", checks: 10, uptimePercent: 90 }, { date: "2026-12-21", checks: 10, uptimePercent: 100 }];
    const days = dayStrip(trends, now, 3);
    assert.deepEqual(days.map((day) => day.state), ["none", "bad", "good"]);
    assert.match(days[1].text, /1 of 10 checks failed/);
    assert.deepEqual(shareOfDays(trends, now), { percent: 95, checks: 20 });
    assert.equal(shareOfDays([], now), null);
  });
  it("counts the answers over the limit", () => {
    assert.match(answerNote([{ ms: 100 }, { ms: null }, { ms: 900 }, { ms: 120 }], 800), /Usually 120 ms\. 1 answer took longer/);
    assert.equal(answerNote([{ ms: null }], 800), null);
  });
});

describe("content overview", () => {
  const monitor = { name: "Pricing", targetUrl: "https://rival.example/pricing", lastRunAt: ago(1) };
  it("leads with the change that waits", () => {
    const change = { sequence: 4, state: "review", importance: "high", headline: "Pro plan is cheaper", at: ago(3) };
    assert.deepEqual([describeContent({ monitor, changes: [change], now })].map(({ tone, title }) => [tone, title]), [["warn", "Pro plan is cheaper"]]);
    assert.equal(describeContent({ monitor, changes: [{ ...change, state: "reviewed" }], now }).label, "Nothing new");
  });
  it("folds quiet checks between two changes into one line", () => {
    const runs = [1, 2, 3, 4, 5].map((sequence) => ({ sequence, completedAt: ago(10 - sequence), status: sequence === 1 ? "first_observation" : sequence === 4 ? "changed" : "no_change" }));
    const rows = pageDiary(runs, [{ sequence: 4 }]);
    assert.deepEqual(rows.map((row) => [row.type, row.checks]), [["quiet", 1], ["change", undefined], ["quiet", 2], ["first", 1]]);
  });
  it("counts the edits of every part of the page", () => {
    const parts = pageOutline("Intro\n# Plans\n- Pro $29", [{ status: "changed", diffHunks: [{ section: "Plans" }, { section: "Plans" }] }], ["Plans"]);
    assert.deepEqual(parts, [{ name: "Top of the page", lines: ["Intro"], edits: 0, muted: false }, { name: "Plans", lines: ["Pro $29"], edits: 1, muted: true }]);
  });
  it("shows a rewritten sentence as one edit and a small edit word by word", () => {
    assert.deepEqual(redline("Pro costs $29 now", "Pro costs $25 now").map((part) => part.type), ["same", "removed", "added", "same"]);
    const rewritten = redline("We opened a small office in Lahore for our team", "They closed the big shop in Karachi with many people");
    assert.ok(rewritten.length <= 3);
    assert.equal(rewritten.filter((part) => part.type !== "added").map((part) => part.text).join(""), "We opened a small office in Lahore for our team");
  });
});

describe("product overview", () => {
  const board = (rows) => priceLadder(rows.map((row) => ({ isTracked: false, isStale: false, ...row })));
  const monitor = { currency: "PKR", currencyFractionDigits: 2 };
  it("never names a sold-out shop as the best price", () => {
    const rows = board([{ seller: "South", price: 799000, stock: true, place: 1, isBest: true }, { seller: "North", price: 745000, stock: false, place: null }]);
    const words = describeProduct({ monitor, board: rows, now });
    assert.match(words.title, /^South sells it for/);
    assert.equal(rows[1].note, "Sold out");
    assert.deepEqual(rows.map((row) => row.at), [100, 0]);
    assert.equal(describeProduct({ monitor, board: board([{ seller: "North", price: 1, stock: false, place: null }]), now }).title, "North is sold out");
  });
  it("says how much the best shop saves", () => {
    const rows = board([{ seller: "South", price: 745000, stock: true, place: 1, isBest: true }, { seller: "North", price: 799000, stock: true, place: 2 }]);
    const words = describeProduct({ monitor, board: rows, now });
    assert.match(words.title, /South has the best price/);
    assert.match(words.lead, /540 less than North/);
  });
  it("lists price and stock moves, newest first", () => {
    const seen = (sequence, priceMinorUnits, stockAvailable) => ({ sequence, status: "observed", completedAt: ago(10 - sequence), priceMinorUnits, stockAvailable });
    const events = priceEvents([{ monitorId: "a", seller: "South", observations: [seen(1, 100, true), seen(2, 90, true), seen(3, 90, false)] }]);
    assert.deepEqual(events.map((event) => event.stock ?? event.to), [false, 90]);
  });
});

describe("certificate overview", () => {
  const cert = { hostname: "shop.example", validFrom: ago(60 * DAY), validTo: ago(-30.5 * DAY), hostnameMatch: true, chainTrusted: true, isSelfSigned: false, issuer: "C=US, O=Let's Encrypt, CN=R11", tlsProtocol: "TLSv1.3", subjectAltNames: ["shop.example"] };
  const words = (extra, monitor = { warningDays: 14 }) => describeCertificate({ monitor, cert: { ...cert, ...extra }, now });
  it("names the problem and what to do", () => {
    assert.equal(words({}).title, "shop.example is secure");
    assert.equal(words({}, { warningDays: 45 }).label, "Renew soon");
    assert.match(words({ validTo: ago(DAY / 2) }).title, /expired yesterday/);
    assert.equal(words({ hostnameMatch: false }).label, "Wrong address");
    assert.equal(words({ isSelfSigned: true, chainTrusted: false }).lead.includes("signed the certificate itself"), true);
    assert.equal(words({ validTo: null }).label, "Starting");
    for (const extra of [{ hostnameMatch: false }, { chainTrusted: false }]) assert.equal(words(extra).steps.length, 2);
  });
  it("places today and the renewal day on the life of the certificate", () => {
    const life = certificateLife(cert, now, 30);
    assert.ok(life.today > 65 && life.today < 67);
    assert.ok(life.today < life.renew);
    assert.equal(certificateLife({ validFrom: null, validTo: null }, now), null);
  });
  it("answers what a browser asks", () => {
    assert.deepEqual(browserChecks(cert, now).map((check) => check.state), ["pass", "pass", "pass", "pass"]);
    assert.deepEqual(browserChecks({ ...cert, hostnameMatch: null, chainTrusted: null, tlsProtocol: "TLSv1" }, now).map((check) => check.state), ["unknown", "unknown", "pass", "warn"]);
  });
  it("starts a new entry when the certificate is renewed", () => {
    const run = (sequence, fingerprintSha256) => ({ sequence, fingerprintSha256, issuer: cert.issuer, completedAt: ago(10 - sequence) });
    assert.deepEqual(certificateHistory([run(3, "b"), run(1, "a"), run(2, "a")]).map((entry) => [entry.fingerprint, entry.checks]), [["b", 1], ["a", 2]]);
  });
});

describe("product list", () => {
  const shop = (id, seller, price, extra = {}) => ({
    _id: id, productUrl: `https://${seller}.example/${id}`, page: `${seller}.example/${id}`, seller, sharedProductName: "R50i NC", productName: "R50i NC", currency: "PKR", currencyFractionDigits: 2,
    currentPriceMinorUnits: price, stockAvailable: true, status: "active", lastObservedAt: ago(1), activity: { lastChange: null }, ...extra,
  });
  it("puts the shops of one product in one row, the cheapest with stock first", () => {
    const [product, ...rest] = productBoard([shop("1", "north", 799000), shop("2", "south", 745000), shop("3", "east", 600000, { stockAvailable: false }), shop("4", "west", null, { currencyPending: true })], now);
    assert.equal(rest.length, 0);
    assert.deepEqual(product.shops.map((row) => row.seller), ["south", "north", "east", "west"]);
    assert.equal(product.best.seller, "south");
    assert.equal(product.spread, 54000);
  });
  it("counts a page that is watched twice once, with its newest price", () => {
    const old = shop("1", "north", 900000, { status: "completed", lastObservedAt: ago(50) });
    const [product] = productBoard([old, { ...shop("5", "north", 799000), page: old.page }], now);
    assert.equal(product.shops.length, 1);
    assert.equal(product.best.price, 799000);
    assert.equal(product.watched, true);
  });
  it("sums the page up in words", () => {
    const products = productBoard([shop("1", "north", 799000, { activity: { lastChange: { kind: "price_down", at: ago(2), percent: -5 } } }), shop("9", "south", 100, { sharedProductName: "Other", stockAvailable: false })], now);
    assert.equal(boardSummary(products), "You watch 2 products at 2 shops. 1 product changed in the last 24 hours. 1 product can't be bought anywhere now.");
    assert.equal(moveText(products[0].move), "north went down by 5%");
  });
  it("plans what an import costs", () => {
    assert.deepEqual(planCost({ pages: 10, rhythm: RHYTHMS.find((entry) => entry.id === "24h"), days: 7, creditsPerCheck: 18 }), { checks: 7, credits: 1260 });
    assert.deepEqual(freeOffers([{ name: "A", offers: [{ url: "x", watched: true }, { url: "y", watched: false }] }]).map((offer) => offer.url), ["y"]);
  });
});

describe("website data", () => {
  const data = { state: "done", site: "shop.example", pages: 2, maxPages: 25, depth: 3, products: [{}], problems: [], notOpened: 4 };
  it("describes the result without guessing", () => {
    assert.equal(describeWebsite(data).title, "2 pages and 1 product from shop.example");
    assert.match(describeWebsite(data).lead, /^4 more links were found but not opened/);
    assert.equal(describeWebsite({ ...data, notOpened: 0 }).lead, "Every page that NetShare found was opened.");
    assert.equal(describeWebsite({ ...data, pages: 0, problems: [{ reason: "The page did not open" }] }).tone, "bad");
  });
  it("counts pages by their distance from the start", () => {
    assert.deepEqual(clickLevels([{ depth: 0 }, { depth: 2 }, { depth: 2 }]).map((level) => [level.label, level.pages, level.share]), [["Start page", 1, 50], ["2 clicks away", 2, 100]]);
  });
  it("prints prices, addresses and the highest cost", () => {
    assert.equal(priceText({ price: "7990", currency: null }), "7990");
    assert.match(priceText({ price: "7990.5", currency: "PKR" }), /7,990\.50$/);
    assert.equal(pathOf("https://shop.example/earbuds?page=2"), "/earbuds?page=2");
    assert.equal(withProtocol(" shop.example "), "https://shop.example");
    assert.equal(highestCost({ highestPerPage: 27, extraPages: 1 }, 10), 297);
  });
});
