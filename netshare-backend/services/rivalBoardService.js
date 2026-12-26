/**
 * Rival board: the same shopper questions, answered by every shop from its own pages, side by side.
 *
 * The answers come from the pages the client watches with the content change service, so the board is as fresh as
 * the last check and needs no extra requests. What a shop doesn't state stays empty.
 */
import * as cheerio from 'cheerio';
import ContentChangeMonitor from '../models/ContentChangeMonitor.js';
import ContentChangeRun from '../models/ContentChangeRun.js';
import RivalBoard from '../models/RivalBoard.js';
import { openSite } from './catalogScanService.js';
import { createContentChangeProject } from './contentChangeMonitorService.js';
import { estimateTaskPrice } from './pricingService.js';
import { canonicalizeUrl } from './intelligenceUrlService.js';
import { answerFrom, compareAnswers, questionsOf } from './shopAnswers.js';

export const BOARD_LIMITS = Object.freeze({ sites: 6, pagesPerSite: 5, questions: 6, changedDays: 7, checks: 90 });

const DAY_MS = 24 * 60 * 60_000;
const READ = ['first_observation', 'no_change', 'changed'];
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return null; } };

const pagesOf = (clientId) => ContentChangeMonitor.find({ clientId, deletedAt: null, status: { $ne: 'cancelled' } })
  .select('targetUrl status lastNormalizedText lastRunAt lastErrorReason inFlightRuns scheduledRuns createdAt').sort({ createdAt: 1 }).lean();
const firstAnswer = (pages, question, textOf) => {
  for (const page of pages) {
    const found = answerFrom(textOf(page), question);
    if (found) return { ...found, url: page.targetUrl, monitorId: String(page._id) };
  }
  return null;
};

/** The text a page had a week ago, or at its first check when it is watched for less. */
const olderTexts = async (pages, now) => {
  const cutoff = new Date(now - BOARD_LIMITS.changedDays * DAY_MS);
  const entries = await Promise.all(pages.map(async (page) => {
    const query = { monitorId: page._id, status: { $in: READ } };
    const run = await ContentChangeRun.findOne({ ...query, completedAt: { $lte: cutoff } }).sort({ sequence: -1 }).select('normalizedPreview').lean()
      || await ContentChangeRun.findOne(query).sort({ sequence: 1 }).select('normalizedPreview').lean();
    return [String(page._id), run?.normalizedPreview || ''];
  }));
  return new Map(entries);
};

export const readRivalBoard = async ({ clientId, now = Date.now() }) => {
  const [board, pages] = await Promise.all([RivalBoard.findOne({ clientId }).lean(), pagesOf(clientId)]);
  const sites = board?.sites || [];
  const ownSite = board?.ownSite || null;
  const bySite = new Map();
  for (const page of pages) bySite.set(siteOf(page.targetUrl), [...(bySite.get(siteOf(page.targetUrl)) || []), page]);
  const shownPages = sites.flatMap((site) => bySite.get(site) || []);
  const older = await olderTexts(shownPages, now);
  const questions = questionsOf(board?.questions);
  // The client's own shop always comes first.
  const ordered = [...sites].sort((a, b) => Number(b === ownSite) - Number(a === ownSite));
  const answers = (site) => {
    const own = bySite.get(site) || [];
    return new Map(questions.map((question) => {
      const current = firstAnswer(own, question, (page) => page.lastNormalizedText);
      // Only the same page can tell that an answer changed.
      const before = current && answerFrom(older.get(current.monitorId), question);
      return [question.id, current && { ...current, before: before && before.text !== current.text ? before.text : null }];
    }));
  };
  const read = new Map(ordered.map((site) => [site, answers(site)]));
  const mine = ownSite ? read.get(ownSite) : null;
  return {
    ownSite,
    sites: ordered.map((site) => {
      const watched = bySite.get(site) || [];
      const times = watched.map((page) => new Date(page.lastRunAt ?? NaN).getTime()).filter(Number.isFinite);
      return {
        site, isOwn: site === ownSite, pages: watched.map((page) => ({ monitorId: String(page._id), url: page.targetUrl, read: Boolean(page.lastNormalizedText), problem: Boolean(page.lastErrorReason) })),
        readAt: times.length ? new Date(Math.max(...times)) : null, waiting: watched.some((page) => page.status === 'active' && !page.lastNormalizedText && !page.lastErrorReason),
      };
    }),
    questions: questions.map((question) => ({
      id: question.id, words: question.words || null,
      answers: ordered.map((site) => {
        const answer = read.get(site).get(question.id);
        if (!answer) return null;
        const { text, value, unit, line, url, before } = answer;
        return { text, value, unit, line, url, before, versus: mine && site !== ownSite ? compareAnswers(question, mine.get(question.id), answer) : null };
      }),
    })),
    // Shops the client already watches, ready to be put on the board.
    more: [...bySite.keys()].filter((site) => site && !sites.includes(site)).slice(0, 12),
    limits: { sites: BOARD_LIMITS.sites, questions: BOARD_LIMITS.questions },
  };
};

const cleanSite = (value) => {
  const text = String(value || '').trim();
  return text && text.length <= 255 ? siteOf(/^https?:\/\//i.test(text) ? text : `https://${text}`) : null;
};

/** One change at a time: { own }, { show }, { hide }, { ask } or { drop }. */
export const updateRivalBoard = async ({ clientId, change, now = Date.now() }) => {
  const board = await RivalBoard.findOne({ clientId }) || new RivalBoard({ clientId });
  const { own, show, hide, ask, drop } = change || {};
  const put = (value) => {
    const site = cleanSite(value);
    if (!site) throw fail('Choose a shop');
    if (!board.sites.includes(site) && board.sites.length >= BOARD_LIMITS.sites) throw fail(`The board holds up to ${BOARD_LIMITS.sites} shops. Take one off first.`);
    if (!board.sites.includes(site)) board.sites.push(site);
    return site;
  };
  if (own !== undefined) board.ownSite = put(own);
  else if (show !== undefined) put(show);
  else if (hide !== undefined) {
    const site = cleanSite(hide);
    board.sites = board.sites.filter((entry) => entry !== site);
    if (board.ownSite === site) board.ownSite = null;
  } else if (ask !== undefined) {
    const words = typeof ask === 'string' ? ask.replace(/\s+/g, ' ').trim().toLowerCase() : '';
    if (words.length < 3 || words.length > 60) throw fail('Type one to four words that would stand on the page, for example "gift wrapping"');
    if (board.questions.some((question) => question.words === words)) throw fail('This question is on the board already');
    if (board.questions.length >= BOARD_LIMITS.questions) throw fail(`You can add up to ${BOARD_LIMITS.questions} questions of your own`);
    board.questions.push({ id: `own_${now.toString(36)}`, words });
  } else if (drop !== undefined) board.questions = board.questions.filter((question) => question.id !== drop);
  else throw fail('Choose what to change');
  await board.save();
  return readRivalBoard({ clientId, now });
};

const PAGE_KINDS = [
  ['delivery', /\b(?:shipping|delivery|deliveries)\b/i], ['returns', /\b(?:returns?|refunds?|exchanges?)\b/i], ['warranty', /\b(?:warranty|guarantee)\b/i],
  ['payment', /\b(?:payments?|cash on delivery|cod)\b/i], ['help', /\b(?:faqs?|help|customer (?:care|service)|terms)\b/i],
];

/** The pages of a shop where these answers usually stand: one of each kind, and the home page. */
export const policyLinks = (html, baseUrl) => {
  const $ = cheerio.load(html);
  const host = siteOf(baseUrl);
  const links = $('a[href]').toArray().map((el) => ({ url: canonicalizeUrl(String($(el).attr('href') || ''), baseUrl), text: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80) }))
    .filter((link) => link.url?.startsWith('https:') && siteOf(link.url) === host && !/\.(?:pdf|jpe?g|png|zip)$/i.test(new URL(link.url).pathname));
  const found = new Map();
  for (const [kind, words] of PAGE_KINDS) {
    if (found.size >= BOARD_LIMITS.pagesPerSite - 1) break;
    const link = links.find((entry) => !found.has(entry.url) && (words.test(entry.text) || words.test(new URL(entry.url).pathname.replace(/[-_/]+/g, ' '))));
    if (link) found.set(link.url, { url: link.url, kind, title: link.text || null });
  }
  return [...found.values()];
};

export const findShopPages = async ({ url }) => {
  if (!String(url || '').trim()) throw fail('Paste the address of a shop first');
  const site = await openSite(String(url).trim());
  const home = await site.open(new URL('/', site.url).toString());
  const start = canonicalizeUrl(home.url, home.url);
  if (!start?.startsWith('https:')) throw fail('NetShare can only watch shops with a secure (https) address.');
  const pages = policyLinks(home.text, home.url).filter((page) => page.url !== start && site.allows(page.url));
  const { quote } = await estimateTaskPrice({ targetRegion: 'Cloud', executionLimit: 1, executionMode: 'cloud' });
  return { site: siteOf(home.url), creditsPerCheck: quote.totalCredits, checks: BOARD_LIMITS.checks, pages: [{ url: start, kind: 'home', title: null }, ...pages] };
};

/** Watches the chosen pages of a shop once a day and puts the shop on the board. */
export const addShop = async ({ clientId, pages, own = false, idempotencyKey = null }) => {
  const urls = [...new Set((Array.isArray(pages) ? pages : []).map((page) => String(page || '').trim()).filter(Boolean))];
  const site = siteOf(urls[0]);
  if (!site || urls.length > BOARD_LIMITS.pagesPerSite || urls.some((url) => siteOf(url) !== site)) throw fail(`Choose 1 to ${BOARD_LIMITS.pagesPerSite} pages of one shop`);
  const board = await RivalBoard.findOne({ clientId }).lean();
  if (board && !board.sites.includes(site) && board.sites.length >= BOARD_LIMITS.sites) throw fail(`The board holds up to ${BOARD_LIMITS.sites} shops. Take one off first.`);
  const watched = new Set((await pagesOf(clientId)).filter((page) => ['active', 'paused'].includes(page.status)).map((page) => canonicalizeUrl(page.targetUrl, page.targetUrl)));
  const fresh = urls.filter((url) => !watched.has(canonicalizeUrl(url, url)));
  if (fresh.length) {
    await createContentChangeProject({
      clientId, idempotencyKey,
      input: { name: site.slice(0, 80), targetUrls: fresh, targetRegions: ['Cloud'], objectiveCategory: 'policy_changes', intervalMinutes: 1440, maxRunsPerMonitor: BOARD_LIMITS.checks },
    });
  }
  return updateRivalBoard({ clientId, change: own ? { own: site } : { show: site } });
};
