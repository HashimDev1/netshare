import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractPublicDocument, inspectPreviewHtml, sanitizeHtmlForPreview } from "./publicDataFetchView.js";

describe("Reader View semantic extraction & preview safety", () => {
  it("preserves headings, nested ordered/unordered lists, tables, blockquotes, code blocks, inline links, and resolved images", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>NetShare Architecture Notes</title>
          <meta name="description" content="Distributed residential routing design." />
          <meta name="author" content="Engineering Team" />
        </head>
        <body>
          <nav><a href="/login">Sign in</a></nav>
          <article>
            <h1>NetShare Architecture Notes</h1>
            <p>Visit the <a href="/docs/routing">routing guide</a> and read <strong>critical</strong> <code>TUN</code> rules.</p>
            <h2>Execution Phases</h2>
            <ol>
              <li>Task creation
                <ul>
                  <li>Validate URL</li>
                  <li>Reserve credits</li>
                </ul>
              </li>
              <li>Node settlement</li>
            </ol>
            <blockquote>Residential nodes must route packets over the bound VPN interface.</blockquote>
            <pre><code class="language-dart">await socket.connect();</code></pre>
            <table>
              <caption>Region pricing</caption>
              <tr><th>Region</th><th>Credits</th></tr>
              <tr><td>Pakistan</td><td>8</td></tr>
            </table>
            <figure>
              <img src="/images/diagram.png" alt="Architecture diagram" />
              <figcaption>System overview</figcaption>
            </figure>
          </article>
        </body>
      </html>
    `;

    const doc = extractPublicDocument(html, "text/html; charset=utf-8", "https://example.org/blog/post-1");
    assert.equal(doc.kind, "html");
    assert.equal(doc.title, "NetShare Architecture Notes");
    assert.equal(doc.author, "Engineering Team");
    assert.equal(doc.blocks.some((b) => b.type === "ol" && b.items.length === 2 && b.items[0].children[0].type === "ul"), true);
    assert.equal(doc.blocks.some((b) => b.type === "table" && b.caption === "Region pricing" && b.rows[0][0].text === "Pakistan"), true);
    assert.equal(doc.blocks.some((b) => b.type === "pre" && b.language === "dart" && b.text.includes("await socket.connect();")), true);
    assert.equal(doc.blocks.some((b) => b.type === "blockquote" && b.text.includes("VPN interface")), true);
    assert.equal(doc.blocks.some((b) => b.type === "image" && b.src === "https://example.org/images/diagram.png"), true);
    assert.equal(doc.links.some((l) => l.url === "https://example.org/docs/routing"), true);
    assert.equal(doc.links.some((l) => l.url.includes("/login")), false);
  });

  it("detects minimal JS SPA shells and Cloudflare blocks cleanly", () => {
    const cfHtml = `<html><head><title>Just a moment...</title></head><body><div>Checking your browser before accessing example.com. Enable JavaScript and cookies to continue.</div></body></html>`;
    const doc = extractPublicDocument(cfHtml, "text/html", "https://example.com");
    assert.equal(doc.isLikelyJsShell, true);
    assert.match(doc.shellNotice, /anti-bot|verification/i);
  });

  it("strips scripts, event handlers, javascript URLs, and detects unrenderable visual previews", () => {
    const unsafe = `<head><meta http-equiv="refresh" content="0;url=https://evil.test"></head><body><script>alert(1)</script><p onclick="evil()">Hello preview world!</p><a href="javascript:alert(2)">Bad</a></body>`;
    const preview = sanitizeHtmlForPreview(unsafe, "https://example.org/page");
    assert.equal(preview.includes("<script"), false);
    assert.equal(preview.includes("onclick"), false);
    assert.equal(preview.includes("javascript:"), false);
    assert.equal(preview.includes('http-equiv="refresh"'), false);

    const scriptOnly = `<html><head><title>Empty</title></head><body><script>window.__APP__=1;</script></body></html>`;
    const check = inspectPreviewHtml(scriptOnly);
    assert.equal(check.renderable, false);
  });

  it("extracts card grids wrapped inside anchors as distinct structured article cards rather than concatenating text", () => {
    const blogHtml = `
      <!doctype html>
      <html>
        <head><title>React Blog</title></head>
        <body>
          <main>
            <h1>React Blog</h1>
            <p>This blog is the official source for updates.</p>
            <div class="flex flex-col gap-5">
              <a class="block" href="/blog/2026/09/09/react-19-3">
                <div class="rounded-2xl">
                  <div><h2>React 19.3</h2></div>
                  <div>
                    <div>September 9, 2026</div>
                    <span><p>React 19.3 adds new features like View Transitions.</p></span>
                    <div>Read more</div>
                  </div>
                </div>
              </a>
              <a class="block" href="/blog/2026/02/24/the-react-foundation">
                <div class="rounded-2xl">
                  <div><h2>The React Foundation</h2></div>
                  <div>
                    <div>February 24, 2026</div>
                    <span><p>The React Foundation has officially launched under the Linux Foundation.</p></span>
                    <div>Read more</div>
                  </div>
                </div>
              </a>
            </div>
          </main>
        </body>
      </html>
    `;
    const doc = extractPublicDocument(blogHtml, "text/html", "https://react.dev/blog");
    const cards = doc.blocks.filter((b) => b.type === "card");
    assert.equal(cards.length, 2);
    assert.equal(cards[0].title, "React 19.3");
    assert.equal(cards[0].meta, "September 9, 2026");
    assert.equal(cards[0].excerpt, "React 19.3 adds new features like View Transitions.");
    assert.equal(cards[0].href, "https://react.dev/blog/2026/09/09/react-19-3");
    assert.equal(cards[1].title, "The React Foundation");
    assert.equal(cards[1].meta, "February 24, 2026");
  });

  it("preserves spacing across visual .line spans, formats Hugo .cl/.ln pre code blocks, and strips SRI attributes in preview HTML", () => {
    const landingHtml = `
      <!doctype html>
      <html>
        <head>
          <title>Proxy Network</title>
          <link rel="stylesheet" href="/css/app.css" integrity="sha256-deadbeef" crossorigin="anonymous">
        </head>
        <body>
          <main>
            <h1><span class="line"><span>Proxies for</span></span><span class="line"><span><em>developers</em></span></span></h1>
            <pre><code><span class="cl"><span class="ln">1</span><span>curl -s https://example.com</span></span><span class="cl"><span class="ln">2</span><span>jq .</span></span></code></pre>
          </main>
        </body>
      </html>
    `;
    const doc = extractPublicDocument(landingHtml, "text/html", "https://example.io/");
    const h1 = doc.blocks.find((b) => b.type === "h1");
    assert.equal(h1.text, "Proxies for developers");
    const pre = doc.blocks.find((b) => b.type === "pre");
    assert.equal(pre.text, "curl -s https://example.com\njq .");

    const preview = sanitizeHtmlForPreview(landingHtml, "https://example.io/");
    assert.equal(preview.includes("integrity="), false);
    assert.equal(preview.includes('href="/css/app.css"'), true);
  });

  it("flags empty React SPA roots regardless of meta description length and extracts SSR portals without header noise", () => {
    const longDesc = Array.from({ length: 55 }, (_, i) => `word${i}`).join(" ");
    const spaHtml = `<!doctype html><html><head><title>Open Datasets</title><meta name="description" content="${longDesc}" /></head><body><div id="root"></div></body></html>`;
    const spaDoc = extractPublicDocument(spaHtml, "text/html", "https://www.kaggle.com/datasets");
    assert.equal(spaDoc.isLikelyJsShell, true);
    assert.match(spaDoc.shellNotice, /client-side JavaScript/i);

    const portalHtml = `
      <!doctype html>
      <html>
        <head><title>Learning Portal</title></head>
        <body>
          <div style="visibility:hidden;background-color:#ffffff;min-height:100vh">
            <div class="gfg_header__root" style="display:none"><a href="/logo">Logo</a></div>
            <div id="topMainHeader" class="headerContainer">
              <img src="/search.svg" width="32px" height="32px" alt="search icon" />
            </div>
            <div class="chips"><a href="/a">Placement 360</a><a href="/b">Data Science 360</a><a href="/c">Full Stack Dev</a></div>
            <h2>Featured Courses</h2>
            <div>
              <a href="/course-1" class="HomePageCourseCard">
                <div><div>4.7</div></div>
                <div class="textContainer">
                  <div class="HomePageCourseCard_heading">AI Engineering Course</div>
                  <div>Intermediate and Advanced</div>
                </div>
              </a>
            </div>
          </div>
        </body>
      </html>
    `;
    const portalDoc = extractPublicDocument(portalHtml, "text/html", "https://www.geeksforgeeks.org/");
    assert.equal(portalDoc.blocks.some((b) => b.type === "image" && /search icon/i.test(b.alt)), false);
    assert.equal(portalDoc.blocks.some((b) => b.text === "Logo"), false);
    assert.equal(portalDoc.blocks.some((b) => b.type === "ul" && b.items.length === 3 && b.items[0].text === "Placement 360"), true);
    assert.equal(portalDoc.blocks.some((b) => b.type === "card" && b.title === "AI Engineering Course" && b.meta.includes("Intermediate and Advanced")), true);

    const preview = sanitizeHtmlForPreview(portalHtml, "https://www.geeksforgeeks.org/");
    assert.equal(preview.includes("visibility:visible"), true);
    assert.equal(/visibility:\s*hidden/i.test(preview), false);
  });
});
