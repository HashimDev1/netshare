/** Words and choices for "Paste a link": what NetShare saw on the page, and which services fit it. */
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "shop.com/earbuds " becomes "https://shop.com/earbuds". Null when it can't be an address. */
export function readLink(text) {
  const value = String(text || "").trim();
  if (!value || /\s/.test(value)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return url.hostname.includes(".") ? url.href : null;
  } catch { return null; }
}

/** Several links can be pasted at once, one per line or with commas between them. */
export const splitLinks = (text) => [...new Set(String(text || "").split(/[\s,]+/).map((part) => part.trim()).filter(Boolean))];

const certificateFact = (certificate) => {
  if (!certificate) return null;
  if (!certificate.trusted) return { tone: "bad", text: certificate.problem === "expired" ? "Certificate has expired" : "Certificate is not trusted" };
  const days = certificate.daysRemaining;
  return { tone: days < 14 ? "warn" : "good", text: `Certificate valid for ${plural(days, "day")}` };
};

/** Short facts under the title. Only what was measured on this visit. */
export function linkFacts(preview) {
  return [
    preview.kind === "closed" ? { tone: "bad", text: "Page can't be read" } : preview.answerMs != null ? { tone: preview.answerMs > 3000 ? "warn" : "good", text: `Answered in ${preview.answerMs < 1000 ? `${preview.answerMs} ms` : `${(preview.answerMs / 1000).toFixed(1)} s`}` } : null,
    certificateFact(preview.certificate),
    preview.linkCount ? { text: plural(preview.linkCount, "link") } : null,
    preview.pictures?.length ? { text: plural(preview.pictures.length, "picture") } : null,
    preview.videos?.length ? { text: plural(preview.videos.length, "video") } : null,
  ].filter(Boolean);
}

const to = (path, params) => `${path}?${new URLSearchParams(params)}`;

/** The services that fit this page, the most useful first. */
export function linkActions(preview) {
  const { url, kind } = preview;
  const secure = url.startsWith("https:");
  const all = {
    prices: { id: "prices", title: kind === "product" ? "Watch this price" : "Watch these prices", text: kind === "product" ? "Get told when the price or the stock changes, and add other shops to compare." : "Choose products and get told when a price or the stock changes.", to: to("/client/ecommerce-monitors/add", { url }) },
    changes: { id: "changes", title: "Watch for changes", text: "See what was added, removed or rewritten on this page.", to: to("/client/content-monitors/new", { targetUrl: url }) },
    uptime: { id: "uptime", title: "Watch if it is online", text: "Get told when the page goes down or becomes slow.", to: to("/client/uptime-monitors/new", { targetUrl: url }) },
    data: { id: "data", title: "Get the whole website", text: "Follow the links and download pages, products and pictures as tables.", to: to("/client/website-data", { url }) },
    certificate: { id: "certificate", title: "Watch the certificate", text: "Get told before the secure connection expires.", to: to("/client/ssl-monitors/new", { targetUrl: url }) },
    speed: { id: "speed", title: "Test the speed", text: "Measure how fast the page loads.", to: to("/client/submit-task", { serviceType: "performance_testing", targetUrl: url }) },
    access: { id: "access", title: "Test accessibility", text: "Find what makes the page hard to use for people with a disability.", to: to("/client/submit-task", { serviceType: "accessibility_testing", targetUrl: url }) },
  };
  const order = {
    shop: ["prices", "data", "changes", "uptime", "certificate", "speed"], product: ["prices", "changes", "uptime", "data", "certificate", "speed"],
    page: ["changes", "uptime", "data", "certificate", "speed", "access"], file: ["uptime", "certificate"], closed: ["uptime", "certificate"],
  }[kind] || ["uptime"];
  return order.filter((id) => id !== "certificate" || secure).map((id) => all[id]);
}

export function describeLink(preview) {
  if (preview.kind === "closed") return { title: preview.site, lead: `${preview.problem} You can still watch the address.` };
  if (preview.kind === "file") return { title: preview.site, lead: `This link opens a file (${preview.contentType}), not a web page.` };
  return { title: preview.title || preview.site, lead: preview.description };
}

export const galleryTitle = (preview) => (preview.moreProducts ? `The first ${plural(preview.productCount, "product")} of this shop` : `${plural(preview.productCount, "product")} on this page`);
