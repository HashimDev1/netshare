import { describe, expect, it } from 'vitest';
import { comparableHash, comparisonKey, diffLines, linesToText, matchKeywords, pageToLines } from '../services/contentDiffEngine.js';
import { classifyContentChange, normalizeComparableText } from '../services/contentChangeMonitorService.js';

const pricing = ({ pro = '$29', tiers = '', intro = 'Simple plans for teams of every size. Change or cancel at any time.', updated = 'December 1, 2026', gap = ' ' } = {}) => `
  <html><head><title>x</title></head><body><nav><a href="/">Home</a></nav><main>
  <h1>Plans and pricing</h1><p>${intro.split(' ').join(gap)}</p><h2>Plans</h2>
  <ul><li><strong>Starter</strong>${gap}$9 per month, 1 user</li><li><strong>Pro</strong>${gap}${pro} per month, up to 5 users</li>${tiers}</ul>
  <p>Last updated: ${updated}</p></main></body></html>`;

const story = (rank, title, points, ago) => `
  <tr class="athing"><td class="title"><span class="rank">${rank}.</span></td><td class="votelinks"><a></a></td>
  <td class="title"><span class="titleline"><a href="x">${title}</a> <span>(<a>site.com</a>)</span></span></td></tr>
  <tr><td colspan="2"></td><td class="subtext"><span>${points} points by <a>user${rank}</a> <span>${ago}</span> | <a>hide</a> | <a>${points * 2} comments</a></span></td></tr>`;
const feed = (rows) => `<html><body><center><table><tr><td><table>${rows.join('')}</table></td></tr></table></center></body></html>`;

describe('page text', () => {
  it('writes one line per block, keeps names next to prices and marks headings', () => {
    expect(pageToLines(pricing())).toEqual([
      '# Plans and pricing', 'Simple plans for teams of every size. Change or cancel at any time.', '# Plans',
      'Starter $9 per month, 1 user', 'Pro $29 per month, up to 5 users', 'Last updated: December 1, 2026',
    ]);
    expect(pageToLines('<table><tr><td>Pro</td><td>$29</td></tr></table>')).toEqual(['Pro · $29']);
  });

  it('keeps question marks and removes only tracking parameters', () => {
    expect(pageToLines('<p>What are your predictions for 2027?</p><p>A unified theory? (2010)</p>')).toEqual(['What are your predictions for 2027?', 'A unified theory? (2010)']);
    expect(pageToLines('<p>See https://a.com/x?utm_source=n&amp;id=5 and /y?fbclid=1</p>')).toEqual(['See https://a.com/x?id=5 and /y']);
  });

  it('is stable when stored text is read again', () => {
    const text = normalizeComparableText(pricing());
    expect(normalizeComparableText(text)).toBe(text);
  });
});

describe('noise', () => {
  it.each([
    ['whitespace', pricing({ gap: '\n\n   \t ' })],
    ['a date', pricing({ updated: 'December 22, 2026' })],
  ])('%s is not a change', (_name, page) => {
    expect(classifyContentChange(pricing(), page)).toMatchObject({ visualOrNoiseOnly: true, importance: 'low', diffHunks: [] });
    expect(comparableHash(normalizeComparableText(page))).toBe(comparableHash(normalizeComparableText(pricing())));
  });

  it('reports a date only when asked to', () => {
    const result = classifyContentChange(pricing(), pricing({ updated: 'December 22, 2026' }), '', { literal: true });
    expect(result.diffHunks).toHaveLength(1);
  });

  it('ignores activity counters but keeps real content with numbers', () => {
    expect(comparisonKey('123 points by ana 3 hours ago | hide | 45 comments')).toBe('');
    expect(comparisonKey('Pro $29 per month')).toContain('$29');
    expect(comparisonKey('Room for 5 users')).toContain('5');
  });
});

describe('edits', () => {
  it('price change: one hunk, high importance, readable headline', () => {
    const result = classifyContentChange(pricing(), pricing({ pro: '$35' }));
    expect(result).toMatchObject({ category: 'Pricing', importance: 'high', headline: 'Pro price raised from $29 to $35 (+20.7%)', addedCount: 1, removedCount: 1 });
    expect(result.diffHunks).toEqual([{
      type: 'modified', before: 'Pro $29 per month, up to 5 users', after: 'Pro $35 per month, up to 5 users',
      section: 'Plans', contextBefore: 'Starter $9 per month, 1 user', contextAfter: 'Last updated: December 1, 2026',
    }]);
  });

  it('new tier: one added line', () => {
    const result = classifyContentChange(pricing(), pricing({ tiers: '<li><strong>Team</strong> $79 per month, up to 20 users</li>' }));
    expect(result).toMatchObject({ category: 'Pricing', importance: 'high', priceDelta: null, headline: 'New price listed: "Team $79 per month, up to 20 users"' });
    expect(result.diffHunks.map((hunk) => hunk.type)).toEqual(['added']);
  });

  it('reworded paragraph: low importance even though it mentions plans', () => {
    const result = classifyContentChange(pricing(), pricing({ intro: 'Clear plans for teams of every size. Change or cancel whenever you like.' }));
    expect(result).toMatchObject({ importance: 'low', category: 'Other content', headline: 'Wording changed under "Plans and pricing"' });
    expect(result.diffHunks).toHaveLength(1);
  });

  it('an amount inside a sentence is a pricing change', () => {
    expect(classifyContentChange('<p>Orders above Rs. 3,000 now ship free inside Lahore.</p>', '<p>Orders above Rs. 2,500 now ship free inside Lahore.</p>')).toMatchObject({
      category: 'Pricing', importance: 'high', headline: 'Amount lowered from Rs. 3,000 to Rs. 2,500 (−16.7%)',
      meaningfulSummary: 'An amount went from Rs. 3,000 to Rs. 2,500 in "Orders above Rs. 2,500 now ship free inside Lahore".',
    });
  });

  it('a counter in the text is a number change, not a wording change', () => {
    const page = (count) => `<p>${count} articles in English</p><p>Welcome</p>`;
    expect(classifyContentChange(page('7,281,803'), page('7,281,786'))).toMatchObject({
      importance: 'low', headline: 'Number changed from 7,281,803 to 7,281,786: "7,281,786 articles in English"',
    });
  });

  it('stock change is high importance', () => {
    expect(classifyContentChange('<p>In stock</p><p>Blue lamp</p>', '<p>Out of stock</p><p>Blue lamp</p>')).toMatchObject({ category: 'Availability', importance: 'high' });
  });

  it('matches whole keywords only', () => {
    expect(matchKeywords('The article starts', ['art'])).toEqual([]);
    const result = classifyContentChange('<p>Old line of text</p>', '<p>Old line of text</p><p>Moon landing revisited</p>', '', { watchKeywords: ['moon', 'art'] });
    expect(result).toMatchObject({ matchedKeywords: ['moon'], importance: 'high' });
  });
});

describe('news feed', () => {
  const before = feed([story(1, 'Alpha database released', 100, '1 hour ago'), story(2, 'Beta compiler explained', 90, '2 hours ago'), story(3, 'Startup raises $50M to fix plans', 80, '3 hours ago')]);

  it('new ranks, points and ages are noise', () => {
    const after = feed([story(1, 'Beta compiler explained', 140, '3 hours ago'), story(2, 'Alpha database released', 130, '2 hours ago'), story(3, 'Startup raises $50M to fix plans', 81, '4 hours ago')]);
    expect(classifyContentChange(before, after)).toMatchObject({ visualOrNoiseOnly: true });
  });

  it('a new story gives one readable hunk, not a page rewrite', () => {
    const after = feed([story(1, 'Gamma editor launches', 10, '5 minutes ago'), story(2, 'Alpha database released', 130, '2 hours ago'), story(3, 'Beta compiler explained', 91, '3 hours ago')]);
    const result = classifyContentChange(before, after);
    expect(result.diffHunks.map(({ type, before: b, after: a }) => [type, b || a])).toEqual([
      ['added', 'Gamma editor launches (site.com)'], ['removed', 'Startup raises $50M to fix plans (site.com)'],
    ]);
    expect(result.category).not.toBe('Pricing');
  });
});

describe('diffLines', () => {
  it('reports edits in page order', () => {
    const before = ['Starter plan $9', 'Pro plan $29', 'Team plan costs a lot and has support', 'End'].join('\n');
    const after = ['Starter plan $12', 'Pro plan $39', 'End'].join('\n');
    expect(diffLines(before, after).map((hunk) => hunk.before)).toEqual(['Starter plan $9', 'Pro plan $29', 'Team plan costs a lot and has support']);
  });

  it('does not report moved lines and pairs edits within their own block', () => {
    expect(diffLines('a one\nb two\nc three', 'c three\na one\nb two')).toEqual([]);
    const hunks = diffLines(linesToText(['# A', 'Red shoes cost 10', 'Same', '# B', 'Blue hats cost 20']), linesToText(['# A', 'Red shoes cost 12', 'Same', '# B', 'Blue hats cost 25']));
    expect(hunks.map((hunk) => [hunk.type, hunk.section, hunk.after])).toEqual([['modified', 'A', 'Red shoes cost 12'], ['modified', 'B', 'Blue hats cost 25']]);
  });
});
