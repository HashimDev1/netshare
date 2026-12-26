/**
 * Reads the questions shoppers ask (delivery, returns, warranty) from the text of a shop's pages.
 *
 * Pure text rules, no guessing: an answer always comes with the line it was read from, and a page that
 * doesn't state something gives no answer. `value` is a number only when two shops can be compared by it.
 */
import { moneyIn } from './contentDiffEngine.js';

const LINE_LIMIT = 400;
const isHeading = (line) => line.startsWith('# ');
const shown = (line) => (isHeading(line) ? line.slice(2) : line);
const DAYS = { hour: 1 / 24, day: 1, week: 7, month: 30, year: 365 };
const plural = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;

const span = (line) => {
  const match = line.match(/\b(\d{1,3})\s*(?:-|–|—|to)\s*(\d{1,3})\s*(?:business |working |calendar )?(hour|day|week)s?\b/i);
  if (match) return { text: `${match[1]} to ${match[2]} ${match[3].toLowerCase()}s`, value: Number(match[2]) * DAYS[match[3].toLowerCase()] };
  const one = line.match(/\b(\d{1,3})[\s-]*(?:business |working |calendar )?(hour|day|week)s?\b/i);
  return one ? { text: plural(Number(one[1]), one[2].toLowerCase()), value: Number(one[1]) * DAYS[one[2].toLowerCase()] } : null;
};
const period = (line, units) => {
  const match = line.match(new RegExp(`\\b(\\d{1,3})[\\s-]*(?:business |working |calendar )?(${units})s?\\b`, 'i'));
  return match ? { text: plural(Number(match[1]), match[2].toLowerCase()), value: Number(match[1]) * DAYS[match[2].toLowerCase()] } : null;
};

const freeDelivery = (line) => {
  if (!/\bfree\b[\w\s-]{0,24}\b(?:delivery|shipping)\b|\b(?:delivery|shipping)\b[\w\s:-]{0,16}\bfree\b/i.test(line) || /\bfree returns?\b/i.test(line)) return null;
  if (/\bno(?:t)? free\b/i.test(line)) return { text: 'No', value: null };
  const [amount] = moneyIn(line);
  if (amount) return { text: `From ${amount.text}`, value: amount.amount, unit: amount.currency };
  return /\b(?:all|every|any) orders?\b|\bno minimum\b|\bnationwide\b|\beverything\b/i.test(line) ? { text: 'Every order', value: 0 } : { text: 'Yes', value: null };
};
const deliveryTime = (line) => {
  if (/\b(?:return|refund|exchange|warranty)/i.test(line)) return null;
  if (/\bsame[\s-]day\b/i.test(line)) return { text: 'Same day', value: 0 };
  if (/\bnext[\s-]day\b/i.test(line)) return { text: 'Next day', value: 1 };
  return span(line);
};
const returns = (line) => (/\b(?:no|not accept|don't accept|do not accept|without)\s+(?:any\s+)?(?:returns?|refunds?|exchanges?)\b|\bnon[\s-]?(?:returnable|refundable)\b|\b(?:all )?sales (?:are )?final\b/i.test(line)
  // How long the money takes is another question.
  ? { text: 'No returns', value: 0 } : /\b(?:process(?:ed|ing)?|credited|bank account)\b/i.test(line) ? null : period(line, 'day|week|month'));
const warranty = (line) => (/\b(?:no|without)\s+(?:any\s+)?(?:warranty|guarantee)\b/i.test(line) ? { text: 'No warranty', value: 0 } : period(line, 'day|week|month|year'));
const payOnDelivery = (line) => {
  if (/\b(?:no|not|don't|unavailable)\b.{0,30}\b(?:cash on delivery|cod)\b|\b(?:cash on delivery|cod)\b.{0,30}\b(?:not|unavailable)\b/i.test(line)) return { text: 'No', value: null };
  const [fee] = /\b(?:fee|charges?|extra)\b/i.test(line) ? moneyIn(line) : [];
  return { text: fee ? `Yes, ${fee.text} fee` : 'Yes', value: null };
};

/** better: which value is the stronger offer. topic: the line, or the heading above it, must be about this. */
export const QUESTIONS = Object.freeze([
  { id: 'free_delivery', topic: /\b(?:delivery|shipping)\b/i, read: freeDelivery, better: 'low' },
  { id: 'delivery_time', topic: /\b(?:deliver(?:y|ed|s)?|shipping|shipped|ships?|arrives?|dispatch(?:ed)?)\b/i, read: deliveryTime, better: 'low' },
  { id: 'returns', topic: /\b(?:returns?|returned|refunds?|exchanges?|money[\s-]back|sales are final|all sales final)\b/i, read: returns, better: 'high' },
  { id: 'warranty', topic: /\b(?:warranty|guarantee)\b/i, read: warranty, better: 'high' },
  { id: 'pay_on_delivery', topic: /\b(?:cash|pay(?:ment)?) on delivery\b|\bcod\b(?! liver)/i, read: payOnDelivery, better: null },
]);

const ownQuestion = ({ id, words }) => {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return { id, words, topic: { test: (line) => wanted.every((word) => line.toLowerCase().includes(word)) }, read: (line) => ({ text: line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line, value: null }), better: null };
};
export const questionsOf = (own = []) => [...QUESTIONS, ...own.map(ownQuestion)];

/** @returns {{ text, value, unit, line } | null} */
export const answerFrom = (text, question) => {
  const lines = String(text || '').split('\n').map((line) => line.slice(0, LINE_LIMIT));
  const said = (line) => {
    const found = question.read(shown(line));
    return found && { unit: null, ...found, line: shown(line) };
  };
  // A line that names the subject itself is safer than one that only stands under its heading.
  for (const line of lines) if (question.topic.test(shown(line))) { const found = said(line); if (found) return found; }
  if (question.words) return null;
  let heading = '';
  for (const line of lines) {
    if (isHeading(line)) heading = shown(line);
    else if (question.id !== 'free_delivery' && question.id !== 'pay_on_delivery' && question.topic.test(heading)) { const found = said(line); if (found) return found; }
  }
  return null;
};

/** How `other` compares with `own`: better | worse | same | null when they can't be compared. */
export const compareAnswers = (question, own, other) => {
  if (!question.better || own?.value == null || other?.value == null || (own.value && other.value && own.unit !== other.unit)) return null;
  if (own.value === other.value) return 'same';
  return (question.better === 'low') === (other.value < own.value) ? 'better' : 'worse';
};
