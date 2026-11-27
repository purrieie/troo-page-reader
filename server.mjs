// Page reader: a headless browser for the TrooCRO page audit.
// POST /audit { url, postcode }  (header x-troo-key) → phone read (text before/after opening sections, first-screen text,
// postcode typed, code-measured UI facts, screenshots) + desktop screenshot. GET / is a health check (also wakes the Space).
import http from "node:http";
import { chromium } from "playwright";

const KEY = process.env.TROO_KEY || "";
const PORT = Number(process.env.PORT || 7860);
const MAX_H = 9000; // screenshot height cap, px
const LOW_MEM = process.env.LOW_MEM === "1"; // small hosts (Render free, 512 MB): one page at a time
let browser = null, running = 0; const queue = [];
const getBrowser = async () => (browser && browser.isConnected() ? browser : (browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", ...(LOW_MEM ? ["--no-zygote", "--renderer-process-limit=2", "--js-flags=--max-old-space-size=256"] : [])] })));
const slot = () => new Promise((res) => { if (running < (LOW_MEM ? 1 : 2)) { running++; res(); } else queue.push(res); });
const free = () => { const n = queue.shift(); if (n) n(); else running--; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function okUrl(u) {
  try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) return null;
    if (/^(localhost|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(x.hostname) || !x.hostname.includes(".")) return null;
    return x.href; } catch { return null; }
}

// Runs inside the page: text on the first screen, text visible now, and UI facts measured from the layout.
const MEASURE = (foldH) => {
  const vis = (e) => { const s = getComputedStyle(e); if (s.display === "none" || s.visibility === "hidden" || +s.opacity === 0) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const leaves = [...document.querySelectorAll("body *")].filter((e) => !["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH"].includes(e.tagName) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1) && vis(e));
  const fold = leaves.filter((e) => { const r = e.getBoundingClientRect(); return r.top < foldH && r.bottom > 0; }).map((e) => e.innerText.trim()).filter(Boolean);
  // contrast
  const rgb = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(",").map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = (e) => { for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.backgroundImage && s.backgroundImage !== "none") return null; const c = rgb(s.backgroundColor); if (c && c.a > 0.9) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
  let checked = 0, lowContrast = 0, small = 0, minFont = 99; const lowEx = [], smallEx = [];
  for (const e of leaves.slice(0, 1500)) {
    const s = getComputedStyle(e), fs = parseFloat(s.fontSize), t = e.innerText.trim().slice(0, 60); if (!t || t.length < 3) continue;
    checked++; minFont = Math.min(minFont, fs); if (fs < 12) { small++; if (smallEx.length < 4) smallEx.push(`${t} (${fs}px)`); }
    const fg = rgb(s.color), bg = bgOf(e); if (!fg || !bg) continue;
    const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const large = fs >= 24 || (fs >= 18.66 && +s.fontWeight >= 700);
    if (ratio < (large ? 3 : 4.5)) { lowContrast++; if (lowEx.length < 5) lowEx.push(`${t} (${ratio.toFixed(1)}:1)`); }
  }
  // tap targets (phone): links/buttons/inputs smaller than 44px on a side, outside header/footer menus
  const taps = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,[role=button],summary")].filter((e) => vis(e) && !e.closest("footer"));
  const smallTaps = taps.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 44 && r.height < 44; });
  // add to cart
  const atcs = [...document.querySelectorAll("button,input[type=submit],a,[role=button]")].filter((e) => vis(e) && /add to (cart|bag|basket)|buy (it )?now|order now/i.test((e.innerText || e.value || e.getAttribute("aria-label") || "").trim()));
  const atc = atcs[0]; const ar = atc ? atc.getBoundingClientRect() : null;
  const price = /(₹|rs\.?\s?\d|\$\s?\d|€\s?\d|£\s?\d|mrp)/i.test(fold.join(" "));
  return { before: document.body.innerText, fold: fold.join("\n"),
    ui: { text_checked: checked, low_contrast: lowContrast, low_contrast_examples: lowEx, small_text: small, small_text_examples: smallEx, min_font_px: minFont === 99 ? null : minFont,
      tap_targets: taps.length, small_tap_targets: smallTaps.length, small_tap_examples: smallTaps.slice(0, 5).map((e) => (e.innerText || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 40)),
      cta_found: !!atc, cta_text: atc ? (atc.innerText || atc.value || "").trim().slice(0, 40) : null, cta_above_fold: ar ? ar.top < foldH && ar.bottom > 0 : null, cta_height_px: ar ? Math.round(ar.height) : null,
      price_above_fold: price, page_height_px: document.documentElement.scrollHeight, sideways_scroll: document.documentElement.scrollWidth > innerWidth + 4,
      images_above_fold: [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return vis(i) && r.top < foldH && r.width > 120; }).length } };
};
const STICKY = () => [...document.querySelectorAll("button,input[type=submit],a,[role=button]")].some((e) => {
  const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.top >= 0 && r.bottom <= innerHeight)) return false;
  if (!/add to (cart|bag|basket)|buy (it )?now|order now/i.test((e.innerText || e.value || "").trim())) return false;
  for (let x = e; x; x = x.parentElement) { const p = getComputedStyle(x).position; if (p === "fixed" || p === "sticky") return true; } return false; });

async function closePopups(page) {
  await page.keyboard.press("Escape").catch(() => {});
  await page.evaluate(() => { for (const e of document.querySelectorAll('[aria-label*="close" i],[class*="close" i][role=button],button[class*="close" i],.klaviyo-close-form,.needsclick button[aria-label]')) { const r = e.getBoundingClientRect(); const d = e.closest('[role=dialog],[aria-modal=true],[class*="popup" i],[class*="modal" i]'); if (d && r.width > 0) try { e.click(); } catch {} } }).catch(() => {});
}
async function shot(page, w) {
  const h = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 2000);
  const buf = await page.screenshot({ type: "jpeg", quality: 60, fullPage: true, clip: { x: 0, y: 0, width: w, height: Math.min(h, MAX_H) }, timeout: 20000 });
  return { full: "data:image/jpeg;base64," + buf.toString("base64"), w, h: Math.min(h, MAX_H) };
}
async function open(ctx, url) {
  const page = await ctx.newPage();
  await page.route("**/*", (r) => (["media", "websocket"].includes(r.request().resourceType()) ? r.abort() : r.continue()));
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 35000 });
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await sleep(1200); await closePopups(page);
  return page;
}

async function phoneRead(b, url, postcode) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: "en-IN",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" });
  const steps = [];
  try {
    const page = await open(ctx, url); const home = page.url();
    const m = await page.evaluate(MEASURE, 844); steps.push("measured first screen");
    const foldShot = await page.screenshot({ type: "jpeg", quality: 60, timeout: 15000 }).then((x) => "data:image/jpeg;base64," + x.toString("base64")).catch(() => null);
    const full = await shot(page, 390).catch(() => null);
    await page.evaluate(() => window.scrollTo(0, Math.min(2200, document.documentElement.scrollHeight / 2))); await sleep(700);
    m.ui.sticky_cta = await page.evaluate(STICKY).catch(() => null);
    await page.evaluate(() => window.scrollTo(0, 0));
    // open every collapsed section in the main page (not menus, not links that leave the page)
    const opened = await page.evaluate(() => {
      let n = 0; document.querySelectorAll("details:not([open])").forEach((d) => { if (!d.closest("header,nav,footer,[role=dialog]")) { d.open = true; n++; } });
      const sel = '[aria-expanded="false"],.accordion__title,.collapsible-trigger,[data-accordion-trigger],[class*="accordion" i] > button,[class*="tab" i][role=tab]';
      for (const e of [...document.querySelectorAll(sel)].slice(0, 60)) {
        if (e.closest("header,nav,footer,[role=dialog],[class*=drawer i],[class*=menu i]")) continue;
        const href = e.tagName === "A" ? e.getAttribute("href") || "" : ""; if (href && !href.startsWith("#") && !href.startsWith("javascript")) continue;
        try { e.click(); n++; } catch {}
      } return n; }).catch(() => 0);
    await sleep(1200); if (page.url() !== home) { await page.goBack().catch(() => {}); await sleep(1500); }
    steps.push(`opened ${opened} sections`);
    // type the public postcode
    let pin = "none", delivery = null;
    if (postcode) {
      await page.evaluate(() => { const i = [...document.querySelectorAll("input")].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest("header,nav,footer,[role=dialog]") && /pin ?code|pincode|zip|postal|post ?code|delivery|check/i.test([e.name, e.placeholder, e.id, e.getAttribute("aria-label")].join(" ")) && !/email|phone|search|qty|quantity/i.test([e.name, e.type, e.placeholder].join(" ")); }); if (i) i.setAttribute("data-troo-pin", "1"); }).catch(() => {});
      const inp = page.locator("[data-troo-pin]").first();
      if (await inp.count().catch(() => 0)) {
        try {
          await inp.scrollIntoViewIfNeeded({ timeout: 3000 }); await inp.fill(postcode, { timeout: 4000 }); pin = "typed";
          const btn = inp.locator("xpath=ancestor::*[self::form or self::div][1]//button").first();
          if (await btn.count()) await btn.click({ timeout: 3000 }).catch(() => inp.press("Enter")); else await inp.press("Enter");
          await sleep(3500); if (page.url() !== home) { await page.goBack().catch(() => {}); await sleep(1500); pin = "typed, page changed"; }
          delivery = await inp.evaluate((e) => { let x = e; for (let i = 0; i < 4 && x.parentElement; i++) x = x.parentElement; return x.innerText.trim().slice(0, 400); }).catch(() => null);
          steps.push("typed postcode");
        } catch (e) { steps.push("postcode field found, typing failed"); }
      } else steps.push("no postcode field");
    }
    const after = await page.evaluate(() => document.body.innerText).catch(() => "");
    return { ok: true, before: m.before, fold: m.fold, after, ui: m.ui, postcode: pin, delivery, sections_opened: opened, fold_shot: foldShot, shot: full, steps, final_url: page.url() };
  } finally { await ctx.close().catch(() => {}); }
}
async function desktopShot(b, url) {
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1, locale: "en-IN" });
  try { const page = await open(ctx, url); return await shot(page, 1366); } finally { await ctx.close().catch(() => {}); }
}

const send = (res, code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(s) }); res.end(s); };
http.createServer(async (req, res) => {
  if (req.method === "GET") return send(res, 200, { ok: true, service: "page-reader", busy: running, waiting: queue.length });
  if (req.method !== "POST" || !req.url.startsWith("/audit")) return send(res, 404, { ok: false });
  if (!KEY || req.headers["x-troo-key"] !== KEY) return send(res, 401, { ok: false, reason: "bad key" });
  let body = ""; for await (const c of req) { body += c; if (body.length > 10000) return send(res, 413, { ok: false }); }
  let j; try { j = JSON.parse(body); } catch { return send(res, 400, { ok: false, reason: "bad json" }); }
  const url = okUrl(j.url); if (!url) return send(res, 400, { ok: false, reason: "bad url" });
  const t0 = Date.now(); await slot();
  try {
    const b = await getBrowser();
    const pc = String(j.postcode || "").replace(/\D/g, "").slice(0, 8), dk = () => desktopShot(b, url).catch((e) => ({ error: String(e.message || e).slice(0, 160) }));
    const work = LOW_MEM ? (async () => { const ph = await phoneRead(b, url, pc); return [ph, await dk()]; })() : Promise.all([phoneRead(b, url, pc), dk()]);
    const [phone, desktop] = await Promise.race([work, sleep(LOW_MEM ? 110000 : 80000).then(() => { throw new Error("took too long"); })]);
    send(res, 200, { ok: true, ms: Date.now() - t0, phone, desktop: desktop && desktop.full ? desktop : null, desktop_error: desktop && desktop.error || null });
  } catch (e) { send(res, 200, { ok: false, reason: String(e.message || e).slice(0, 200), ms: Date.now() - t0 }); }
  finally { free(); }
}).listen(PORT, () => console.log("page-reader on", PORT));
