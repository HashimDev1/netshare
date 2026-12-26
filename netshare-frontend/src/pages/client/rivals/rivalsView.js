/** Words for the rival board. The server sends answers with the sentence they were read from; nothing is filled in here. */
const listOf = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

const QUESTIONS = {
  free_delivery: { label: "Free delivery", offer: "free delivery offer", best: "You deliver free earlier than every other shop here." },
  delivery_time: { label: "Delivery time", offer: "delivery time", best: "You deliver faster than every other shop here." },
  returns: { label: "Returns", offer: "return time", best: "You give the longest time for returns." },
  warranty: { label: "Warranty", offer: "warranty", best: "You give the longest warranty." },
  pay_on_delivery: { label: "Pay on delivery" },
};
export const questionLabel = (question) => QUESTIONS[question.id]?.label || question.words.charAt(0).toUpperCase() + question.words.slice(1);

export const PAGE_KINDS = { home: "Home page", delivery: "Delivery", returns: "Returns", warranty: "Warranty", payment: "Payment", help: "Help and questions" };

/** What stands in a cell without an answer. */
export const emptyCell = (site) => (!site.pages.length ? "No page watched" : site.waiting ? "Reading now" : site.pages.every((page) => !page.read) ? "Could not read it" : "Not on these pages");

/** Where the client's shop loses and wins, from answers that can be compared. */
export function comeOut(board) {
  const own = board.sites.findIndex((site) => site.isOwn);
  if (own < 0) return { loses: [], wins: [] };
  const loses = [];
  const wins = [];
  for (const question of board.questions) {
    const mine = question.answers[own];
    const compared = question.answers.map((answer, index) => ({ answer, site: board.sites[index].site })).filter((entry) => entry.answer?.versus);
    const better = compared.filter((entry) => entry.answer.versus === "better");
    if (better.length) {
      loses.push({ id: question.id, offer: QUESTIONS[question.id].offer, sites: better.map((entry) => entry.site), text: `${questionLabel(question)}: ${listOf(better.map((entry) => `${entry.site} has "${lower(entry.answer.text)}"`))}. You have "${lower(mine.text)}".` });
    } else if (compared.length && compared.every((entry) => entry.answer.versus === "worse")) {
      wins.push({ id: question.id, text: `${QUESTIONS[question.id].best} Your product pages can say so.` });
    }
  }
  return { loses, wins };
}

/** @returns {{ title, lead }} */
export function describeBoard(board) {
  const rivals = board.sites.filter((site) => !site.isOwn);
  const { loses, wins } = comeOut(board);
  const changed = board.questions.reduce((sum, question) => sum + question.answers.filter((answer) => answer?.before).length, 0);
  const lead = `NetShare reads the same answers from every shop once a day. ${changed ? `${plural(changed, "answer")} changed this week.` : "No answer changed this week."}`;
  if (!rivals.length) return { title: "Add a rival to compare with", lead: "NetShare reads the same answers from every shop, side by side." };
  if (!board.ownSite) return { title: "Add your own shop to see where you stand", lead };
  const worst = [...loses].sort((a, b) => b.sites.length - a.sites.length)[0];
  if (worst) {
    const who = worst.sites.length <= 2 ? listOf(worst.sites) : `${worst.sites.length} rivals`;
    return { title: `${who} ${worst.sites.length === 1 ? "beats" : "beat"} your ${worst.offer}`, lead };
  }
  return { title: wins.length ? "No rival beats you on these questions" : board.sites.some((site) => site.waiting) ? "NetShare is reading the shops now" : "Not enough answers to compare yet", lead };
}

export const cost = ({ pages, creditsPerCheck, checks }) => pages * creditsPerCheck * checks;
