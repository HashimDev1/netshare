import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buyAdvice, decisionPath, describeSelling, earnings, lowestPrice, placeText, proofNotice, sellAdvice, shopRows, stepBelow, targetNote, toInput, toMinor, toPercent } from '../src/pages/client/priceDecision/priceDecisionView.js';
import { describeItem } from '../src/pages/client/needsYou/decisionView.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const DAY = 86_400_000;
const shop = (seller, price, extra = {}) => ({ monitorId: seller, seller, url: `https://${seller}.example/q30`, price, fee: 0, stock: true, recent: true, isMine: false, at: new Date(NOW - 60_000).toISOString(), lastMove: null, ...extra });
const product = { name: 'Q30', currency: 'PKR', fractionDigits: 2, delivered: false };
const lane = shop('Gadget Lane', 1790000);
const mine = shop('Audio Hub', 1850000, { isMine: true });
const far = shop('Sound Point', 1890000);
const gone = shop('Mega Mart', 1740000, { stock: false });
const data = (shops = [lane, mine, far, gone], extra = {}) => ({ product, shops, range: null, target: null, ...extra });
const names = (advice) => advice.options.map((option) => [option.id, option.price]);

test('prices are read as typed and never guessed', () => {
  assert.equal(toMinor('17,900.50', 2), 1790050);
  assert.equal(toMinor('1200', 0), 1200);
  for (const wrong of ['', ' ', '0', '-5', 'abc', '1.2.3', '1e5', null]) assert.equal(toMinor(wrong, 2), null);
  assert.equal(toInput(1790050, 2), '17900.5');
  assert.equal(toInput(null, 2), '');
  assert.deepEqual(['10', '0', '', '95', 'x'].map(toPercent), [10, 0, null, null, null]);
});

test('the lowest price keeps the wanted profit', () => {
  assert.equal(lowestPrice(1550000, 10, 2), 1722300);
  assert.equal(lowestPrice(900, 0, 2), 900);
  assert.equal(lowestPrice(900, 10, 2), 1000);
  assert.equal(lowestPrice(null, 10, 2), null);
  assert.deepEqual([stepBelow(1790000, 2), stepBelow(2900, 2), stepBelow(10000000, 2), stepBelow(1200, 0), stepBelow(5, 2)], [5000, 5, 50000, 5, 1]);
});

test('a cheaper shop with stock is the price to look at, one that is sold out is not', () => {
  const advice = sellAdvice(data(), { cost: 1550000, marginPercent: 10 });
  assert.equal(advice.state, 'above');
  assert.equal(advice.rival.seller, 'Gadget Lane');
  assert.deepEqual(names(advice), [['match', 1790000], ['beat', 1785000], ['keep', 1850000]]);
  assert.equal(advice.chosen.id, 'match');
  const words = describeSelling(data(), advice);
  assert.equal(words.title, 'Gadget Lane is Rs600 cheaper than you');
  assert.match(words.lead, /Mega Mart asks even less but is sold out/);
  assert.equal(placeText(1790000, advice), 'Same price as Gadget Lane, the lowest now');
  assert.equal(placeText(1785000, advice), 'The lowest price of 3 shops with stock');
  assert.equal(placeText(1850000, advice), '1 shop with stock is cheaper');
});

test('a suggestion never goes below the lowest price of the client', () => {
  const advice = sellAdvice(data(), { cost: 1700000, marginPercent: 10, strategy: 'beat' });
  assert.equal(advice.floor, 1888900);
  assert.deepEqual(names(advice), [['match', 1888900], ['keep', 1850000]]);
  assert.equal(advice.options[0].held, true);
  const mild = sellAdvice(data(), { cost: 1650000, marginPercent: 8 });
  assert.deepEqual(names(mild), [['match', 1793500], ['keep', 1850000]]);
});

test('every other situation has its own words', () => {
  const state = (shops) => { const d = data(shops); const advice = sellAdvice(d); return [advice.state, describeSelling(d, advice).title, advice.chosen?.id]; };
  assert.deepEqual(state([mine, far]), ['cheapest', 'You are Rs400 cheaper than the next shop', 'keep']);
  assert.deepEqual(state([mine, shop('Twin', 1850000)]), ['tied', 'You and Twin have the lowest price', 'keep']);
  assert.deepEqual(state([mine, gone]), ['alone', 'You are the only shop with stock', 'keep']);
  assert.deepEqual(state([mine]), ['alone', 'Only your shop is watched', 'keep']);
  assert.deepEqual(state([lane, { ...mine, stock: false }]).slice(0, 2), ['sold_out', 'You are sold out']);
  assert.deepEqual(state([lane, { ...mine, recent: false }]), ['unread', 'NetShare has no recent price from your shop', undefined]);
  assert.deepEqual(state([lane, far]), ['pick', 'Which shop is yours?', undefined]);
});

test('delivery is part of the comparison but not of the price to set', () => {
  const advice = sellAdvice(data([lane, { ...mine, price: 1850000, fee: 20000 }]));
  assert.equal(advice.now, 1830000);
  assert.equal(advice.options.find((option) => option.id === 'match').price, 1770000);
  assert.equal(placeText(1770000, advice), 'Same price as Gadget Lane, the lowest now');
});

test('earnings say what a price change has to bring', () => {
  assert.deepEqual(earnings(1790000, 1850000, 1550000, product), { text: 'You earn Rs2,400 on each one (13.4%).', volume: 'To earn the same as today, you need to sell 25% more.' });
  assert.equal(earnings(1890000, 1850000, 1550000, product).volume, 'You earn the same as today even if you sell 11% less.');
  assert.deepEqual(earnings(1500000, 1850000, 1550000, product), { text: 'You lose Rs500 on each one.', volume: null });
  assert.equal(earnings(1550000, 1850000, 1550000, product).text, 'You earn nothing on each one.');
  assert.equal(earnings(1790000, 1850000, null, product), null);
});

test('a new price is only called confirmed when a check has seen it', () => {
  const proof = { price: 1790000, setAt: new Date(NOW - 60_000).toISOString(), state: 'confirmed', seen: { price: 1790000, at: new Date(NOW).toISOString() } };
  assert.match(proofNotice(proof, product, NOW).text, /^Confirmed: buyers see your new price of Rs17,900/);
  assert.equal(proofNotice(proof, product, NOW + 2 * DAY), null);
  assert.match(proofNotice({ ...proof, state: 'different', seen: { price: 1850000, at: proof.setAt } }, product, NOW).text, /You set Rs17,900, but .* found Rs18,500/);
  assert.equal(proofNotice({ ...proof, state: 'waiting', seen: null }, product, NOW), null);
});

test('a buyer sees the best price against prices that were really seen', () => {
  const range = (low, high, days = 30) => ({ days: 30, since: new Date(NOW - days * DAY).toISOString(), low: { price: low, seller: 'Gadget Lane', at: new Date(NOW - 9 * DAY).toISOString() }, high: { price: high, seller: 'Sound Point', at: new Date(NOW - DAY).toISOString() } });
  const dear = buyAdvice(data(undefined, { range: range(1720000, 1890000) }), NOW);
  assert.equal(dear.title, 'Rs700 above the lowest price in the last 30 days');
  assert.match(dear.lead, /Rs17,900 at Gadget Lane\. It was Rs17,200 at Gadget Lane on /);
  assert.equal(Math.round(dear.position), 41);
  assert.equal(buyAdvice(data(undefined, { range: range(1790000, 1890000, 6) }), NOW).title, 'Gadget Lane has the lowest price in the last 6 days');
  assert.equal(buyAdvice(data(undefined, { range: range(1790000, 1790000, 6) }), NOW).title, "The price hasn't moved in the last 6 days");
  assert.equal(buyAdvice(data([gone]), NOW).best, null);
  const d = data(undefined, { range: range(1720000, 1890000) });
  assert.match(targetNote(1800000, d, dear), /already sells it/);
  assert.match(targetNote(1750000, d, dear), /at least once in the last 30 days/);
  assert.match(targetNote(1700000, d, dear), /No watched shop was this cheap in the last 30 days/);
});

test('the shop table compares with one shop and marks old prices', () => {
  const rows = shopRows(data([lane, mine, gone, shop('Old', 1, { recent: false, at: new Date(NOW - 2 * DAY).toISOString() }), shop('New', null, { recent: false })]), mine, NOW);
  assert.deepEqual(rows.map((row) => row.gapText), ['Rs600 less', null, 'Rs1,100 less', 'Rs18,499.99 less', null]);
  assert.deepEqual(rows.map((row) => row.stockText.replace(/2 d\w*/, '2 days')), ['In stock', 'In stock', 'Sold out', 'Old price, seen 2 days ago', 'Not read yet']);
  assert.equal(decisionPath('9', 'buy'), '/client/ecommerce-monitors/9/decision?as=buy');
});

test('the Needs you list measures a move against the own shop', () => {
  const item = { kind: 'price_move', monitorKind: 'ecommerce', monitorId: 'x', name: 'Q30', seller: 'Gadget Lane', url: lane.url, at: lane.at,
    facts: { move: 'price_down', currency: 'PKR', fractionDigits: 2, before: 1850000, after: 1790000, now: 1790000, target: null, delivered: false, shops: [{ ...lane, isThis: true }, mine] } };
  const words = describeItem(item, NOW);
  assert.match(words.lead, /That is Rs600 below your price\./);
  assert.match(words.advice, /^Choose a new price, or keep yours/);
  const still = describeItem({ ...item, facts: { ...item.facts, shops: [{ ...mine, price: 1700000 }, { ...lane, isThis: true }] } }, NOW);
  assert.match(still.lead, /You are still Rs900 cheaper\./);
  assert.match(still.advice, /don't need to change/);
});
