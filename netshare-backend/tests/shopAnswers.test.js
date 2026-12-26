import { describe, expect, it } from 'vitest';
import { answerFrom, compareAnswers, questionsOf } from '../services/shopAnswers.js';
import { policyLinks } from '../services/rivalBoardService.js';

const questions = questionsOf();
const ask = (id, text) => answerFrom(text, questions.find((question) => question.id === id));

describe('answers read from a shop page', () => {
  it.each([
    ['free_delivery', 'Free delivery on orders over Rs 3,000 across Pakistan', 'From Rs 3,000', 3000],
    ['free_delivery', 'Shipping: free on all orders', 'Every order', 0],
    ['free_delivery', 'Free shipping', 'Yes', null],
    ['delivery_time', 'Orders are delivered in 2 to 4 working days.', '2 to 4 days', 4],
    ['delivery_time', 'We ship within 24 hours', '24 hours', 1],
    ['returns', 'Return any item in 14 days', '14 days', 14],
    ['returns', 'All sales are final', 'No returns', 0],
    ['warranty', 'Every watch has a 1-year warranty', '1 year', 365],
    ['pay_on_delivery', 'Cash on delivery is available with a Rs 100 fee', 'Yes, Rs 100 fee', null],
    ['pay_on_delivery', 'COD is not available for custom orders', 'No', null],
  ])('%s: %s', (id, line, text, value) => {
    expect(ask(id, line)).toMatchObject({ text, value, line });
  });

  it('uses the heading when the line alone does not name the subject', () => {
    expect(ask('returns', '# Returns\nContact us within 7 days to send it back.')).toMatchObject({ text: '7 days', line: 'Contact us within 7 days to send it back.' });
  });

  it('gives no answer when the page does not state one', () => {
    expect(ask('returns', '# Returns\nRefunds are processed in 5 days')).toBeNull();
    expect(ask('delivery_time', 'Returns are free within 30 days of delivery')).toBeNull();
    expect(ask('warranty', '')).toBeNull();
    expect(ask('pay_on_delivery', 'Pay by card')).toBeNull();
  });

  it('finds the client\'s own words', () => {
    const [own] = questionsOf([{ id: 'own_1', words: 'gift wrapping' }]).slice(-1);
    expect(answerFrom('Shoes\nGift wrapping costs Rs 200', own)).toMatchObject({ text: 'Gift wrapping costs Rs 200' });
    expect(answerFrom('Shoes', own)).toBeNull();
  });

  it('compares only what can be compared', () => {
    const [free] = questions;
    const from = (value, unit = 'PKR') => ({ value, unit });
    expect(compareAnswers(free, from(3000), from(2000))).toBe('better');
    expect(compareAnswers(free, from(3000), from(5000))).toBe('worse');
    expect(compareAnswers(free, from(3000), from(0, null))).toBe('better');
    expect(compareAnswers(free, from(3000), from(20, 'USD'))).toBeNull();
    expect(compareAnswers(free, null, from(20))).toBeNull();
    expect(compareAnswers(questions.find((question) => question.id === 'returns'), from(7, null), from(14, null))).toBe('better');
  });

  it('finds the pages where shops keep these answers', () => {
    const html = '<a href="/cart">Cart</a><a href="/pages/shipping-policy">Shipping</a><a href="/policies/refund-policy">Refund policy</a><a href="https://other.com/warranty">Warranty</a><a href="/faq">FAQs</a>';
    expect(policyLinks(html, 'https://shop.example.com/').map((page) => [page.kind, page.url])).toEqual([
      ['delivery', 'https://shop.example.com/pages/shipping-policy'], ['returns', 'https://shop.example.com/policies/refund-policy'], ['help', 'https://shop.example.com/faq'],
    ]);
  });
});
