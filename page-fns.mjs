// In-page functions shared by the page reader (Playwright) and the bookmarklet (the shopper's own browser).
// Each one is self-contained: it is sent into a page as source text, so it may not use anything from outside.
// Runs inside the page: text on the first screen, text visible now, and UI facts measured from the layout.
export const MEASURE = (foldH) => {
  // Visible = rendered, inside the page's width (closed side menus sit off-canvas), not aria-hidden or inert.
  const vis = (e) => { const s = getComputedStyle(e); if (s.display === "none" || s.visibility === "hidden" || +s.opacity === 0) return false; const r = e.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0) || r.right <= 0 || r.left >= innerWidth) return false; return !e.closest('[aria-hidden="true"],[inert]'); };
  // On the first screen = visible AND actually on top at its own spot (not covered by a drawer, not clipped away).
  const onTop = (e) => { const r = e.getBoundingClientRect(); const x = Math.min(innerWidth - 1, Math.max(0, r.left + Math.min(r.width, 40) / 2)), y = Math.min(foldH - 1, Math.max(0, r.top + Math.min(r.height, 20) / 2)); const h = document.elementFromPoint(x, y); return !!h && (h === e || e.contains(h) || h.contains(e)); };
  const leaves = [...document.querySelectorAll("body *")].filter((e) => e instanceof HTMLElement && !["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH"].includes(e.tagName) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1) && vis(e));
  const fold = leaves.filter((e) => { const r = e.getBoundingClientRect(); return r.top < foldH && r.bottom > 0 && onTop(e); }).map((e) => (e.innerText || "").trim()).filter(Boolean);
  // Text visible before opening anything: the page's text minus closed off-canvas menus and aria-hidden blocks.
  let before = document.body.innerText;
  const hiddenRoots = [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return (r.width > 0 && (r.right <= 0 || r.left >= innerWidth)) || e.matches('[aria-hidden="true"],[inert]'); });
  for (const e of hiddenRoots) { if (hiddenRoots.some((a) => a !== e && a.contains(e))) continue; const t = (e.innerText || "").trim(); if (t.length > 20) before = before.replace(t, " "); }
  // contrast
  const rgb = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(",").map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = (e) => { for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.backgroundImage && s.backgroundImage !== "none") return null; const c = rgb(s.backgroundColor); if (c && c.a > 0.9) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
  let checked = 0, lowContrast = 0, small = 0, minFont = 99; const lowEx = [], smallEx = [];
  for (const e of leaves.slice(0, 1500)) {
    const s = getComputedStyle(e), fs = parseFloat(s.fontSize), t = (e.innerText || "").trim().slice(0, 60); if (!t || t.length < 3) continue;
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
  // Some buttons render through their children (the button's own box is 0 wide): measure the children then.
  const boxOf = (e) => { const r = e.getBoundingClientRect(); if (r.width > 0 && r.height > 0) return r; const k = [...e.querySelectorAll("*")].map((c) => c.getBoundingClientRect()).filter((q) => q.width > 0 && q.height > 0); if (!k.length) return null;
    const top = Math.min(...k.map((q) => q.top)), bottom = Math.max(...k.map((q) => q.bottom)), left = Math.min(...k.map((q) => q.left)), right = Math.max(...k.map((q) => q.right)); return { top, bottom, left, right, width: right - left, height: bottom - top }; };
  const atcs = [...document.querySelectorAll("button,input[type=submit],a,[role=button]")].filter((e) => /add to (cart|bag|basket)|buy (it )?now|order now/i.test((e.innerText || e.value || e.getAttribute("aria-label") || "").trim()) && !e.closest('[aria-hidden="true"],[inert]') && getComputedStyle(e).visibility !== "hidden")
    .map((e) => [e, boxOf(e)]).filter(([, r]) => r && r.right > 0 && r.left < innerWidth).sort((a, b) => a[1].top - b[1].top);
  const atc = atcs[0] && atcs[0][0]; const ar = atcs[0] ? atcs[0][1] : null;
  const price = /(₹|rs\.?\s?\d|\$\s?\d|€\s?\d|£\s?\d|mrp)/i.test(fold.join(" "));
  // Coverage C1 (30 Nov): the buy button against what's behind it (non-text contrast, WCAG 3:1), and its text.
  const ratioOf = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  let ctaContrast = null, ctaTextContrast = null;
  // The primary button is the most prominent buy button on the first row of them (Giva: an outlined "Buy Now" sits
  // left of the filled "Add To Cart"; the filled one is primary).
  // A button's fill: its own colour, or an inner layer or ::before that covers most of it (Giva paints a transparent
  // button through an inner element).
  // Layers in the order a shopper sees them: an inner layer covering most of the button (it sits on top), then the
  // button's own colour, then its gradient (Giva: "Add To Cart" is a pink gradient; "Buy Now" has a white inner layer
  // over the gradient, so it reads as an outlined button), then a ::before layer.
  const gradOf = (bgi) => { const cs = String(bgi || "").match(/rgba?\([^)]+\)/g); if (!cs) return null; const v = cs.map(rgb).filter((c) => c && c.a > 0.9); if (!v.length) return null;
    return { r: v.reduce((t, c) => t + c.r, 0) / v.length, g: v.reduce((t, c) => t + c.g, 0) / v.length, b: v.reduce((t, c) => t + c.b, 0) / v.length, a: 1 }; };
  const fillColor = (e) => { const r = e.getBoundingClientRect(), area = Math.max(1, r.width * r.height);
    for (const k of e.querySelectorAll("*")) { const ks = getComputedStyle(k), c = rgb(ks.backgroundColor), q = k.getBoundingClientRect(); if (q.width * q.height < area * 0.85) continue; if (c && c.a > 0.9) return c; const g = gradOf(ks.backgroundImage); if (g) return g; }
    const s = getComputedStyle(e), own = rgb(s.backgroundColor); if (own && own.a > 0.9) return own; const g = gradOf(s.backgroundImage); if (g) return g;
    for (const ps of ["::before", "::after"]) { const c = rgb(getComputedStyle(e, ps).backgroundColor); if (c && c.a > 0.9) return c; } return null; };
  const fillOf = (e) => { const f = fillColor(e), behind = e.parentElement ? bgOf(e.parentElement) : null; return f && behind ? ratioOf(f, behind) : 1; };
  const row = atcs.filter(([, r]) => ar && Math.abs(r.top - ar.top) < 24).map(([e]) => e);
  const pcta = row.length > 1 ? row.slice().sort((a, b) => fillOf(b) - fillOf(a))[0] : atc;
  if (pcta) { const atc = pcta, s = getComputedStyle(atc), own = fillColor(atc), behind = atc.parentElement ? bgOf(atc.parentElement) : { r: 255, g: 255, b: 255, a: 1 }, border = parseFloat(s.borderTopWidth) >= 1 ? rgb(s.borderTopColor) : null;
    if (behind) { const c = []; if (own && own.a > 0.9) c.push(ratioOf(own, behind)); if (border && border.a > 0.5) c.push(ratioOf(border, behind)); if (c.length) ctaContrast = Math.round(Math.max(...c) * 10) / 10;
      const fg = rgb(s.color), base = own && own.a > 0.9 ? own : behind; if (fg && base) ctaTextContrast = Math.round(ratioOf(fg, base) * 10) / 10; } }
  // Coverage C1: buttons and block links (not links inside running text) closer than 8px to each other, top two screens.
  const tb = taps.filter((e) => getComputedStyle(e).display !== "inline").map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0 && r.height > 0 && r.top < foldH * 2).slice(0, 250);
  let tight = 0; const tightEx = [];
  for (let i = 0; i < tb.length; i++) for (let k = i + 1; k < tb.length; k++) { const [a, ra] = tb[i], [b, rb] = tb[k]; if (a.contains(b) || b.contains(a)) continue;
    const dx = Math.max(0, Math.max(ra.left, rb.left) - Math.min(ra.right, rb.right)), dy = Math.max(0, Math.max(ra.top, rb.top) - Math.min(ra.bottom, rb.bottom)); if (dx === 0 && dy === 0) continue;
    const gap = dx === 0 ? dy : dy === 0 ? dx : Math.hypot(dx, dy);
    // Big targets stacked closely (accordion rows, full-width buttons) aren't a mis-tap risk: a pair counts only when one
    // of the two is under 44px across the gap.
    const across = dx === 0 ? Math.min(ra.height, rb.height) : Math.min(ra.width, rb.width);
    if (gap < 8 && across < 44) { tight++; if (tightEx.length < 4) tightEx.push(`${(a.innerText || a.getAttribute("aria-label") || a.tagName).trim().slice(0, 24)} / ${(b.innerText || b.getAttribute("aria-label") || b.tagName).trim().slice(0, 24)} (${Math.round(gap)}px)`); } }
  // Coverage R4a: icon-only buttons and links with no name a screen reader can read.
  const iconBtns = [...document.querySelectorAll("button,a[href],[role=button]")].filter((e) => vis(e) && !(e.innerText || "").trim() && e.querySelector("svg,img,i,span"));
  const unnamed = iconBtns.filter((e) => !(e.getAttribute("aria-label") || "").trim() && !e.getAttribute("aria-labelledby") && !(e.getAttribute("title") || "").trim() && ![...e.querySelectorAll("img")].some((i) => (i.getAttribute("alt") || "").trim()) && ![...e.querySelectorAll("svg title")].some((t) => t.textContent.trim()));
  // Coverage R4a: a country or currency switcher, and where it sits.
  const loc = document.querySelector('form[action*="localization"],select[name*="country" i],select[name*="currency" i],[aria-label*="country" i],[aria-label*="currency" i],[class*="country-selector" i],[class*="currency-selector" i],[class*="country-picker" i],[class*="localization" i]');
  // Site-wide header, menu and footer text, so "is it on the page?" searches can leave it out.
  const CH = 'header,nav,footer,[role=navigation],[role=contentinfo],[class*="footer" i],[id*="footer" i],[class*="megamenu" i],[class*="mega-menu" i],[class*="drawer" i],[class*="mobile-menu" i],[class*="menu-drawer" i],[id*="menu" i],[aria-label*="menu" i]';
  const chH1 = document.querySelector("h1");
  const isChrome = (e) => e !== document.body && e !== document.documentElement && !(chH1 && e.contains(chH1)); // a body class like "drawer-open" is not site chrome
  const chrome = [...document.querySelectorAll(CH)].filter((e) => isChrome(e) && !(e.parentElement && e.parentElement !== document.body && e.parentElement.closest(CH) && isChrome(e.parentElement.closest(CH)))).map((e) => e.innerText || "").join("\n").slice(0, 20000);
  return { before, chrome, fold: fold.join("\n"),
    ui: { text_checked: checked, low_contrast: lowContrast, low_contrast_examples: lowEx, small_text: small, small_text_examples: smallEx, min_font_px: minFont === 99 ? null : minFont,
      tap_targets: taps.length, small_tap_targets: smallTaps.length, small_tap_examples: smallTaps.slice(0, 5).map((e) => (e.innerText || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 40)),
      cta_found: !!atc, cta_text: atc ? (atc.innerText || atc.value || "").trim().slice(0, 40) : null, cta_above_fold: ar ? ar.top < foldH && ar.bottom > 0 : null, cta_height_px: ar ? Math.round(ar.height) : null,
      price_above_fold: price, page_height_px: document.documentElement.scrollHeight, sideways_scroll: document.documentElement.scrollWidth > innerWidth + 4,
      images_above_fold: [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return vis(i) && r.top < foldH && r.width > 120; }).length,
      cta_contrast: ctaContrast, cta_text_contrast: ctaTextContrast, cta_measured: pcta ? (pcta.innerText || pcta.value || "").trim().slice(0, 40) : null, cta_row: row.length, tap_pairs_checked: tb.length, tight_tap_pairs: tight, tight_tap_examples: tightEx,
      icon_buttons: iconBtns.length, icon_buttons_unnamed: unnamed.length, icon_unnamed_examples: unnamed.slice(0, 4).map((e) => (typeof e.className === "string" ? e.className : "").trim().split(/\s+/)[0] || e.tagName.toLowerCase()),
      region_switcher: loc ? (loc.closest("header") ? "header" : loc.closest("footer") ? "footer" : "page") : null },
    facts: (() => {
      // Snapshot facts read by code (TrooGrowth Phase 1 spec, section 4): what is on the page, including icon-only buttons
      // that a model reading a screenshot can miss. "where" is first screen or below.
      const where = (e) => { const r = boxOf(e) || e.getBoundingClientRect(); return r.top < foldH ? "first screen" : "below the first screen"; };
      const sig = (e) => [e.getAttribute("aria-label"), e.getAttribute("title"), e.getAttribute("alt"), e.id, typeof e.className === "string" ? e.className : (e.className && e.className.baseVal) || "", e.getAttribute("data-testid"), e.getAttribute("href"), ...[...e.querySelectorAll("use")].map((u) => u.getAttribute("href") || u.getAttribute("xlink:href")), e.children.length < 4 ? (e.innerText || "").slice(0, 40) : ""].filter(Boolean).join(" ");
      const KINDS = { share: /share|copy link|send to/i, wishlist: /wishlist|favou?rite|add to wish|save for later/i, video: /\bvideo\b|play-?button|icon-?play|youtube|vimeo/i, zoom: /zoom|magnif/i, size_guide: /size ?(guide|chart)|find (my|your) size|ring size/i,
        chat: /live ?chat|chat with|whatsapp|intercom|freshchat|tawk|crisp|gorgias|zendesk|tidio|chat-?widget/i, notify_me: /notify me|back in stock|price drop/i, emi: /\bemi\b|no cost emi|pay in \d|installments?|snapmint|simpl\b|zestmoney|pay later/i, compare: /\bcompare\b/i };
      const els = [...document.querySelectorAll("a,button,[role=button],svg,img,video,iframe,label,span[class],div[class]")].slice(0, 6000).filter((e) => !e.closest('header,nav,footer,[aria-hidden="true"],[inert]') && vis(e) || e.matches("video,iframe") && vis(e));
      const elements = {};
      for (const [k, re] of Object.entries(KINDS)) { const e = els.find((x) => (k === "video" && x.matches("video,iframe[src*=youtube],iframe[src*=vimeo]")) || re.test(sig(x))); elements[k] = e ? { found: true, where: where(e), label: sig(e).replace(/\s+/g, " ").slice(0, 60) } : { found: false }; }
      const lines = [...new Set(leaves.filter((e) => !e.closest("header,nav,footer")).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()).filter((t) => t.length > 2 && t.length < 140))];
      const pick = (re, n) => lines.filter((t) => re.test(t)).slice(0, n);
      const offers = pick(/\d+\s?% ?off|save ₹?\d|buy (all )?\d|bundle|combo|get (it )?for ₹|extra ₹|coupon|use code|flat ₹?\d|free (gift|shipping|delivery)|buy \d+ get/i, 12);
      const ratingLine = lines.find((t) => /^\d\.\d{1,2}(\s?\/\s?5)?$/.test(t)); const countLine = lines.find((t) => /[\d,]+\s*(verified )?(ratings|reviews)/i.test(t));
      return { elements, offers, badges: pick(/return|exchange|warranty|plating|certif|authentic|genuine|hallmark|secure|cash on delivery|\bcod\b|free (shipping|delivery)/i, 12),
        rating: ratingLine || null, review_count: countLine || null, shipping_text: pick(/deliver|shipping|dispatch/i, 4), returns_text: pick(/return|refund|exchange/i, 4) };
    })() };
};
// The rendered DOM's product data (after JavaScript ran): JSON-LD, meta tags, H1, visible prices, product images and
// third-party scripts (to spot review apps). Lets the audit read stores whose fetched HTML is an empty shell.
export const DOMREAD = () => {
  const meta = (p) => { const m = document.querySelector(`meta[property="${p}"],meta[name="${p}"]`); return m ? m.content : null; };
  const priceRe = /(₹|Rs\.?|INR|\$|€|£|AED)\s?[\d,]+(\.\d{1,2})?/;
  const prices = [...document.querySelectorAll("body *")].filter((e) => e.children.length === 0 && !e.closest("header,nav,footer") && priceRe.test(e.textContent || "") && (e.textContent || "").trim().length < 40)
    .map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim(), top: Math.round(r.top + scrollY), w: r.width, strike: /line-through/.test(getComputedStyle(e).textDecorationLine) || !!e.closest("s,del,strike") }; })
    .filter((x) => x.w > 0).sort((a, b) => a.top - b.top).slice(0, 8);
  return { ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((x) => x.textContent || "").filter((t) => t.length > 10).slice(0, 12),
    og: { type: meta("og:type"), title: meta("og:title"), image: meta("og:image"), price: meta("product:price:amount") || meta("og:price:amount"), currency: meta("product:price:currency") || meta("og:price:currency"), site: meta("og:site_name") },
    title: document.title, h1: ([...document.querySelectorAll("h1")].map((h) => (h.innerText || "").trim()).find((t) => t.length > 2) || null), canonical: (document.querySelector("link[rel=canonical]") || {}).href || null,
    prices, images: [...document.images].filter((i) => i.naturalWidth >= 300 || i.getBoundingClientRect().width >= 200).map((i) => i.currentSrc || i.src).filter(Boolean).slice(0, 15),
    scripts: [...document.querySelectorAll("script[src],iframe[src],link[href]")].map((x) => x.src || x.href).filter((u) => /review|judge|loox|yotpo|stamped|okendo|junip|trustpilot|bazaarvoice|reviews\.io/i.test(u)).slice(0, 30),
    lang: document.documentElement.lang || null,
    crumbs: (() => { const b = document.querySelector('[aria-label*="breadcrumb" i],[class*="breadcrumb" i],[id*="breadcrumb" i]'); return b ? (b.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300) : null; })(),
    category_meta: (document.querySelector('meta[property="product:category"],meta[name="product:category"],meta[name="google_product_category"]') || {}).content || null };
};
export const STICKY = () => [...document.querySelectorAll("button,input[type=submit],a,[role=button]")].some((e) => {
  const r = e.getBoundingClientRect(); if (!(r.width > 0 && r.top >= 0 && r.bottom <= innerHeight)) return false;
  if (!/add to (cart|bag|basket)|buy (it )?now|order now/i.test((e.innerText || e.value || "").trim())) return false;
  for (let x = e; x; x = x.parentElement) { const p = getComputedStyle(x).position; if (p === "fixed" || p === "sticky") return true; } return false; });

// Reviews shown on the page itself (any review app or a custom one): text and stars of each review block, plus the
// total the page claims. Used when no review app's own data could be read. Run after scrolling, so lazy widgets load.
export const REVIEWS = () => {
  const SEL = ['[itemprop="reviewBody"]', ".jdgm-rev__body", ".yotpo-review-content", ".content-review", "[class*='okeReviews-review-main' i]", "[class*='okeReviews-reviewContent' i]", ".bv-content-summary-body-text", ".stamped-review-body", ".spr-review-content-body",
    "[class*='review-body' i]", "[class*='review__body' i]", "[class*='reviewbody' i]", "[class*='review-content' i]", "[class*='review_content' i]", "[class*='review-text' i]", "[class*='review_text' i]", "[class*='ReviewText']", "[class*='review-description' i]", "[class*='comment-text' i]"].join(",");
  const txt = (e) => (e.innerText || "").replace(/\s+/g, " ").trim();
  const seen = new Set(), out = [];
  for (const e of document.querySelectorAll(SEL)) {
    { let skip = false; for (let x = e; x && x !== document.body; x = x.parentElement) if (x.matches("header,nav,footer,form,label,textarea,[role=dialog],[class*='modal' i],[class*='write' i],[class*='form' i]")) { skip = true; break; } if (skip) continue; } // write-a-review forms, pop-ups (never via a <body> class)
    if ([...e.querySelectorAll(SEL)].length) continue; // innermost block only
    const t = txt(e); if (t.length < 15 || t.length > 1500 || seen.has(t) || /\(required\)|write a review|be the first to review|no reviews yet/i.test(t)) continue; seen.add(t);
    // stars: an aria-label / title like "4 out of 5", a data-score, or the count of filled star icons in the review card
    const card = e.closest('[itemprop="review"],[class*="review" i]:not([class*="review-body" i]):not([class*="review-content" i])') || e.parentElement;
    let stars = null;
    const lab = card && [...card.querySelectorAll("[aria-label],[title],[data-score],[data-rating],[itemprop='ratingValue']")].map((x) => x.getAttribute("aria-label") || x.getAttribute("title") || x.getAttribute("data-score") || x.getAttribute("data-rating") || x.getAttribute("content") || x.textContent).find((v) => /^\s*[1-5](\.\d)?\s*(\/\s*5|out of 5|stars?)?\s*$|rated\s*[1-5]|[1-5](\.\d)? out of 5/i.test(String(v || "")));
    if (lab) stars = Number(String(lab).match(/[1-5](\.\d)?/)[0]);
    out.push({ text: t.slice(0, 600), stars });
    if (out.length >= 60) break;
  }
  // Fallback for review widgets with no "review" in their class names (Tailwind or custom builds such as Kapiva and
  // Snitch): find a heading that says reviews, then the largest group of 3+ look-alike sibling cards below it that carry
  // a star or a date. The card text minus names, dates, star digits and buttons is the review.
  if (out.length < 3) {
    const DATE = /\b(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{4}|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2},? \d{4}|\d+ (days?|weeks?|months?|years?) ago)\b/i;
    const STAR = /^\s*[1-5](\.\d)?\s*(\/\s*5|★|stars?)?\s*$|★/;
    const heads = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,span,div,button,a")].filter((e) => e.children.length <= 2 && /^\s*(verified |customer |product |all )?(reviews?|ratings? (&|and) reviews|reviews? (&|and) ratings)\s*(\(\d[\d,]*\))?\s*$/i.test(e.innerText || "") && !e.closest("header,nav,footer,form,[role=dialog]"));
    let best = [];
    for (const h of heads) {
      let box = h.parentElement;
      for (let up = 0; up < 6 && box && best.length < 3; up++, box = box.parentElement) {
        const groups = new Map();
        for (const e of box.querySelectorAll("*")) { const par = e.parentElement; if (!par || e.closest("form,[role=dialog]")) continue; const t = txt(e); if (t.length < 15 || t.length > 1500) continue;
          const lines = (e.innerText || "").split("\n").map((x) => x.trim()).filter(Boolean); if (!lines.some((l) => DATE.test(l) || STAR.test(l))) continue;
          if (/(₹|rs\.?|\$|£|€)\s?\d|add to (cart|bag)|\+\s?\d+ more\b/i.test(t)) continue; // product cards (HUFT's "similar jackets" rail), not reviews
          const k = par; (groups.get(k) || groups.set(k, []).get(k)).push(e); }
        for (const g of groups.values()) { const same = g.filter((e) => e.tagName === g[0].tagName); if (same.length >= 3 && same.length > best.length) best = same; }
      }
      if (best.length >= 3) break;
    }
    for (const c of best.slice(0, 60)) {
      const lines = (c.innerText || "").split("\n").map((x) => x.trim()).filter(Boolean);
      const st = lines.find((l) => /^[1-5](\.\d)?\s*(\/\s*5|★)?$/.test(l)) || (c.querySelector("[aria-label*='star' i],[aria-label*='rated' i]") || {}).ariaLabel;
      // The reviewer's name is the first short line of the card (before any date or star); a one-word review such as
      // "Good" later in the card is kept.
      const nameLike = (l) => l.length < 28 && !/[.!?,:]/.test(l) && l.split(/\s+/).length <= 3;
      const firstMark = lines.findIndex((l) => DATE.test(l) || STAR.test(l));
      const body = lines.filter((l, i) => !DATE.test(l) && !STAR.test(l) && !/^(verified( buyer| user| purchase| customer)?|helpful|report|reply|read more|show more|\d+)$/i.test(l) && !(i < Math.max(1, firstMark) && nameLike(l)));
      const t = body.join(". ").replace(/\s+/g, " ").trim(); if (t.length < 4 || seen.has(t)) continue; seen.add(t);
      out.push({ text: t.slice(0, 600), stars: st ? Number(String(st).match(/[1-5](\.\d)?/)[0]) : null });
    }
  }
  // Total the page claims: "1,234 reviews" in the text, else the first star widget with a bare "(24,744)" count.
  let total = (document.body.innerText.match(/([\d,]+)\s*(verified )?(reviews|ratings)\b/i) || [])[1];
  if (!total) for (const e of document.querySelectorAll("[class*='review' i],[class*='rating' i]")) { if (e.closest("header,nav,footer")) continue; const m = txt(e).match(/^\(?([\d,]{1,9})\)?$/); if (m) { total = m[1]; break; } }
  return { reviews: out, total: total ? Number(total.replace(/,/g, "")) || null : null };
};

// Coverage R4a (30 Nov): what the Tab key reached and whether the focus shows. Run once per Tab press.
export const FOCUSINFO = () => { let e = document.activeElement; if (!e || e === document.body || e === document.documentElement) return null;
  // Follow focus into components (shadow DOM); a frame is reported as such (Tab moves inside it, the outer element stays).
  for (let k = 0; k < 5 && e.shadowRoot && e.shadowRoot.activeElement; k++) e = e.shadowRoot.activeElement;
  if (e.tagName === "IFRAME") return { key: "IFRAME|" + (e.src || "").slice(0, 60), vis: true, ind: true, atc: false, frame: true };
  const r = e.getBoundingClientRect(), s = getComputedStyle(e), t = (e.innerText || e.value || e.getAttribute("aria-label") || "").trim();
  const ind = (s.outlineStyle !== "none" && (parseFloat(s.outlineWidth) || 0) > 0) || (s.boxShadow && s.boxShadow !== "none");
  // Each element gets its own number the first time it has focus: carousel slides share a label and a spot (Giva's 6
  // gallery buttons), so only a repeat of the same element means the focus is stuck.
  if (!e.dataset.trooTab) e.dataset.trooTab = String((window.__trooTabN = (window.__trooTabN || 0) + 1));
  return { key: `${e.dataset.trooTab}|${e.tagName}|${t.slice(0, 30)}`, vis: r.width > 0 && r.height > 0, ind: !!ind, atc: /add to (cart|bag|basket)|buy (it )?now/i.test(t) }; };
// Coverage R3 (30 Nov): installed before the page loads. Records pop-ups that cover 30%+ of the screen (when, how big,
// what they say), notification-permission requests and back-button traps, before the reader closes anything. Cheap: it
// looks at three points on the screen every 0.7 s instead of scanning the whole page.
export const POPWATCH = () => { try { if (window.top !== window) return; const t0 = Date.now(), P = (window.__trooPop = { overlays: [], notif: [], traps: 0, t0 }), sec = () => Math.round((Date.now() - t0) / 1000);
  try { if (window.Notification && Notification.requestPermission) { const o = Notification.requestPermission.bind(Notification); Notification.requestPermission = function () { P.notif.push(sec()); return o.apply(Notification, arguments); }; } } catch (e) {}
  try { if (window.PushManager && PushManager.prototype.subscribe) { const o = PushManager.prototype.subscribe; PushManager.prototype.subscribe = function () { P.notif.push(sec()); return o.apply(this, arguments); }; } } catch (e) {}
  try { const ps = history.pushState.bind(history); history.pushState = function (st, ti, u) { try { if (sec() < 15 && (!u || new URL(u, location.href).href.split("#")[0] === location.href.split("#")[0])) P.traps++; } catch (e) {} return ps(st, ti, u); }; } catch (e) {}
  const seen = new WeakSet();
  // The reader sets P.stopped before it taps or presses anything, so overlays it opens itself aren't counted.
  const look = () => { if (P.stopped) return; try { const vw = innerWidth, vh = innerHeight; for (const [x, y] of [[vw / 2, vh / 2], [vw / 2, vh * 0.3], [vw / 2, vh * 0.75]]) { let e = document.elementFromPoint(x, y);
    for (; e && e !== document.body && e !== document.documentElement; e = e.parentElement) { const s = getComputedStyle(e); if (s.position !== "fixed" && !e.matches("[role=dialog],[aria-modal=true],dialog[open]")) continue;
      const r = e.getBoundingClientRect(), cov = (Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))) / (vw * vh); if (cov < 0.3 || seen.has(e)) break;
      seen.add(e); if (P.overlays.length < 10) P.overlays.push({ s: sec(), cover: Math.round(cov * 100), text: (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160), lock: getComputedStyle(document.body).overflow === "hidden" || getComputedStyle(document.documentElement).overflow === "hidden" }); break; } } } catch (e) {} };
  const iv = setInterval(look, 700); setTimeout(() => clearInterval(iv), 240000); } catch (e) {} };

// Coverage C1 (30 Nov): the buy button's contrast measured again at the end of the read, once the page has settled
// (Giva's button is pale while it loads: 2.8:1 at first, 4.9:1 when ready). Self-contained, like MEASURE.
export const CTAMEASURE = () => {
  const rgb = (c) => { const m = String(c || "").match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(",").map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratioOf = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  const bgOf = (e) => { for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.backgroundImage && s.backgroundImage !== "none") return null; const c = rgb(s.backgroundColor); if (c && c.a > 0.9) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
  const gradOf = (bgi) => { const cs = String(bgi || "").match(/rgba?\([^)]+\)/g); if (!cs) return null; const v = cs.map(rgb).filter((c) => c && c.a > 0.9); if (!v.length) return null; return { r: v.reduce((t, c) => t + c.r, 0) / v.length, g: v.reduce((t, c) => t + c.g, 0) / v.length, b: v.reduce((t, c) => t + c.b, 0) / v.length, a: 1 }; };
  const fillColor = (e) => { const r = e.getBoundingClientRect(), area = Math.max(1, r.width * r.height);
    for (const k of e.querySelectorAll("*")) { const ks = getComputedStyle(k), c = rgb(ks.backgroundColor), q = k.getBoundingClientRect(); if (q.width * q.height < area * 0.85) continue; if (c && c.a > 0.9) return c; const g = gradOf(ks.backgroundImage); if (g) return g; }
    const s = getComputedStyle(e), own = rgb(s.backgroundColor); if (own && own.a > 0.9) return own; const g = gradOf(s.backgroundImage); if (g) return g;
    for (const ps of ["::before", "::after"]) { const c = rgb(getComputedStyle(e, ps).backgroundColor); if (c && c.a > 0.9) return c; } return null; };
  const atcs = [...document.querySelectorAll("button,input[type=submit],a,[role=button]")].filter((e) => /add to (cart|bag|basket)|buy (it )?now|order now/i.test((e.innerText || e.value || e.getAttribute("aria-label") || "").trim()) && !e.closest('[aria-hidden="true"],[inert]') && getComputedStyle(e).visibility !== "hidden" && !e.disabled && e.getAttribute("aria-disabled") !== "true")
    .map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth).sort((a, b) => (a[1].top + scrollY) - (b[1].top + scrollY));
  if (!atcs.length) return null;
  // Primary = the largest buy buttons (product cards' "Add to Cart" are smaller than the buy box's), then the most filled.
  const areaOf = (r) => r.width * r.height, big = Math.max(...atcs.map(([, r]) => areaOf(r))), row = atcs.filter(([, r]) => areaOf(r) >= big * 0.8).map(([e]) => e);
  const fillOf = (e) => { const f = fillColor(e), b = e.parentElement ? bgOf(e.parentElement) : null; return f && b ? ratioOf(f, b) : 1; };
  const atc = row.length > 1 ? row.slice().sort((a, b) => fillOf(b) - fillOf(a))[0] : row[0], s = getComputedStyle(atc), own = fillColor(atc), behind = atc.parentElement ? bgOf(atc.parentElement) : { r: 255, g: 255, b: 255, a: 1 }, border = parseFloat(s.borderTopWidth) >= 1 ? rgb(s.borderTopColor) : null;
  if (!behind) return null;
  const c = []; if (own) c.push(ratioOf(own, behind)); if (border && border.a > 0.5) c.push(ratioOf(border, behind)); if (!c.length) return null;
  const fg = rgb(s.color), base = own || behind;
  return { cta_contrast: Math.round(Math.max(...c) * 10) / 10, cta_text_contrast: fg && base ? Math.round(ratioOf(fg, base) * 10) / 10 : null, cta_measured: (atc.innerText || atc.value || "").trim().slice(0, 40), cta_row: row.length };
};

// Pop-ups a shopper closes before reading (8 Dec, Neeraj: "page khulte hi ya beech mein popup aaye to use band karo, taaki
// read, screens aur scans asli page dikhayein"). A layer counts when it is fixed (or a dialog) and covers 30% or more of
// the phone screen at the middle, upper or lower point: newsletter and offer pop-ups, spin wheels, bottom sheets, menus
// left open after a tap. Sticky buy bars, chat bubbles and headers are smaller and are left alone. A layer that holds the
// product's own buy form (the first one on the page) or its title is never touched; a quick-add pop-up for another
// product holds a buy form too and is closed (Andamen, 8 Dec). First its own close button is pressed (close, x, no thanks, maybe
// later); if it is still there half a second later it is hidden, with its dimmed backdrop, and page scrolling unlocked.
// Pop-ups seen before the reader starts tapping are still recorded for the pop-up checks (window.__trooPop) first.
// Country / region pop-ups are GEO_HIDE's job (their buttons send the reader to another store), so they are not clicked.
export const LAYERS = () => {
  const vw = innerWidth, vh = innerHeight, cov = (r) => (Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))) / (vw * vh);
  const out = new Set();
  for (const [x, y] of [[vw / 2, vh / 2], [vw / 2, vh * 0.3], [vw / 2, vh * 0.75], [vw * 0.2, vh / 2], [vw * 0.8, vh / 2]]) {
    for (let e = document.elementFromPoint(x, y); e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e); if (s.position !== "fixed" && !e.matches("[role=dialog],[aria-modal=true],dialog[open]")) continue;
      if (cov(e.getBoundingClientRect()) < 0.3) continue;
      if (e.closest("[data-troo-geo]") || (e.querySelector("h1") || e.contains(document.querySelector('form[action*="/cart/add"]'))) || e.getBoundingClientRect().height > vh * 1.6 || (e.innerText || "").length > 3000) break;
      out.add(e); break;
    }
  }
  return [...out].filter((e, _, a) => !a.some((o) => o !== e && o.contains(e))).length;
};
export const DISMISS = async (record) => {
  const vw = innerWidth, vh = innerHeight, P = window.__trooPop, res = { clicked: 0, hidden: 0, texts: [] };
  const cov = (r) => (Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))) / (vw * vh);
  const txt = (e) => (e.innerText || "").replace(/\s+/g, " ").trim();
  const layers = () => { const out = new Set();
    for (const [x, y] of [[vw / 2, vh / 2], [vw / 2, vh * 0.3], [vw / 2, vh * 0.75], [vw * 0.2, vh / 2], [vw * 0.8, vh / 2]]) {
      for (let e = document.elementFromPoint(x, y); e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
        const s = getComputedStyle(e); if (s.position !== "fixed" && !e.matches("[role=dialog],[aria-modal=true],dialog[open]")) continue;
        if (cov(e.getBoundingClientRect()) < 0.3) continue;
        if (e.closest("[data-troo-geo]") || (e.querySelector("h1") || e.contains(document.querySelector('form[action*="/cart/add"]'))) || e.getBoundingClientRect().height > vh * 1.6 || (e.innerText || "").length > 3000) break;
        out.add(e); break;
      }
    }
    return [...out].filter((e, _, a) => !a.some((o) => o !== e && o.contains(e))); }; // the outer layer only (wrapper, not its box)
  const first = layers(); if (!first.length) return res;
  const lock = () => ["overflow", "overflowY"].some((k) => getComputedStyle(document.body)[k] === "hidden" || getComputedStyle(document.documentElement)[k] === "hidden");
  for (const L of first) {
    const t = txt(L).slice(0, 160); res.texts.push(t.slice(0, 80));
    if (record && P && !P.stopped && !P.overlays.some((o) => o.text === t) && P.overlays.length < 10) P.overlays.push({ s: Math.round((Date.now() - P.t0) / 1000), cover: Math.round(cov(L.getBoundingClientRect()) * 100), text: t, lock: lock() });
    if (/\b(country|region)\b/i.test(t)) continue;
    const CLOSE = /^\s*(×|✕|✖|╳|x|close|close (this|popup|pop-up|dialog|window)|no,? thanks?\.?|no thank you|maybe later|not now|skip|dismiss|later|i'?ll pass|continue (shopping|browsing)|go back)\s*!?\s*$/i;
    const cands = [...L.querySelectorAll('[aria-label*="close" i],[aria-label*="dismiss" i],[title*="close" i],[data-dismiss],[data-bs-dismiss],[class*="close" i],[id*="close" i],button,[role=button],a,span')]
      .filter((e) => { const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false; if (e.matches("a[href]") && !/^(#|javascript)/i.test(e.getAttribute("href") || "")) return false;
        const label = `${e.getAttribute("aria-label") || ""} ${e.getAttribute("title") || ""}`;
        return /close|dismiss/i.test(label) || e.matches("[data-dismiss],[data-bs-dismiss]") || (/close/i.test(`${e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className} ${e.id}`) && txt(e).length < 20) || CLOSE.test(txt(e)); });
    const c = cands.find((e) => e.matches('[aria-label*="close" i],[aria-label*="dismiss" i],[data-dismiss],[data-bs-dismiss]')) || cands[0];
    if (c) { try { c.click(); res.clicked++; } catch (e) { /* hidden below */ } }
  }
  await new Promise((r) => setTimeout(r, 500));
  const left = layers();
  for (const L of left) { L.setAttribute("data-troo-hidden", "1"); L.style.setProperty("display", "none", "important"); res.hidden++; }
  if (res.clicked || res.hidden) {
    for (const e of document.querySelectorAll("body *")) { const s = getComputedStyle(e); if (s.position !== "fixed" || s.display === "none") continue; const r = e.getBoundingClientRect();
      if (r.width >= vw * 0.9 && r.height >= vh * 0.9 && !txt(e) && !e.querySelector("img,video,iframe,canvas")) { e.setAttribute("data-troo-hidden", "1"); e.style.setProperty("display", "none", "important"); } }
    for (const e of [document.documentElement, document.body]) { const s = getComputedStyle(e);
      if (s.overflow === "hidden" || s.overflowY === "hidden") e.style.setProperty("overflow", "auto", "important");
      if (e === document.body && s.position === "fixed") { e.style.setProperty("position", "static", "important"); e.style.setProperty("top", "auto", "important"); } }
  }
  return res;
};
