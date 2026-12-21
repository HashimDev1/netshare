/**
 * Decides from two shop titles whether they name the same product. Shops word titles differently, so only the
 * words that identify a product count: its model codes and words such as "Pro" or "NC". Brand, colour and
 * descriptions ("true wireless earbuds") must not decide it. When in doubt the answer is no.
 */
const MODEL_WORDS = new Set(['pro', 'max', 'plus', 'mini', 'ultra', 'lite', 'air', 'nc', 'anc', 'se', 'fe', 'active', 'neo', 'note', 'slim', 'edge', 'fold', 'flip', 'gt', 'xl', 'elite', 'prime']);
const FILLER = new Set(['the', 'and', 'for', 'with', 'from', 'by', 'in', 'of', 'new', 'original', 'official', 'online', 'price', 'pakistan', 'best', 'buy',
  'true', 'wireless', 'bluetooth', 'earbuds', 'earbud', 'earphones', 'earphone', 'headphones', 'headphone', 'headset', 'tws', 'buds', 'noise', 'cancelling', 'canceling', 'cancellation',
  'black', 'white', 'blue', 'green', 'pink', 'red', 'grey', 'gray', 'silver', 'gold', 'purple', 'beige', 'usb', 'type', 'warranty', 'edition', 'series', 'version', 'smart', 'phone', 'mobile']);
const SPEC = /^\d+(?:\.\d+)?(?:db|mm|mah|hz|khz|w|kw|v|h|hrs?|hours?|m|cm|inch|in|x|k|mp|year|years|g|kg|ml|l)$/;
const SIZE = /^\d+(?:gb|tb|mb)$/;

const wordsOf = (title) => String(title || '')
  .toLowerCase()
  .replace(/active noise[- ]cancell?(?:ing|ation)|noise[- ]cancell?(?:ing|ation)/g, ' anc ')
  .replace(/\b(\d+)\s+(gb|tb|mb|mm|mah|db|hz)\b/g, '$1$2')
  .replace(/([a-z])[- ](?=\d)/g, '$1 ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim().split(' ').filter(Boolean);

const describe = (title) => {
  const words = wordsOf(title);
  const codes = new Set(words.filter((word) => /\d/.test(word) && !SPEC.test(word) && !SIZE.test(word)));
  // "Air5" and "Air 5" are the same name.
  const joined = [...codes].map((code) => code.replace(/^([a-z]+)(\d+)$/, (whole, name, number) => (MODEL_WORDS.has(name) ? `${name} ${number}` : whole)));
  const spread = joined.flatMap((code) => code.split(' '));
  const models = new Set([...words.filter((word) => MODEL_WORDS.has(word)), ...spread.filter((word) => MODEL_WORDS.has(word))]);
  // "NC" and "ANC" say the same.
  if (models.delete('nc')) models.add('anc');
  return {
    codes: new Set(spread.filter((word) => /\d/.test(word))),
    models,
    sizes: new Set(words.filter((word) => SIZE.test(word))),
    names: new Set(words.filter((word) => !/\d/.test(word) && word.length > 1 && !FILLER.has(word) && !MODEL_WORDS.has(word))),
  };
};

/** "A3949H12": a maker's part number. Many shops leave it out. */
const PART_NUMBER = /^[a-z]{0,3}\d{4,}[a-z0-9]*$/;
const withoutPartNumbers = (codes, other) => {
  const kept = new Set([...codes].filter((code) => other.has(code) || !PART_NUMBER.test(code)));
  return kept.size ? kept : codes;
};

const same = (a, b) => a.size === b.size && [...a].every((entry) => b.has(entry));

export const isSameProductName = (first, second) => {
  const [a, b] = [describe(first), describe(second)];
  if (!same(withoutPartNumbers(a.codes, b.codes), withoutPartNumbers(b.codes, a.codes))) return false;
  if (a.sizes.size && b.sizes.size && !same(a.sizes, b.sizes)) return false;
  const shared = [...a.names].filter((word) => b.names.has(word)).length;
  if (!shared) return false;
  // "R50i" and "R50i NC" are two products.
  if (!same(a.models, b.models)) return false;
  const smaller = Math.min(a.names.size, b.names.size);
  return a.codes.size ? shared / smaller >= 0.5 : shared === smaller && smaller >= 2;
};

const nameKey = (value) => String(value || '').trim().toLowerCase();
const titleOf = (monitor) => monitor.extractedTitle || monitor.productName;

/**
 * Gives monitors of the same product the same `productGroupName`, so that shops are compared even when the
 * client saved them in different projects or typed different names. The oldest monitor gives the name.
 * Returns copies, in the order given.
 */
export const withSharedProductNames = (monitors = []) => {
  const products = [];
  const shared = new Map();
  const oldestFirst = [...monitors].sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  for (const monitor of oldestFirst) {
    const own = monitor.productGroupName || monitor.productName;
    // A client who marked it as a different product has the last word.
    const apart = monitor.matchReviewedByClient && monitor.matchStatus === 'different';
    let product = products.find((entry) => entry.keys.has(nameKey(own)))
      || (apart ? null : products.find((entry) => entry.titles.some((title) => isSameProductName(title, titleOf(monitor)))));
    if (!product) {
      product = { name: own, keys: new Set(), titles: [] };
      products.push(product);
    }
    product.keys.add(nameKey(own));
    if (!apart) product.titles.push(titleOf(monitor));
    shared.set(monitor, product.name);
  }
  return monitors.map((monitor) => ({ ...monitor, productGroupName: shared.get(monitor) }));
};
