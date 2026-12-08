// Page reader: a headless browser for the TrooCRO page audit.
// POST /audit { url, postcode }  (header x-troo-key) → phone read (text before/after opening sections, first-screen text,
// postcode typed, code-measured UI facts, screenshots) + desktop screenshot. GET / is a health check (also wakes the Space).
import http from "node:http"; import crypto from "node:crypto";
import { chromium } from "playwright";

const KEY = process.env.TROO_KEY || "";
const PORT = Number(process.env.PORT || 7860);
const MAX_H = 9000; // screenshot height cap, px
const LOW_MEM_HOST = process.env.LOW_MEM === "1"; // small hosts (Render free, 512 MB): one page at a time
let LOW_MEM = LOW_MEM_HOST; // what the reads do now: off while pages open in Browserbase, on when they fall back to this host's Chrome
const IMG_CAP = 2 * 1024 * 1024, PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
let browser = null, running = 0; const queue = [];
// When BROWSERBASE_API_KEY is set, every read gets its own remote Chrome on Browserbase (Singapore by default) instead of
// a local Chrome, so the 512 MB host only sends instructions. Requests are not intercepted then: each intercepted request
// would travel Browserbase -> this reader -> back. If Browserbase refuses a session (free minutes used up, key removed,
// too many at once) the reader falls back to its own Chrome, with the small-host limits, for a while. Remove the key on
// Render to go back to the old reader completely.
const BB = process.env.BROWSERBASE_API_KEY || "", BB_PROJECT = process.env.BROWSERBASE_PROJECT_ID || "";
const BB_REGION = process.env.BB_REGION || "ap-southeast-1", BB_MAX = Number(process.env.BB_MAX || 3);
// Proxies (paid plan, 7 Dec): Browserbase's residential proxies plus its CAPTCHA solver get past most bot checks, but the
// plan has 1 GB of proxy traffic a month and a product page is 5 to 15 MB. So BB_PROXY=auto (the default) opens a page
// without a proxy first and uses one only when the store showed a bot check or block page. BB_PROXY=1 always uses one,
// BB_PROXY=0 never. BB_PROXY_COUNTRY picks where the proxy is (IN by default: most stores we read are Indian, and an
// Indian address also avoids the country pop-ups; set it empty for any country).
const BB_PROXY = (process.env.BB_PROXY || "auto").toLowerCase(), BB_PROXY_COUNTRY = process.env.BB_PROXY_COUNTRY ?? "IN";
async function bbBrowser(proxy = BB_PROXY === "1") {
  const proxies = proxy ? (BB_PROXY_COUNTRY ? [{ type: "browserbase", geolocation: { country: BB_PROXY_COUNTRY } }] : true) : false;
  const r = await fetch("https://api.browserbase.com/v1/sessions", { method: "POST", headers: { "content-type": "application/json", "X-BB-API-Key": BB },
    body: JSON.stringify({ projectId: BB_PROJECT, region: BB_REGION, proxies, browserSettings: { solveCaptchas: true }, timeout: 300 }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.connectUrl) { const e = new Error("browserbase session failed: " + r.status + " " + JSON.stringify(j).slice(0, 160)); e.status = r.status; throw e; }
  console.log("browserbase session", j.id, BB_REGION, proxy ? "proxy " + (BB_PROXY_COUNTRY || "any") : "");
  const b = await chromium.connectOverCDP(j.connectUrl, { timeout: 30000 }); REMOTE.add(b); return b;
}
const REMOTE = new WeakSet(); // browsers that live on Browserbase
let bbOffUntil = 0, bbLastError = "";
const bbOn = () => !!BB && Date.now() > bbOffUntil;
const setMode = () => { LOW_MEM = LOW_MEM_HOST && !bbOn(); };
setMode();
const getBrowser = async () => {
  setMode();
  if (bbOn()) try { return await bbBrowser(); } catch (e) {
    // 429 = all sessions busy: try Browserbase again in a minute. Anything else (no minutes left, bad key): 10 minutes.
    bbOffUntil = Date.now() + (e.status === 429 ? 60000 : 600000); bbLastError = String(e.message || e).slice(0, 160);
    console.log("browserbase off, using own Chrome:", bbLastError); setMode();
  }
  return localBrowser();
};
const localBrowser = async () => (browser && browser.isConnected() ? browser : (browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", ...(LOW_MEM_HOST ? ["--no-zygote", "--renderer-process-limit=2", "--js-flags=--max-old-space-size=256",
  // 512 MB: embedded widgets (chat, reviews, payment frames) each got their own Chrome process; share one (Giva, 30 Nov)
  "--disable-site-isolation-trials", "--disable-features=site-per-process,IsolateOrigins,TranslateUI,OptimizationHints,MediaRouter", "--disable-extensions", "--mute-audio"] : [])] })));
// Phone reads go before desktop screens (pri 1 vs 0): an audit waits on its phone read, the desktop screen is an extra.
let heldAt = 0; // when the browser slot was last handed out
const slot = (pri = 1) => new Promise((res) => { if (running < (bbOn() ? BB_MAX : LOW_MEM_HOST ? 1 : 2)) { running++; heldAt = Date.now(); res(); } else queue.push({ res, pri }); });
const free = () => { if (!queue.length) { running--; heldAt = 0; return; } let k = 0; for (let i = 1; i < queue.length; i++) if (queue[i].pri > queue[k].pri) k = i; heldAt = Date.now(); queue.splice(k, 1)[0].res(); };
// Chrome can hang while starting or closing, outside a read's own time limit; then the slot is never freed and every
// later read waits forever (30 Nov: 12 jobs queued, nothing finished for 12 minutes). Close is time-boxed, and if one
// read holds the slot far past its limit the process exits and the host restarts it (queued backends retry).
const closeSoon = (b) => Promise.race([b.close().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
setInterval(() => { if (running > 0 && heldAt && Date.now() - heldAt > 300000) { console.log("page-reader: a read held the browser for 5 minutes, restarting"); process.exit(1); } }, 15000).unref();
// A queued read whose audit stopped asking (the tab gave up, 30 Nov: 4 dead reads held up the queue for 8 minutes) is
// dropped when its turn comes. Backends ask for a pending read at least once a minute.
const gone = (x, ms = 150000) => !!x && Date.now() - (x.asked || x.at) > ms; // desktop screens: 5 min (asked only by the report)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function okUrl(u) {
  try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) return null;
    if (/^(localhost|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(x.hostname) || !x.hostname.includes(".")) return null;
    return x.href; } catch { return null; }
}

import { MEASURE, DOMREAD, STICKY, REVIEWS, FOCUSINFO, POPWATCH, CTAMEASURE, LAYERS, DISMISS } from "./page-fns.mjs";
// The reader runs outside India (Render, Singapore), so Indian stores can greet it with a country or region pop-up that
// an Indian shopper never sees (Noise, 1 Dec: "You are visiting a website that is different from your current country
// or region ... Continue", which covered the page for the screenshot and the grader). It is hidden, never clicked:
// its buttons send the reader to another country's store. Returns how many it hid.
const GEO_HIDE = () => {
  const GEO = /(different|another|other) (from your )?(current )?(country|region)|(country|region) (is|seems|looks) different|you('re| are) (visiting|browsing|located|in) .{0,40}(country|region|outside)|choose (your )?(country|region|location|store)|select (your )?(country|region|store)|(go|switch|redirect\w*) to (the |your )?(local|international|regional|global|us|uk|uae) (site|store|website)|international (visitors?|customers?|shoppers?)|ship(s|ping)? to your (country|region)|not available in your (country|region)/i;
  const cover = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return (s.position === "fixed" || s.position === "absolute" || s.position === "sticky") && s.display !== "none" && s.visibility !== "hidden" && r.width >= innerWidth * 0.6 && r.height >= 80; };
  let hid = 0;
  for (const e of document.querySelectorAll("body *")) {
    if (!cover(e)) continue;
    const t = (e.innerText || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 700 || !GEO.test(t)) continue;
    if (e.closest("[data-troo-geo]")) continue;
    e.setAttribute("data-troo-geo", "1"); e.style.setProperty("display", "none", "important"); hid++;
  }
  if (hid) {
    // the dimmed backdrop that came with it: a full-screen layer with nothing written on it
    for (const e of document.querySelectorAll("body *")) { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      if (s.position === "fixed" && r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9 && !(e.innerText || "").trim() && !e.querySelector("img,video,iframe,canvas")) e.style.setProperty("display", "none", "important"); }
    for (const e of [document.documentElement, document.body]) if (getComputedStyle(e).overflow === "hidden" || getComputedStyle(e).overflowY === "hidden") e.style.setProperty("overflow", "auto", "important");
  }
  return hid;
};
async function closePopups(page) {
  const geo = await page.evaluate(GEO_HIDE).catch(() => 0); if (geo) page.__geoHidden = (page.__geoHidden || 0) + geo;
  await page.keyboard.press("Escape").catch(() => {});
  await page.evaluate(() => { for (const e of document.querySelectorAll('[aria-label*="close" i],[class*="close" i][role=button],button[class*="close" i],.klaviyo-close-form,.needsclick button[aria-label]')) { const r = e.getBoundingClientRect(); const d = e.closest('[role=dialog],[aria-modal=true],[class*="popup" i],[class*="modal" i]'); if (d && r.width > 0) try { e.click(); } catch {} } }).catch(() => {});
}
// Close any pop-up covering the page (see DISMISS): Escape first, as a shopper would, then its close button, then hide it.
// page.__pops counts what was closed, for one line in the read's steps.
async function clearOverlays(page, record = true) {
  const n = await page.evaluate(LAYERS).catch(() => 0); if (!n) return 0;
  await page.keyboard.press("Escape").catch(() => {}); await sleep(350);
  const r = await page.evaluate(DISMISS, record).catch(() => null); if (!r) return 0;
  const done = r.clicked + r.hidden; if (r.texts.length) page.__pops = (page.__pops || 0) + Math.max(1, r.texts.length);
  return done || r.texts.length;
}
async function shot(page, w) {
  const h = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 2000);
  const buf = await page.screenshot({ type: "jpeg", quality: 60, fullPage: true, clip: { x: 0, y: 0, width: w, height: Math.min(h, MAX_H) }, timeout: 20000 });
  return { full: "data:image/jpeg;base64," + buf.toString("base64"), w, h: Math.min(h, MAX_H) };
}
// Analytics and ad pixels a shopper never sees: blocked, because on a small host their scripts take most of the CPU.
// Review widgets, chat bubbles and checkout buttons are visible to shoppers, so they still load.
const TRACKERS = /(google-analytics\.com|googletagmanager\.com|googleadservices\.com|doubleclick\.net|connect\.facebook\.net|facebook\.com\/tr|clarity\.ms|hotjar\.(com|io)|analytics\.tiktok\.com|sc-static\.net|bat\.bing\.com|criteo\.(com|net)|moengage\.com|webengage\.(com|co)|clevertap|netcoresmartech|smartech|luckyorange|mouseflow|segment\.(com|io)|mixpanel\.com|amplitude\.com|nr-data\.net|newrelic\.com|sentry\.io|monorail-edge\.shopifysvc\.com|otlp-http-production\.shopifysvc\.com|s\.pinimg\.com\/ct|snap\.licdn\.com|static\.ads-twitter\.com|mc\.yandex|taboola\.com|outbrain\.com|adroll\.com|wigzo|quantserve|scorecardresearch|cdn\.pdst\.fm|ct\.pinterest\.com|analytics\.google\.com|stats\.g\.doubleclick)/i;
// Lite read (a retry after this page ran the small host out of memory, Giva 30 Nov): the store's own code, Shopify and
// the review apps load; other sites' scripts and frames (chat, marketing, payment widgets, recommendation apps) do not.
const LITE_OK = /(judge\.me|judgeme|loox\.io|yotpo|okendo|stamped\.io|reviews\.io|trustpilot|shopify|shopifycdn|cdn\.shopify\.com|jquery|jsdelivr|unpkg|cloudflare\.com\/ajax|googleapis\.com|gstatic\.com)/i;
const siteOf = (h) => String(h || "").toLowerCase().split(".").slice(-2).join(".");
async function open(ctx, url, lite = false) {
  const page = await ctx.newPage();
  // A navigation in the middle of a step (Giva on Render, 30 Nov: its hop to checkout.giva.co came 90 s in, mid-measure,
  // "Execution context was destroyed") makes that step wait for the new page and run again, up to 3 times.
  const ev = page.evaluate.bind(page);
  page.evaluate = async (fn, arg) => { for (let k = 0; ; k++) { try { return await ev(fn, arg); } catch (e) {
    if (k < 3 && /execution context was destroyed|because of a navigation|cannot find context/i.test(String((e && e.message) || ""))) { await page.waitForLoadState("domcontentloaded", { timeout: 20000 }).catch(() => {}); await sleep(1500); continue; }
    throw e; } } };
  // Test only: imitate a slow host's CPU (TROO_CPU_THROTTLE=6 locally behaves like Render free).
  if (+process.env.TROO_CPU_THROTTLE > 1) { try { const cdp = await ctx.newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: +process.env.TROO_CPU_THROTTLE }); } catch { /* not Chromium */ } }
  // Stay on the product page: a script that moves the page to another site (Giva on Render, 30 Nov: a foreign visitor,
  // or a confirmed location, is sent to checkout.giva.co, which loads as a browser error page) is cancelled, so the
  // screens and text are the product page's. Server redirects (giva.co -> www.giva.co) are not affected.
  // Moves within the same site are allowed (Giva, 30 Nov: www.giva.co hands over to checkout.giva.co, its real phone page;
  // cancelling that left the reader on an older page with a paler buy button). After a move that ended on a browser error
  // page, the retry is strict (window.__trooStrict): no move to another host at all.
  await page.addInitScript(() => { try { if (window.top !== window || !window.navigation) return; const host = location.host;
    const site = (h) => { const p = String(h).toLowerCase().replace(/^www\./, "").split("."); return p.slice(p.length >= 3 && /^(co|com|net|org|gov|ac)$/.test(p[p.length - 2]) ? -3 : -2).join("."); };
    navigation.addEventListener("navigate", (e) => { try { const to = new URL(e.destination.url).host; if (e.cancelable && !e.hashChange && to !== host && (window.__trooStrict || site(to) !== site(host))) e.preventDefault(); } catch { /* keep going */ } }); } catch { /* old browser */ } });
  if (!lite) await page.addInitScript(POPWATCH); // coverage R3: pop-ups and permission prompts (a lite read doesn't judge them)
  if (!REMOTE.has(ctx.browser())) await page.route("**/*", async (r) => {
    const type = r.request().resourceType();
    if (["media", "websocket"].includes(type) || TRACKERS.test(r.request().url())) return r.abort();
    if (lite && ["script", "document", "xhr", "fetch"].includes(type) && !(type === "document" && r.request().frame() === page.mainFrame())) {
      let h = ""; try { h = new URL(r.request().url()).hostname; } catch { /* data: or blob: */ }
      if (h && siteOf(h) !== siteOf(new URL(url).hostname) && !LITE_OK.test(r.request().url())) return r.abort();
    }
    // Small host: one oversized image (a 7 MB photo decodes to ~100 MB) can run Chrome out of memory and restart the
    // reader mid-read (troopod.io, 29 Nov: 21 MB of photos). Images over IMG_CAP become a blank pixel. Store product
    // images come resized from the CDN and stay far under it.
    if (LOW_MEM && type === "image") {
      // Shopify's image server resizes on request: ask for phone-width images instead of the full photos (a decoded
      // 2000 px photo is ~16 MB; the reader's phone screen is 390 px wide). Not held in the reader's own memory.
      const u0 = r.request().url();
      if (/\/cdn\/shop\/|cdn\.shopify\.com\//.test(u0) && !/\.svg(\?|$)/i.test(u0)) {
        try { const u = new URL(u0); const w = +u.searchParams.get("width") || 0; if (!w || w > 800) { u.searchParams.set("width", "800"); u.searchParams.delete("height"); } return r.continue({ url: u.href }).catch(() => r.abort().catch(() => {})); } catch { return r.continue().catch(() => {}); }
      }
      try { const res = await r.fetch({ timeout: 15000 }); const body = await res.body(); return body.length > IMG_CAP ? r.fulfill({ status: 200, contentType: "image/gif", body: PIXEL }) : r.fulfill({ response: res, body }); }
      catch { return r.abort().catch(() => {}); }
    }
    return r.continue();
  });
  // Wait for the page that ends up loaded, not only the first one: Giva hands over to checkout.giva.co before its first
  // page finishes, and on the slow host "wait for the first page" never ended (goto timed out at 35 s, 30 Nov).
  await page.goto(url, { waitUntil: "commit", timeout: 35000 });
  await page.waitForLoadState("domcontentloaded", { timeout: 35000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  // A same-site hop can come a few seconds after load (Giva → checkout.giva.co, a "replace" navigation). Wait until the
  // address stays put for 2.5 s (up to 3 hops), so nothing is measured mid-hop ("Execution context was destroyed").
  for (let k = 0; k < 3; k++) { const u1 = page.url(); await sleep(2500); if (page.url() === u1) break;
    await page.waitForLoadState("domcontentloaded", { timeout: 20000 }).catch(() => {}); await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {}); }
  // Landed on a browser error page (Render, 30 Nov: Giva's hop to checkout.giva.co showed "blocked"), or moved to another
  // site anyway: load the product page once more, strictly staying on its own address.
  const errPage = await page.evaluate(() => !!document.querySelector(".neterror,#main-frame-error") || /\bERR_[A-Z_]{4,}\b/.test(((document.body && document.body.innerText) || "").slice(0, 600))).catch(() => false);
  const siteOf2 = (h) => { const p = String(h).toLowerCase().replace(/^www\./, "").split("."); return p.slice(p.length >= 3 && /^(co|com|net|org|gov|ac)$/.test(p[p.length - 2]) ? -3 : -2).join("."); };
  if (errPage || siteOf2(new URL(page.url()).host) !== siteOf2(new URL(url).host)) {
    await page.addInitScript(() => { window.__trooStrict = true; });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 35000 }).catch(() => {}); await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    page.__strictRetry = true;
  }
  await sleep(1200); await closePopups(page);
  await settle(page);
  { const g = await page.evaluate(GEO_HIDE).catch(() => 0); if (g) { page.__geoHidden = (page.__geoHidden || 0) + g; await sleep(300); } }
  await clearOverlays(page);
  return page;
}
// Wait until the page stops changing: review stars, prices and badges from apps (Judge.me, Yotpo, offer widgets) often
// arrive after the network first goes quiet (live UI check: "4.7 | 128 Reviews" was missing from the first screen).
// Quiet = no new content for 1.5 s, first-screen images loaded and fonts ready; at most 6 s.
async function settle(page, quiet = 1500, max = 6000) {
  await page.evaluate(async ({ quiet, max }) => {
    const t0 = Date.now(); let last = Date.now();
    const mo = new MutationObserver(() => { last = Date.now(); }); mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["src"] }); // style/class churn from sliders and animations is not new content
    const imgsReady = () => [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0 && r.width > 40; }).every((i) => i.complete);
    try { await Promise.race([document.fonts ? document.fonts.ready : null, new Promise((r) => setTimeout(r, 3000))]); } catch {}
    while (Date.now() - t0 < max) { if (Date.now() - last >= quiet && imgsReady()) break; await new Promise((r) => setTimeout(r, 250)); }
    mo.disconnect();
  }, { quiet, max }).catch(() => {});
}

// deadline: when optional steps stop (Tab walk, postcode, loading more reviews), so a slow read still ends with the page's
// text and screens instead of nothing (Giva on Render, 30 Nov: even a lite read passed the limit with the new steps).
async function phoneRead(b, url, postcode, lite = false, deadline = Infinity) {
  const tS = Date.now(), timing = {}, mark = (k) => { timing[k] = Math.round((Date.now() - tS) / 1000); }, late = () => Date.now() > deadline;
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: "en-IN",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" });
  const steps = lite ? ["lite read: other sites' scripts and frames skipped (this page had run the reader out of memory)"] : [];
  try {
    const page = await open(ctx, url, lite); const home = page.url();
    // A bot-check or block page is reported as such, never read as the product (spec: "reported as not reached").
    // Bot checks (Cloudflare's "Just a moment", Rare Carat, 1 Dec) often clear on their own in a real browser after a few
    // seconds, or on a reload, as a shopper's refresh does. So the reader waits up to 15 s, reloads once and waits again
    // before reporting the page as blocked.
    const GATE = /just a moment|attention required|verify you are human|access (blocked|denied)|request blocked|are you a robot|captcha|checking your browser|unusual traffic|security check|one more step/i;
    const gated = async () => { const g = await page.evaluate(() => `${document.title} ${(document.body && document.body.innerText || "").slice(0, 600)}`).catch(() => ""); return GATE.test(g) && g.length < 1200; };
    if (await gated()) {
      let cleared = false;
      for (let round = 0; round < 2 && !cleared; round++) {
        if (round === 1) { await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {}); }
        for (let t = 0; t < 15 && !cleared; t++) { await sleep(1000); if (!(await gated())) cleared = true; }
      }
      if (!cleared) return { ok: false, blocked: true, reason: "The store showed a bot check or block page to the reader, also after waiting and a reload." };
      steps.push("waited out a bot check");
      await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {});
      await sleep(1500); await closePopups(page); await settle(page);
    }
    if (page.__geoHidden) steps.push("hid a country pop-up (the reader is outside India)");
    await clearOverlays(page); // a pop-up that came a few seconds after load
    mark("opened"); const m = await page.evaluate(MEASURE, 844); steps.push("measured first screen"); mark("measured");
    const dom = await page.evaluate(DOMREAD).catch(() => null);
    const foldShot = await page.screenshot({ type: "jpeg", quality: 60, timeout: 15000 }).then((x) => "data:image/jpeg;base64," + x.toString("base64")).catch(() => null);
    const full = await shot(page, 390).catch(() => null);
    // The first three phone screens as separate, legible images (a 390x9000 strip is shrunk to mush for a model).
    const screens = [];
    for (let k = 0; k < 3; k++) {
      const h = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0); if (k * 844 >= h) break;
      await page.evaluate((y) => window.scrollTo(0, y), k * 844).catch(() => {}); await sleep(450);
      if (await clearOverlays(page)) await sleep(250); // pop-ups that open on scroll
      const x = await page.screenshot({ type: "jpeg", quality: 70, timeout: 15000 }).catch(() => null); if (x) screens.push("data:image/jpeg;base64," + x.toString("base64"));
    }
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await page.evaluate(() => window.scrollTo(0, Math.min(2200, document.documentElement.scrollHeight / 2))); await sleep(700);
    m.ui.sticky_cta = await page.evaluate(STICKY).catch(() => null);
    await page.evaluate(() => window.scrollTo(0, 0));
    // Coverage R4a (30 Nov): press Tab up to 60 times (key presses only, nothing typed) and record what gets focus,
    // whether the focus shows, whether it reaches the buy button, and whether it gets stuck.
    // Pop-ups watched until now count; from here on the reader presses and taps things itself.
    await page.evaluate(() => { const P = window.__trooPop; if (P) { P.stopped = true; P.watched_s = Math.round((Date.now() - P.t0) / 1000); } }).catch(() => {});
    mark("screens");
    const keyboard = lite || late() ? null : await (async () => { const seen = new Set(); let presses = 0, vis = 0, ind = 0, atcAt = null, same = 0, last = null, stuck = false;
      await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }).catch(() => {});
      for (let k = 0; k < 60; k++) { await page.keyboard.press("Tab").catch(() => {}); presses++; const f = await page.evaluate(FOCUSINFO).catch(() => null);
        if (!f) { same = last === "body" ? same + 1 : 0; last = "body"; } else { if (f.key === last && !f.frame) same++; else same = 0; last = f.key; if (!seen.has(f.key)) { seen.add(f.key); if (f.vis) { vis++; if (f.ind) ind++; } } if (f.atc && atcAt == null) atcAt = presses; }
        if (same >= 4) { stuck = true; break; } if (atcAt != null && presses >= atcAt + 3) break; }
      await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); window.scrollTo(0, 0); }).catch(() => {});
      return { presses, focused: seen.size, visible: vis, with_indicator: ind, reached_buy_button_at: atcAt, stuck }; })().catch(() => null);
    if (keyboard) steps.push(`pressed Tab ${keyboard.presses} times`); else steps.push(lite ? "no Tab walk on a lite read" : "skipped the Tab walk (out of time)"); mark("tab");
    // open every collapsed section in the main page (not menus, not links that leave the page)
    const opened = await page.evaluate(() => {
      // Never open site menus or drawers: they cover the page (custom elements like <header-drawer> are not <header>).
      const MENU = 'header,nav,footer,[role=dialog],[role=navigation],[class*="drawer" i],[class*="menu" i],[class*="header" i],[id*="menu" i],[id*="drawer" i],[id*="header" i]';
      // Class-based guards never match <body>/<html> (Minimalist's body has class "header-loaded": every section was skipped).
      const inMenu = (e) => { for (let x = e; x && x !== document.body && x !== document.documentElement; x = x.parentElement) if (x.matches(MENU)) return true; return false; };
      let n = 0; document.querySelectorAll("details:not([open])").forEach((d) => { if (!inMenu(d)) { d.open = true; n++; } });
      const sel = '[aria-expanded="false"],.accordion__title,.collapsible-trigger,[data-accordion-trigger],[class*="accordion" i] > button,[class*="tab" i][role=tab]';
      for (const e of [...document.querySelectorAll(sel)].slice(0, 60)) {
        if (inMenu(e)) continue;
        const href = e.tagName === "A" ? e.getAttribute("href") || "" : ""; if (href && !href.startsWith("#") && !href.startsWith("javascript")) continue;
        try { e.click(); n++; } catch {}
      }
      // Theme toggles with no aria state (custom elements such as <toggle-tab>, Minimalist): a short section title whose
      // content panel is hidden gets one tap. A title whose panel already shows is left alone (a tap would close it).
      const TITLE = /^(product )?(description|details|product details|how to use|directions( for use)?|usage|ingredients|all ingredients|key ingredients|benefits|key benefits|shipping|delivery|returns?|returns? (&|and) exchanges?|faqs?|size (chart|guide)|material|materials? (&|and) care|care|specifications?|specs|features|key features|what'?s inside|nutrition(al)? (info|information|facts)|warranty|about( the product)?)\s*[+−-]?$/i;
      const hiddenText = (c) => c && c.offsetHeight === 0 && (c.textContent || "").trim().length >= 20;
      for (const e of document.querySelectorAll("toggle-tab,[class*='toggle' i],[class*='collaps' i],button,[role=button],h2,h3,h4,h5,div,span,p")) {
        if (n >= 80 || e.children.length > 4 || inMenu(e)) continue;
        const t = (e.innerText || "").trim(); if (!t || t.length > 40 || !TITLE.test(t)) continue;
        // The hidden panel: named by aria-controls, the next sibling, a hidden child (panel inside the toggle), or the
        // title's container's next hidden child.
        const own = [...e.children].find(hiddenText), box = e.parentElement;
        const panel = (e.getAttribute("aria-controls") && document.getElementById(e.getAttribute("aria-controls"))) || own || (hiddenText(e.nextElementSibling) ? e.nextElementSibling : null) || (box && hiddenText(box.nextElementSibling) && box.children.length <= 2 ? box.nextElementSibling : null);
        if (!hiddenText(panel)) continue;
        try { e.click(); n++; } catch {}
      }
      // "View more" / "Read more" inside the opened sections (Plum, 8 Dec: the full INCI list sat behind "View more" in
      // the Ingredients section, was never read, and "add the full ingredient list" became the top fix). Buttons and
      // in-page links only, never menus, review widgets or links that leave the page; a label nested in another match is
      // tapped once, through its outermost match.
      const MORE = /^\s*\+?\s*(view|read|show|see|know)\s+(more|all|full|details)(\s+(details|ingredients|description|info))?\s*\+?\s*$/i;
      const REV = '[class*="review" i],[id*="review" i],[class*="jdgm" i],[class*="yotpo" i],[class*="okeReviews" i],[class*="stamped" i],[class*="loox" i]';
      const cand = [...document.querySelectorAll("button,a,[role=button],span,div,p,label")].filter((e) => {
        if (e.children.length > 2 || inMenu(e) || e.closest(REV)) return false;
        const t = (e.innerText || "").trim(); if (!t || t.length > 30 || !MORE.test(t)) return false;
        if (e.tagName === "A") { const h = e.getAttribute("href") || ""; if (h && !h.startsWith("#") && !h.startsWith("javascript")) return false; }
        return e.offsetHeight > 0;
      });
      const set = new Set(cand); let more = 0;
      for (const e of cand) {
        if (more >= 20) break;
        let up = e.parentElement, inner = false; while (up && up !== document.body) { if (set.has(up)) { inner = true; break; } up = up.parentElement; }
        if (inner) continue;
        try { e.click(); more++; } catch {}
      }
      return n + more; }).catch(() => 0);
    await sleep(1200); if (page.url() !== home) { await page.goBack().catch(() => {}); await sleep(1500); }
    steps.push(`opened ${opened} sections`);
    // Tap every other in-page button once (Jaanya, 8 Dec: "har ek button daba ke dekhe"). Sections, "View more", tabs,
    // size guides, info icons, FAQ rows, carousel arrows: whatever a shopper could tap to see more. Never buying, account,
    // sharing, review-writing, variant or quantity controls, menus, chat, or links that leave the page. Text that a tap
    // shows in a pop-up (a size chart, a delivery note) is kept, then the pop-up is closed.
    const tapped = lite ? null : await page.evaluate(async () => {
      const MENU = 'header,nav,footer,[role=navigation],[class*="drawer" i],[class*="menu" i],[id*="menu" i],[id*="drawer" i]';
      const inMenu = (e) => { for (let x = e; x && x !== document.body && x !== document.documentElement; x = x.parentElement) if (x.matches(MENU)) return true; return false; };
      const SKIP = /\b(add to (cart|bag|basket)|buy|checkout|check out|pay|order now|subscribe|notify|wish ?list|save for later|log ?in|sign ?(in|up)|register|account|share|copy link|write a review|submit|apply|redeem|chat|whatsapp|call us|close|cancel|remove|delete|qty|quantity|increase|decrease|accept|reject|allow|cookie|language|currency|country|quick ?(add|view|shop|buy)|choose options|select options)\b/i;
      const VARIANT = '[class*="swatch" i],[class*="variant" i],[class*="option" i],[class*="size-selector" i],[class*="qty" i],[class*="quantity" i],[name*="option" i],[data-option],[data-variant]';
      const seen = new Set(); let taps = 0; const shown = [];
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && getComputedStyle(e).visibility !== "hidden"; };
      const dialogs = () => [...document.querySelectorAll('[role=dialog],[aria-modal=true],dialog[open],[class*="modal" i],[class*="popup" i]')].filter((d) => vis(d) && (d.innerText || "").trim().length > 20);
      const start = Date.now();
      // size charts and fit guides are often a plain clickable div or span inside the size picker (Andamen, 8 Dec)
      const GUIDE = /size ?(chart|guide)|find (my|your) (size|fit)|fit guide|how to measure|measurement/i;
      const isG = (e) => { const t = (e.innerText || "").trim(); return t.length > 3 && t.length < 40 && GUIDE.test(t) && getComputedStyle(e).cursor === "pointer"; };
      const guides = [...document.querySelectorAll("div,span,p,label")].filter((e) => isG(e) && ![...e.querySelectorAll("div,span,p,label,a,button")].some(isG)); // the innermost one: "Find my size | Size chart" is two links
      const cands = [...guides, ...document.querySelectorAll('button,[role=button],[role=tab],summary,a[href^="#"],a[href^="javascript"],a:not([href]),[aria-haspopup],[data-toggle],[data-bs-toggle]')];
      for (const e of cands) {
        if (taps >= 60 || Date.now() - start > 9000) break;
        const isGuide = GUIDE.test((e.innerText || "") + " " + (e.getAttribute("aria-label") || "")) && (e.innerText || "").length < 40;
        if (seen.has(e) || !vis(e) || inMenu(e) || (e.closest(VARIANT) && !isGuide) || (e.closest("form[action*='cart' i]") && !isGuide) || (e.type === "submit" && e.form) || e.disabled) continue;
        // other products' cards (recommendations, quick add / quick view) tell nothing about this product (Andamen, 8 Dec)
        if (e.closest('[class*="product-card" i],[class*="card-product" i],[class*="card-wrapper" i],[class*="recommend" i],[class*="related" i],[class*="upsell" i],[class*="cross-sell" i],[class*="quick-view" i],[class*="quickview" i],[class*="quick-shop" i],quick-add-modal')) continue;
        const t = ((e.innerText || "") + " " + (e.getAttribute("aria-label") || "") + " " + (e.getAttribute("title") || "")).trim();
        if (SKIP.test(t) || t.length > 60) continue;
        if (e.matches("summary") && e.parentElement && e.parentElement.open) continue;
        if (e.getAttribute("aria-expanded") === "true") continue;
        seen.add(e);
        const before = new Set(dialogs()), lines0 = isGuide ? new Set(document.body.innerText.split("\n").map((l) => l.trim())) : null;
        try { e.click(); taps++; } catch { continue; }
        await new Promise((r) => setTimeout(r, isGuide ? 900 : 120));
        // a size chart can open in a plain panel that is no dialog: keep the lines it added to the page
        if (lines0) { const add = document.body.innerText.split("\n").map((l) => l.trim()).filter((l) => l && !lines0.has(l)).join(" ").slice(0, 2500); if (add.length > 40 && !shown.includes(add)) shown.push(add); }
        for (const d of dialogs()) if (!before.has(d)) {
          const txt = (d.innerText || "").trim().replace(/\s+/g, " ").slice(0, 1500);
          if (txt && !shown.some((x) => x === txt)) shown.push(txt);
          const x = d.querySelector('[aria-label*="close" i],[class*="close" i],button[data-dismiss],button[data-bs-dismiss]');
          try { if (x) x.click(); else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); } catch {}
          await new Promise((r) => setTimeout(r, 80));
        }
      }
      return { taps, shown: shown.slice(0, 12) };
    }).catch(() => null);
    if (page.url() !== home) { await page.goBack().catch(() => {}); await sleep(1500); }
    if (tapped) steps.push(`tapped ${tapped.taps} more buttons${tapped.shown.length ? `, read ${tapped.shown.length} pop-ups` : ""}`);
    // If a menu, drawer or popup now covers the middle of the screen, close it before the postcode step.
    await clearOverlays(page, false);
    const covered = async () => page.evaluate(() => { const h = document.elementFromPoint(innerWidth / 2, innerHeight / 2); if (!h) return false;
      for (let x = h; x && x !== document.body; x = x.parentElement) { const s = getComputedStyle(x), r = x.getBoundingClientRect(); if ((s.position === "fixed" || s.position === "sticky") && r.width >= innerWidth * 0.8 && r.height >= innerHeight * 0.5) return true; } return false; }).catch(() => false);
    if (await covered()) {
      await page.keyboard.press("Escape").catch(() => {}); await sleep(500);
      if (await covered()) await page.evaluate(() => { document.querySelectorAll("details[open]").forEach((d) => { const r = d.getBoundingClientRect(); if (r.height >= innerHeight * 0.5 || d.querySelector('[class*="drawer" i],[class*="menu" i]')) d.open = false; });
        const c = [...document.querySelectorAll('[aria-label*="close" i],button[class*="close" i],[class*="close" i][role=button]')].find((e) => e.getBoundingClientRect().width > 0); if (c) c.click(); }).catch(() => {});
      await sleep(600);
      if (process.env.TROO_DEBUG && await covered()) { await page.screenshot({ path: process.env.TROO_DEBUG + "/covered.jpg", type: "jpeg", quality: 50 }).catch(() => {});
        console.log("covered by", JSON.stringify(await page.evaluate(() => { const out = []; for (let x = document.elementFromPoint(innerWidth / 2, innerHeight / 2); x && x !== document.body; x = x.parentElement) { const s = getComputedStyle(x), r = x.getBoundingClientRect(); if (s.position === "fixed" || s.position === "sticky") out.push({ tag: x.tagName, id: x.id, cls: String(x.className).slice(0, 90), pos: s.position, op: s.opacity, r: [Math.round(r.top), Math.round(r.height), Math.round(r.width)], tl: (x.innerText || "").length, text: (x.innerText || "").replace(/\s+/g, " ").slice(0, 120) }); } return out; }).catch(() => null))); }
      steps.push((await covered()) ? "an overlay still covers the page" : "closed an overlay");
    }
    // type the public postcode. Many stores hide the field until a "Check" / "Enter pincode" tap opens a small overlay,
    // so: look for a visible field; if none, tap the delivery-check trigger and look again (overlays allowed).
    mark("sections"); let pin = "none", delivery = null;
    if (postcode && late()) steps.push("skipped the postcode (out of time)");
    if (postcode && !late()) {
      const findPin = (overlay) => page.evaluate((overlay) => {
        document.querySelectorAll("[data-troo-pin]").forEach((e) => e.removeAttribute("data-troo-pin"));
        const i = [...document.querySelectorAll("input")].find((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
          return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && !e.closest(overlay ? "header,nav,footer" : "header,nav,footer,[role=dialog]") && e.type !== "hidden"
            && /pin ?code|pincode|zip|postal|post ?code|delivery|check|location|area/i.test([e.name, e.placeholder, e.id, e.getAttribute("aria-label")].join(" ")) && !/email|phone|qty|quantity|coupon|gift ?card/i.test([e.name, e.type, e.placeholder, e.id].join(" ")) && e.type !== "search" && e.name !== "q" && !/^search/i.test(e.id || ""); });
        if (i) i.setAttribute("data-troo-pin", "1"); return !!i; }, overlay).catch(() => false);
      let found = await findPin(false);
      if (!found) {
        const tapped = await page.evaluate(() => {
          const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && getComputedStyle(e).visibility !== "hidden"; };
          const txt = (e) => (e.innerText || "").replace(/\s+/g, " ").trim();
          const near = (e) => { let x = e; for (let k = 0; k < 4 && x.parentElement; k++) x = x.parentElement; return txt(x); };
          const all = [...document.querySelectorAll("button,a,[role=button],div,span,p,label")].filter((e) => vis(e) && !e.closest("header,nav,footer") && txt(e).length < 60);
          const isBtn = (e) => e.matches("button,a,[role=button]");
          const exact = (e) => /^(check|check now|change|check pincode|check delivery|check availability)$/i.test(txt(e)) && /pin ?code|deliver/i.test(near(e));
          const label = (e) => /enter (your )?(delivery )?pin ?code|check (delivery|pincode|availability)|delivery (date|estimate)/i.test(txt(e));
          const t = all.find((e) => isBtn(e) && exact(e)) || all.find(exact) || all.find((e) => isBtn(e) && label(e)) || all.find(label);
          if (!t) return false;
          let area = t; for (let k = 0; k < 4 && area.parentElement; k++) { area = area.parentElement; if (/deliver/i.test(txt(area))) break; }
          area.setAttribute("data-troo-delivery", "1"); t.setAttribute("data-troo-pintrigger", "1"); return `${t.tagName} "${txt(t).slice(0, 30)}"`; }).catch(() => false);
        if (tapped) {
          await page.locator("[data-troo-pintrigger]").first().click({ timeout: 4000 }).catch(() => page.locator("[data-troo-pintrigger]").first().click({ timeout: 3000, force: true }).catch(() => {}));
          for (let k = 0; k < 4 && !found; k++) { await sleep(700); found = await findPin(true); }
          steps.push("tapped the delivery check: " + tapped);
          if (process.env.TROO_DEBUG) await page.screenshot({ path: process.env.TROO_DEBUG + "/after-tap.jpg", type: "jpeg", quality: 50 }).catch(() => {});
        }
      }
      const inp = page.locator("[data-troo-pin]").first();
      if (found && await inp.count().catch(() => 0)) {
        try {
          // Type key by key: some React forms ignore a programmatic fill (Puma showed "0 char" after fill).
          await inp.scrollIntoViewIfNeeded({ timeout: 3000 }); await inp.click({ timeout: 3000 }).catch(() => {}); await inp.fill("", { timeout: 3000 }).catch(() => {});
          await inp.pressSequentially(postcode, { delay: 60, timeout: 6000 });
          if ((await inp.inputValue().catch(() => "")) !== postcode) await inp.fill(postcode, { timeout: 4000 }).catch(() => {});
          pin = "typed";
          await sleep(1800);
          // Location pickers (map + search): pick the first suggestion for the postcode, then confirm.
          const picked = await page.evaluate((pc) => {
            const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top < innerHeight; };
            const opts = [...document.querySelectorAll('[role=option],li,button,[role=button],div')].filter((e) => vis(e) && !e.matches("input") && !e.querySelector("input") && e.children.length < 6 && new RegExp(pc + "|mumbai", "i").test(e.innerText || "") && (e.innerText || "").length < 160);
            // one suggestion, not the list: the shortest matching block, then the highest on screen
            const local = (e) => (/india|mumbai|maharashtra/i.test(e.innerText || "") ? 0 : 1); // the public postcode is Mumbai's
            const o = opts.sort((a, b) => local(a) - local(b) || (a.innerText || "").length - (b.innerText || "").length || a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]; if (!o) return null;
            const target = o.closest('[role=option],li,button,[role=button]') || o; target.click(); return (target.innerText || "").replace(/\s+/g, " ").slice(0, 80); }, postcode).catch(() => null);
          if (picked) { steps.push("picked " + picked); await sleep(1500);
            const ok = page.locator("button", { hasText: /^(confirm( location)?|apply|save|done|submit|update|proceed|continue)$/i }).first();
            for (let k = 0; k < 6; k++) { if (await ok.count() && await ok.isEnabled().catch(() => false)) break; await sleep(500); }
            if (await ok.count()) { await ok.click({ timeout: 4000 }).catch(() => {}); steps.push("confirmed location"); }
            await sleep(4000); }
          else {
            const btn = inp.locator("xpath=ancestor::*[self::form or self::div][1]//button").first();
            if (await btn.count()) await btn.click({ timeout: 3000 }).catch(() => inp.press("Enter")); else await inp.press("Enter");
            await sleep(3500);
          }
          if (page.url() !== home) { await page.goBack().catch(() => {}); await sleep(1500); pin = "typed, page changed"; }
          delivery = await page.evaluate((pc) => { const t = (x) => (x.innerText || "").replace(/\s+/g, " ").trim();
            // The result can land outside the area that held the field (location pickers): prefer a block with a date.
            const dated = (s) => /\b(by|within|expected|arrives?|get it|tomorrow|today|\d+\s*(-|to)\s*\d+\s*days|\d+\s*days)\b|\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+\d|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(s);
            // Policy lines ("damaged items must be reported within 24 hours of delivery") are not a delivery result.
            const realDate = (s) => /\b(tomorrow|today|(mon|tue|wed|thu|fri|sat|sun)[a-z]*|\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}|\d+\s*(-|to)\s*\d+\s*(business |working )?days)\b/i.test(s);
            const policy = (s) => !realDate(s) && /\b(return|refund|exchange|damaged|defective|incorrect|reported|cancell?ation|replacement polic)/i.test(s);
            const a = document.querySelector("[data-troo-delivery]"); const at = a ? t(a) : "";
            if (at && dated(at) && !policy(at)) return at.slice(0, 400);
            const needs = [...document.querySelectorAll("div, p, span")].map(t).find((s) => s.length < 120 && /select (your |a )?(size|variant|colou?r).{0,30}(deliver|date)/i.test(s));
            if (needs) return needs; // the store shows a date only after a size is picked
            const c = [...document.querySelectorAll("main div, main section, div, p, span")].filter((e) => { const s = t(e); return s.length > 8 && s.length < 400 && /deliver|dispatch|ships?|arriv|expected/i.test(s) && dated(s) && !policy(s) && !e.closest("header,nav,footer"); });
            return c.length ? t(c.sort((x, y) => t(x).length - t(y).length)[0]).slice(0, 400) : (at ? at.slice(0, 400) : null); }, postcode).catch(() => null);
          steps.push("typed postcode");
        } catch (e) { steps.push("postcode field found, typing failed"); }
      } else steps.push("no postcode field");
    }
    await clearOverlays(page, false);
    // pop-up text goes first: the engine keeps only the first 24,000 characters of this text
    // Tables (size charts, spec and nutrition tables) are read even inside closed tabs, drawers and pop-ups: a size chart's
    // second tab or a drawer closed after a tap still holds the numbers (Andamen, 8 Dec: front length 28.5-32.1 in was in
    // a size-chart drawer, and the audit asked the store to add garment lengths).
    const tables = await page.evaluate(() => { const out = [], seenT = new Set(); let total = 0;
      for (const t of document.querySelectorAll("table")) { if (t.closest("header,nav,footer") || total > 4000) continue;
        const rows = [...t.querySelectorAll("tr")].slice(0, 40).map((r) => [...r.children].map((c) => (c.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" | ")).filter(Boolean);
        const txt = rows.join("\n"); if (txt.length < 20 || !/\d/.test(txt) || seenT.has(txt)) continue; seenT.add(txt);
        const cap = (t.caption && t.caption.textContent || "").trim(); out.push((cap ? cap + "\n" : "") + txt.slice(0, 1500)); total += txt.length; }
      return out.join("\n\n"); }).catch(() => "");
    const after = (tapped && tapped.shown.length ? "[Shown in pop-ups after a tap]\n" + tapped.shown.join("\n\n") + "\n[End of pop-ups]\n\n" : "")
      + (tables ? "[Tables on the page, also inside closed tabs and pop-ups]\n" + tables + "\n[End of tables]\n\n" : "") + (await page.evaluate(() => document.body.innerText).catch(() => ""));
    // Scroll down in steps so lazy review widgets load, then read the reviews shown on the page.
    mark("postcode");
    for (let k = 0; k < 14; k++) { await page.mouse.wheel(0, 900).catch(() => {}); await sleep(250); }
    await sleep(1500);
    let reviews = await page.evaluate(REVIEWS).catch(() => null);
    // Fewer than 15 shown: press the review widget's "load more" button up to 4 times (only reveals more reviews).
    for (let k = 0; k < 4 && !late() && reviews && reviews.reviews.length && reviews.reviews.length < 15; k++) {
      const more = page.locator("button,a,[role=button]").filter({ hasText: /^\s*(load|show|see|view|read)\s+more(\s+reviews)?\s*$|^\s*more reviews\s*$|^\s*next\s*(page)?\s*[›»>]?\s*$/i });
      const n = await more.count().catch(() => 0); let hit = null;
      for (let i = 0; i < n && !hit; i++) { const el = more.nth(i); if (await el.evaluate((e) => !!e.closest("[class*='review' i],[id*='review' i]") && !e.closest("header,nav,footer")).catch(() => false) && await el.isVisible().catch(() => false)) hit = el; }
      if (!hit) break;
      await hit.click({ timeout: 3000 }).catch(() => {}); await sleep(1800);
      const again = await page.evaluate(REVIEWS).catch(() => null);
      if (!again || again.reviews.length <= reviews.reviews.length) break;
      reviews = again;
    }
    if (reviews && reviews.reviews.length) steps.push(`read ${reviews.reviews.length} reviews shown on the page`);
    if (page.__pops) steps.push(`closed ${page.__pops} pop-up${page.__pops > 1 ? "s" : ""} covering the page`);
    const popups = await page.evaluate(() => window.__trooPop || null).catch(() => null);
    const cta2 = await page.evaluate(CTAMEASURE).catch(() => null); if (cta2) Object.assign(m.ui, cta2); // settled page (coverage C1)
    return { ok: true, reviews, before: m.before, chrome: m.chrome, fold: m.fold, after, ui: m.ui, facts: m.facts, dom, screens, postcode: pin, delivery, sections_opened: opened, fold_shot: foldShot, shot: full, steps, final_url: page.url(), keyboard, popups, timing: (mark("done"), timing) };
  } finally { await ctx.close().catch(() => {}); }
}
async function desktopShot(b, url) {
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1, locale: "en-IN" });
  try { const page = await open(ctx, url); const first = await page.screenshot({ type: "jpeg", quality: 70, timeout: 15000 }).then((x) => "data:image/jpeg;base64," + x.toString("base64")).catch(() => null); const full = await shot(page, 1366); return { ...full, first }; } finally { await ctx.close().catch(() => {}); }
}

const jobs = new Map();
// One read: phone first, then the desktop screen with whatever time is left (a read without the desktop screen is still
// a full read). Limit: 175 s on a small host, 80 s otherwise.
async function runRead(url, pc, lite = false, x = null) {
  // The clock starts once this read has the browser: time spent waiting behind another read does not count (Giva, 30 Nov:
  // a read queued behind another had ~40 s left and was cut off, so the audit said "not a product page").
  let LIMIT = 120000; await slot(1); const t0 = Date.now(); let own = null;
  try {
    if (gone(x)) return { ok: false, skipped: true, reason: "skipped: nobody was waiting for this read any more", ms: 0 };
    const b = await getBrowser(); if (REMOTE.has(b)) own = b; else LIMIT = LOW_MEM ? 175000 : 80000;
    const dk = () => desktopShot(b, url).catch((e) => ({ error: String(e.message || e).slice(0, 160) }));
    const late = (ms) => sleep(Math.max(0, ms)).then(() => { throw new Error("took too long"); });
    let phone, desktop;
    if (LOW_MEM) {
      // 512 MB: a second (desktop-size) page after the long phone read ran the host out of memory and restarted it
      // (28 Nov, Render free), losing the read. The phone read is what a phone audit needs, so the desktop screen is skipped.
      phone = await Promise.race([phoneRead(b, url, pc, lite, t0 + LIMIT - 45000), late(LIMIT - 5000)]);
      desktop = { error: "desktop screen skipped on the small host" };
    } else [phone, desktop] = await Promise.race([Promise.all([phoneRead(b, url, pc, lite, t0 + LIMIT - 30000), dk()]), late(LIMIT)]);
    // Blocked without a proxy: open the page once more through a residential proxy, with the CAPTCHA solver on (BB_PROXY=auto).
    let proxied = false;
    if (phone && phone.blocked && own && BB_PROXY === "auto" && !gone(x)) {
      console.log("page-reader: bot check without a proxy, trying again through one", url);
      await closeSoon(own); own = null;
      const pb = await bbBrowser(true).catch((e) => { console.log("proxy session failed:", String(e.message || e).slice(0, 160)); return null; });
      if (pb) {
        own = pb; proxied = true; const t1 = Date.now();
        const again = await Promise.race([phoneRead(pb, url, pc, lite, t1 + 100000), late(110000)]).catch((e) => ({ ok: false, reason: String(e.message || e).slice(0, 200) }));
        if (again && !again.blocked && again.ok !== false) { phone = again; (phone.steps = phone.steps || []).push("opened through a proxy after a bot check"); }
        if (desktop && !desktop.full && !phone.blocked) desktop = await Promise.race([desktopShot(pb, url), late(40000)]).catch((e) => ({ error: String(e.message || e).slice(0, 160) }));
      }
    }
    return { ok: true, ms: Date.now() - t0, lite, proxied, phone, desktop: desktop && desktop.full ? desktop : null, desktop_error: desktop && desktop.error || null };
  } catch (e) { return { ok: false, reason: String(e.message || e).slice(0, 200), ms: Date.now() - t0 }; }
  finally {
    // Small host: Chrome's memory grows from read to read and the reader ran out of 512 MB on Giva (30 Nov). A fresh
    // Chrome per read costs ~2 s and starts every read with the memory free.
    if (LOW_MEM && browser) { const b = browser; browser = null; await closeSoon(b); }
    if (own) await closeSoon(own);
    free();
  }
}
// Coverage P4 (30 Nov): the desktop first screen as its own small job, after the phone read (the 512 MB host can't hold
// both in one read). A fresh Chrome, lite on the small host, one screenshot and the buy-box measures. The second read uses
// it as its other-device check.
async function runDesk(url, x = null) {
  let LIMIT = 90000; await slot(0); const t0 = Date.now(); let own = null;
  try {
    if (gone(x, 300000)) return { ok: false, skipped: true, reason: "skipped: nobody was waiting for this read any more", ms: 0 };
    const b = await getBrowser(); if (REMOTE.has(b)) own = b; else LIMIT = LOW_MEM ? 90000 : 60000; const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1, locale: "en-IN" });
    try {
      const d = await Promise.race([(async () => { const page = await open(ctx, url, LOW_MEM); const m = await page.evaluate(MEASURE, 900).catch(() => null);
        const first = await page.screenshot({ type: "jpeg", quality: 70, timeout: 15000 }).then((x) => "data:image/jpeg;base64," + x.toString("base64")).catch(() => null);
        return { first, full: first, w: 1366, h: 900, ui: m ? { cta_found: m.ui.cta_found, cta_above_fold: m.ui.cta_above_fold, price_above_fold: m.ui.price_above_fold, images_above_fold: m.ui.images_above_fold } : null, final_url: page.url(), lite: LOW_MEM }; })(),
        sleep(LIMIT).then(() => { throw new Error("took too long"); })]);
      return d.first ? { ok: true, ms: Date.now() - t0, desktop: d } : { ok: false, reason: "no desktop screenshot", ms: Date.now() - t0 };
    } finally { await ctx.close().catch(() => {}); }
  } catch (e) { return { ok: false, reason: String(e.message || e).slice(0, 200), ms: Date.now() - t0 }; }
  finally { if (LOW_MEM && browser) { const bb = browser; browser = null; await closeSoon(bb); } if (own) await closeSoon(own); free(); }
}
// One PageSpeed call, trimmed to what the audit reads (the full answer is 5-10 MB, mostly audits it never uses).
const PSI_AUDITS = ["first-contentful-paint", "largest-contentful-paint", "total-blocking-time", "cumulative-layout-shift", "speed-index", "interactive", "server-response-time", "final-screenshot"];
async function psiFetch(api) {
  const t0 = Date.now();
  try {
    const r = await fetch(api, { signal: AbortSignal.timeout(100000) });
    const text = await r.text(); let d = null; try { d = JSON.parse(text); } catch { /* not JSON */ }
    if (d && d.lighthouseResult) {
      const lr = d.lighthouseResult, a = {}; for (const k of PSI_AUDITS) if (lr.audits && lr.audits[k]) a[k] = lr.audits[k];
      d = { lighthouseResult: { audits: a, categories: { performance: (lr.categories || {}).performance || { score: null } }, runtimeError: lr.runtimeError, runWarnings: lr.runWarnings, lighthouseVersion: lr.lighthouseVersion, fetchTime: lr.fetchTime, fullPageScreenshot: lr.fullPageScreenshot }, loadingExperience: d.loadingExperience };
    }
    return { fetched: true, ok: r.ok, status: r.status, ms: Date.now() - t0, text: d ? JSON.stringify(d) : text.slice(0, 200000) };
  } catch (e) { return { fetched: true, ok: false, status: 0, ms: Date.now() - t0, text: "", error: String(e.message || e).slice(0, 200) }; }
}
const send = (res, code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(s) }); res.end(s); };
http.createServer(async (req, res) => {
  if (req.method === "GET") return send(res, 200, { ok: true, service: "page-reader", busy: running, waiting: queue.length, waiting_phone: queue.filter((q) => q.pri > 0).length, up_s: Math.round(process.uptime()), jobs: jobs.size, low_mem: LOW_MEM, browserbase: bbOn(), bb_error: bbOn() ? null : bbLastError || null });
  if (req.method !== "POST" || !req.url.startsWith("/audit")) return send(res, 404, { ok: false });
  if (!KEY || req.headers["x-troo-key"] !== KEY) return send(res, 401, { ok: false, reason: "bad key" });
  let body = ""; for await (const c of req) { body += c; if (body.length > 10000) return send(res, 413, { ok: false }); }
  let j; try { j = JSON.parse(body); } catch { return send(res, 400, { ok: false, reason: "bad json" }); }
  // Reads on a slow host (Render free: a fraction of one CPU) take up to ~3 minutes, longer than one backend request may
  // last (Supabase free stops a request at 150 s). So a read can run as a job: POST /audit {async:true} answers at once
  // with a job id, and POST /audit/result {job} answers "pending" until the read is done.
  // A finished read is kept 3 minutes after it is first handed out: the browser and the server both poll the same read
  // (GIVA, 5 Dec), and deleting it on the first answer made the second poller see "unknown read", count it as a crash
  // and read the whole page again in light mode (~50 s lost).
  for (const [id, x] of jobs) if (Date.now() - x.at > 15 * 60000 || (x.handed && Date.now() - x.handed > 180000)) jobs.delete(id);
  if (req.url.startsWith("/audit/result")) {
    const x = jobs.get(String(j.job || "")); if (!x) return send(res, 200, { ok: false, reason: "unknown or expired read" });
    x.asked = Date.now();
    if (!x.done) return send(res, 200, { ok: true, pending: true, waited: Math.round((Date.now() - x.at) / 1000) });
    if (!x.handed) x.handed = Date.now(); return send(res, 200, x.result);
  }
  // Google PageSpeed runs here as a job, not on Supabase: a run takes up to 100 s and Supabase stops its workers on a
  // fixed clock, so a finished run was lost before it was saved and the audit waited ~3 minutes for a restart (GIVA,
  // 5 Dec). Here the run keeps going whatever happens to the caller, and a restarted step picks the same job up again.
  // POST /audit/psi {api} -> {job}; the answer comes from /audit/result like a page read.
  if (req.url.startsWith("/audit/psi")) {
    const api = String(j.api || "");
    if (!/^https:\/\/www\.googleapis\.com\/pagespeedonline\/v5\/runPagespeed\?/.test(api)) return send(res, 400, { ok: false, reason: "bad pagespeed address" });
    const id = crypto.randomUUID(), x = { at: Date.now(), asked: Date.now(), done: false }; jobs.set(id, x);
    psiFetch(api).then((r) => { x.result = r; x.done = true; });
    return send(res, 200, { ok: true, pending: true, job: id });
  }
  const url = okUrl(j.url); if (!url) return send(res, 400, { ok: false, reason: "bad url" });
  const pc = String(j.postcode || "").replace(/\D/g, "").slice(0, 8);
  if (j.async) { const id = crypto.randomUUID(), x = { at: Date.now(), asked: Date.now(), done: false }; jobs.set(id, x); (j.desktop_only ? runDesk(url, x) : runRead(url, pc, !!j.lite, x)).then((r) => { x.result = r; x.done = true; }); return send(res, 200, { ok: true, pending: true, job: id }); }
  if (j.desktop_only) return send(res, 200, await runDesk(url));
  send(res, 200, await runRead(url, pc, !!j.lite));
}).listen(PORT, () => console.log("page-reader on", PORT));
