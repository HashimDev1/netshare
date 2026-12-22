/** Words and small sums for the pages that read a whole website. */
const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export { count };

export const PAGE_CHOICES = [10, 25, 50, 100];
export const DEPTH_CHOICES = [
  { value: 0, label: "Only this page" },
  { value: 1, label: "This page and its links" },
  { value: 3, label: "Links up to 3 clicks away" },
  { value: 10, label: "Every link it can find" },
];

export const highestCost = (quote, pages) => (quote ? (pages + quote.extraPages) * quote.highestPerPage : null);
export const usualCost = (quote, pages) => (quote ? pages * quote.creditsPerPage : null);

export const withProtocol = (address) => (/^https?:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);

export function pathOf(url) {
  try {
    const { pathname, search } = new URL(url);
    return decodeURIComponent(`${pathname}${search}`) || "/";
  } catch { return url; }
}

/** "Rs7,990" for a price with a known currency, else the text of the page. */
export function priceText({ price, currency }) {
  const amount = Number(price);
  if (!currency || !Number.isFinite(amount)) return price;
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount).replace(/\s/g, ""); } catch { return `${currency} ${price}`; }
}

/** How far the reading went: pages by the number of clicks from the start page. */
export function clickLevels(pages) {
  const levels = [];
  for (const page of pages) levels[page.depth] = (levels[page.depth] || 0) + 1;
  const most = Math.max(...levels.filter(Boolean), 1);
  return Array.from(levels, (pagesAt, depth) => ({ depth, pages: pagesAt || 0, share: ((pagesAt || 0) / most) * 100, label: depth === 0 ? "Start page" : count(depth, "click") + " away" })).filter((level) => level.pages > 0);
}

export function describeWebsite(data) {
  if (data.state === "reading") return { tone: "info", label: "Reading", title: `Reading ${data.site}`, lead: "NetShare Cloud opens the pages one after the other. You can leave this page, it goes on by itself." };
  if (!data.pages) return { tone: "bad", label: "Not read", title: `NetShare could not read ${data.site}`, lead: `${data.problems[0]?.reason || "The website did not answer"}. Open the address in your browser to check it.` };
  const found = [count(data.pages, "page"), data.products.length ? count(data.products.length, "product") : null].filter(Boolean).join(" and ");
  return {
    tone: "good", label: "Done", title: `${found} from ${data.site}`,
    lead: data.notOpened > 0 ? `${count(data.notOpened, "more link was", "more links were")} found but not opened, because you asked for at most ${count(data.maxPages, "page")}${data.depth < 10 ? ` and ${count(data.depth, "click")}` : ""}.` : "Every page that NetShare found was opened.",
  };
}
