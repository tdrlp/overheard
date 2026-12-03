// Content script for Google search result pages.
// 1. Finds Reddit results and either highlights them in place or gathers them
//    into a "Reddit results" section at the top of the results column.
// 2. For searches that suit Reddit, fetches Google's results for the same query
//    plus "reddit" and adds the Reddit posts the page didn't already show, as
//    "More from Reddit": a sticky side panel right of the results on wide
//    windows, or at the top of the results otherwise. The user's own query and
//    results are left as they are.
// 3. Marks the Reddit sources Google's AI Overview cites.
//
// Google's class names are obfuscated and change often, so detection leans on
// structure and visible text (the "Reddit · r/sub" site label, cite text,
// linked titles) rather than class names. Result links are often opaque
// /goto?url=... redirects, so the href alone can't be trusted to reveal the domain.
//
// Placement deliberately ignores ads and the AI Overview: both come and go (ad
// blockers, A/B tests). The section is anchored to the top of #center_col, which
// exists on every results page, so Reddit is always the first block of results.

(() => {
  "use strict";

  const DEFAULTS = {
    mode: "highlight", // "off" | "highlight" | "section"
    aboveAI: false, // section mode: also go above an AI Overview that sits higher up
    fetchMore: "smart", // "off" | "smart" | "always": add "More from Reddit"
    redditTab: true, // a "Reddit" tab next to Google's All / Images / News
  };

  // A result's title: a heading that is (or sits inside) a link. AI answers'
  // headings ("AI Mode replied:") aren't links, so they never count as titles.
  const TITLE = 'a[href] h3, h3 a[href], a[href] [role="heading"], [role="heading"] a[href]';
  // Case-sensitive on purpose: Google writes the site name as "Reddit", while a
  // lowercase "reddit" is the query word (e.g. "Missing: reddit | Show results with: reddit").
  const REDDIT_LABEL = /^Reddit(\s*[·›•|-]\s*r\/[\w.-]+)?$/;
  // Places a "Reddit" word can appear that say nothing about the result's site.
  const NOT_A_LABEL = 's, del, strike, a[href^="/search"], a[href*="google."][href*="/search"]';
  const SCAN_ROOTS = "#rso, #botstuff";

  const MORE_MAX = 5;
  const MORE_CACHE_PREFIX = "rsg-more:";
  const COOLDOWN_KEY = "rsg-more-cooldown";
  const COOLDOWN_MS = 30 * 60 * 1000;

  const params = new URLSearchParams(location.search);
  const query = (params.get("q") || "").trim();
  const udm = params.get("udm");
  // Only the main "All"/"Web" tabs. Images, news, shopping, AI Mode etc. are skipped.
  if (!query || params.get("tbm") || (udm && udm !== "14")) return;
  // The "Reddit" tab's own searches: every result is Reddit, so nothing is
  // highlighted, grouped or fetched; only the tab (shown as selected) remains.
  const REDDIT_SITE = /(^|\s)site:(www\.)?reddit\.com(\/\S*)?(?=\s|$)/i;
  const redditOnly = REDDIT_SITE.test(query);

  let settings = { ...DEFAULTS };
  const hasChrome = typeof chrome !== "undefined" && !!chrome.storage;

  function normalize(s) {
    const out = { ...DEFAULTS, ...s };
    if (out.mode === "top") out.mode = "section"; // v0.1 setting name
    return out;
  }

  // ---------- Reddit result detection (works on the page or a fetched document) ----------

  function isRedditHost(href) {
    try {
      const h = new URL(href, location.href).hostname;
      return h === "reddit.com" || h.endsWith(".reddit.com") || h === "redd.it";
    } catch {
      return false;
    }
  }

  function redditSignals(root) {
    const out = [];
    root.querySelectorAll("a[href]").forEach((a) => {
      if (isRedditHost(a.getAttribute("href"))) out.push(a);
    });
    root.querySelectorAll("cite").forEach((c) => {
      if (/(^|\/\/|\s)(www\.|old\.)?reddit\.com/i.test(c.textContent)) out.push(c);
    });
    root.querySelectorAll("span, div").forEach((el) => {
      if (
        el.childElementCount === 0 &&
        REDDIT_LABEL.test(el.textContent.trim()) &&
        !el.closest(NOT_A_LABEL)
      ) {
        out.push(el);
      }
    });
    return out;
  }

  // The result's address line ("https://pmc.ncbi.nlm.nih.gov › articles") names
  // its site. If that's another site, the result isn't Reddit, whatever else it
  // mentions. Reddit results show either a reddit.com address or no address at
  // all ("30+ comments · 1 year ago").
  function showsOtherSite(unit) {
    const cite = unit.querySelector("cite");
    // Needs an alphabetic TLD, so counts like "1.2K+ followers" aren't read as a domain.
    const m = cite?.textContent
      .trim()
      .match(/^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[\s/›:])/i);
    if (!m) return false;
    const h = m[1].toLowerCase();
    return !(h === "reddit.com" || h.endsWith(".reddit.com") || h === "redd.it");
  }

  // From a signal element, climb to the first ancestor containing a `sel` title,
  // then on to the largest ancestor that still holds exactly one. That is the
  // result "card"; it stops before grouped blocks (e.g. "Discussions and forums")
  // that hold several results.
  function climb(signal, sel) {
    let el = signal;
    while (el && !el.querySelector(sel)) {
      if (el.matches?.(SCAN_ROOTS)) return null;
      el = el.parentElement;
    }
    if (!el || el.matches(SCAN_ROOTS)) return null;
    while (
      el.parentElement &&
      !el.parentElement.matches(SCAN_ROOTS) &&
      el.parentElement.querySelectorAll(sel).length === 1
    ) {
      el = el.parentElement;
    }
    return el;
  }

  // A result card has exactly one linked title: an <h3> in regular results, a
  // div[role=heading] in forum results ("Discussions and forums"). Unlinked
  // headings ("Top answer", the "Reddit" source line, summary headings) don't
  // count, so they can't split a card into several units (two pills per card).
  // A signal whose nearest linked title is a group of several results, such as
  // a "Reddit" citation chip in a summary block, isn't a result.
  function resultUnit(sig) {
    const u = climb(sig, TITLE);
    return u && u.querySelectorAll(TITLE).length === 1 ? u : null;
  }

  // Safety net: if two units still nest, keep the outer card when it wraps just
  // that one result; if it wraps several, it's a group, so keep the inner ones.
  function dropNested(units) {
    const inner = (o) => units.filter((i) => i !== o && o.contains(i));
    const isCard = (o) => inner(o).length <= 1 && o.querySelectorAll(TITLE).length <= 1;
    return units.filter((u) => {
      if (inner(u).length && !isCard(u)) return false;
      return !units.some((o) => o !== u && o.contains(u) && isCard(o));
    });
  }

  // Google's AI Overview / AI Mode answers cite Reddit and can render inside the
  // results list (Google A/B tests this). They're Google's content, not a Reddit
  // result, so signals inside them are ignored.
  //
  // They're found by their heading, in the languages below (read off Google's
  // pages with hl=<language>), and by the data-aioc attribute Google puts on the
  // AI Overview, which doesn't depend on the language.
  const AI_OVERVIEW_NAMES = [
    "AI Overview", // en
    "Aperçu généré par l'IA", // fr
    "Übersicht mit KI", // de
    "Vista creada con IA", // es
    "Visão geral criada por IA", // pt-BR
    "Overview dell'AI", // it
    "AI-overzicht", // nl
    "AI による概要", // ja
    "AI 개요", // ko
    "Przegląd od AI", // pl
    "Ringkasan AI", // id
    "AI Bakışı", // tr
    "AI जवाब", // hi
  ];
  const AI_MODE_NAMES = [
    "AI Mode", // en, it
    "Mode IA", // fr
    "KI-Modus", // de
    "Modo IA", // es, pt-BR
    "AI-modus", // nl
    "AI モード", // ja
    "AI 모드", // ko
    "Tryb AI", // pl
    "Mode AI", // id
    "AI Modu", // tr
    "एआई मोड", // hi
  ];
  const AI_OVERVIEW_ATTR = "[data-aioc]";
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const AI_OVERVIEW_LABEL = new RegExp(`^(?:${AI_OVERVIEW_NAMES.map(escapeRe).join("|")})$`);
  // "AI Mode" alone or followed by more words ("AI Mode replied: …").
  const AI_MODE_LABEL = new RegExp(`^(?:${AI_MODE_NAMES.map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, "u");
  // Google writes some of these with non-breaking hyphens and spaces ("KI‑Modus").
  const plainText = (n) =>
    n.textContent
      .replace(/[‐‑]/g, "-")
      .replace(/\s+/g, " ")
      .trim();

  const PAGE_LEVEL = `${SCAN_ROOTS}, #center_col, #rcnt, #cnt, main, body`;

  function aiCard(label) {
    let card = label;
    while (
      card.parentElement &&
      !card.parentElement.matches(PAGE_LEVEL) &&
      card.textContent.trim().length < 400
    ) {
      card = card.parentElement;
    }
    return card;
  }

  // AI answer headings. `which` picks "overview", "mode" or both.
  function aiLabels(doc, which = "both") {
    return [...doc.querySelectorAll("h1, h2, h3, strong, span, div")].filter((n) => {
      if (n.childElementCount !== 0) return false;
      const t = plainText(n);
      const match =
        (which !== "mode" && AI_OVERVIEW_LABEL.test(t)) || (which !== "overview" && AI_MODE_LABEL.test(t));
      // Not the "AI Mode" tab in the search navigation bar, or our own blocks.
      return match && !n.closest('a[href], [role="navigation"], .rsg-section, .rsg-rail, .rsg-tab');
    });
  }

  function aiBlocks(doc) {
    return [...aiLabels(doc).map(aiCard), ...doc.querySelectorAll(AI_OVERVIEW_ATTR)]
      // An AI answer never wraps the results list; if the climb got that far,
      // the label wasn't an AI answer, so ignore it rather than hide every result.
      .filter((card) => !card.matches(PAGE_LEVEL) && !card.querySelector(PAGE_LEVEL));
  }

  function findRedditUnits(doc = document) {
    const units = new Set();
    const ai = aiBlocks(doc);
    const inAI = (el) => ai.some((b) => b.contains(el) || el.contains(b));
    doc.querySelectorAll(SCAN_ROOTS).forEach((root) => {
      redditSignals(root).forEach((sig) => {
        if (inAI(sig)) return;
        const u = resultUnit(sig);
        if (u && !inAI(u) && !showsOtherSite(u)) units.add(u);
      });
    });
    // Document order, so the section keeps Google's ranking among Reddit results.
    return dropNested([...units]).sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    );
  }

  function titleText(unit) {
    const t = unit.querySelector(TITLE);
    const heading = t?.matches("h3, [role='heading']") ? t : t?.closest("h3, [role='heading']");
    return (heading || t)?.textContent.trim() || "";
  }

  // ---------- Highlight mode ----------

  function applyHighlight(units) {
    units.forEach((u) => u.classList.add("rsg-hit"));
  }

  function clearHighlight() {
    document.querySelectorAll(".rsg-hit").forEach((u) => u.classList.remove("rsg-hit"));
  }

  // ---------- Reddit sources inside Google's AI Overview ----------

  // How the Overview labels a Reddit source: "Reddit · r/buildapc" on the inline
  // citation chips, "<post title> - Reddit" on the cards in its source list.
  const AI_SOURCE = /^Reddit\b|[-–—·|]\s*Reddit$/;

  // The whole AI Overview, including its source list: climb from its heading
  // (or its data-aioc block) until the next step would take in the results
  // column or the page itself. ("AI Mode" labels are left out: one sits in the
  // header bar.)
  function aiRegions() {
    const regions = [...aiLabels(document, "overview"), ...document.querySelectorAll(AI_OVERVIEW_ATTR)]
      .map((n) => {
        let r = n;
        while (
          r.parentElement &&
          !r.parentElement.matches(PAGE_LEVEL) &&
          !r.parentElement.querySelector("#center_col, #rso, #rhs")
        ) {
          r = r.parentElement;
        }
        return r;
      })
      .filter((r) => !r.matches(PAGE_LEVEL));
    return [...new Set(regions)];
  }

  function isRedditSource(a) {
    const href = a.getAttribute("href") || "";
    if (/^\/search\b|google\.[a-z.]+\/search/.test(href)) return false; // links to more Google searches
    const label = (a.getAttribute("aria-label") || a.textContent).replace(/\s+/g, " ").trim();
    return AI_SOURCE.test(label) || isRedditHost(href);
  }

  // Marks each Reddit source in the AI answer. Nothing is moved; the Overview
  // keeps its own layout, and the mark is lighter than a result highlight.
  function markAISources() {
    const found = new Set();
    for (const region of aiRegions()) {
      for (const a of region.querySelectorAll("a[href]")) {
        if (!isRedditSource(a)) continue;
        // Google lays a transparent link over each card or chip; style what's under it.
        const target = getComputedStyle(a).position === "absolute" && a.parentElement ? a.parentElement : a;
        if (target.closest(".rsg-hit, .rsg-section, .rsg-rail") || target.querySelector(TITLE)) continue;
        found.add(target);
      }
    }
    clearAISources(found);
    found.forEach((t) => {
      t.classList.add("rsg-ai-src");
      if (getComputedStyle(t).position === "static") t.classList.add("rsg-ai-rel");
      // Cards in the source list get a bar; inline chips get a ring. Hidden
      // ones (a collapsed Overview) are sized once they're shown.
      const h = t.getBoundingClientRect().height;
      if (h) t.classList.toggle("rsg-ai-card", h >= 48);
    });
    showRedditShare();
  }

  // "2 of 8 sources are from Reddit", above the Overview's source list. The
  // shown list is the <ul> holding a marked source card. It can be a short
  // preview: Google also keeps the full list in the page, hidden, so count from
  // the biggest list in the Overview that holds all of the preview's links.
  // Every entry with a link counts as a source (Google's place cards have none).
  const shareLines = new Map(); // shown source list <ul> -> our line above it
  const linksOf = (n) => [...n.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));

  function fullSourceList(ul) {
    const region = aiRegions().find((r) => r.contains(ul));
    const mine = linksOf(ul);
    let best = ul;
    region?.querySelectorAll("ul").forEach((other) => {
      if (other.children.length <= best.children.length) return;
      const theirs = new Set(linksOf(other));
      if (mine.every((h) => theirs.has(h))) best = other;
    });
    return best;
  }

  function showRedditShare() {
    const lists = new Set(
      [...document.querySelectorAll(".rsg-ai-card")].map((c) => c.closest("li")?.parentElement).filter((u) => u?.tagName === "UL")
    );
    shareLines.forEach((line, ul) => {
      if (!lists.has(ul) || !ul.isConnected) {
        line.remove();
        shareLines.delete(ul);
      }
    });
    lists.forEach((ul) => {
      const sources = [...fullSourceList(ul).children].filter((li) => li.tagName === "LI" && li.querySelector("a[href]"));
      const reddit = sources.filter((li) => [...li.querySelectorAll("a[href]")].some(isRedditSource)).length;
      let line = shareLines.get(ul);
      if (!reddit || sources.length < 2) {
        line?.remove();
        shareLines.delete(ul);
        return;
      }
      if (!line) {
        line = el("div", "rsg-ai-share");
        line.append(el("span", "rsg-dot"), el("span", "rsg-ai-share-text"));
        shareLines.set(ul, line);
      }
      const verb = reddit === 1 ? "is" : "are";
      setText(line.lastChild, `${reddit} of ${sources.length} sources ${verb} from Reddit`);
      if (line.nextElementSibling !== ul) ul.before(line);
    });
  }

  function clearAISources(keep = new Set()) {
    document.querySelectorAll(".rsg-ai-src").forEach((n) => {
      if (!keep.has(n)) n.classList.remove("rsg-ai-src", "rsg-ai-card", "rsg-ai-rel");
    });
    if (!keep.size) showRedditShare();
  }

  // ---------- The section: moved results (section mode) + "More from Reddit" ----------

  const moved = new Map(); // unit -> placeholder comment at its original spot
  let section = null;
  let titleEl = null;
  let countEl = null;
  let noteEl = null;
  let list = null; // moved Google results
  let more = null; // "More from Reddit" block: in the side panel, or in the section
  let moreHead = null;
  let moreList = null;
  let moreItems = []; // fetched posts, kept so the list survives mode switches
  let rail = null; // side panel next to the results, for "More from Reddit"
  let railPanel = null;
  let railCount = null;

  // Matches Google's own side panel (#rhs): 76px right of the results, 372px wide.
  // On narrower windows it may shrink to RAIL_MIN_WIDTH with a RAIL_MIN_GAP gap.
  const RAIL_GAP = 76;
  const RAIL_WIDTH = 372;
  const RAIL_MIN_GAP = 40;
  const RAIL_MIN_WIDTH = 300;
  const RAIL_MIN_ROOM = 360; // px of results column left below Google's side panel

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Writing text, even the same text, is a DOM mutation, and mutations re-run
  // the script; only write when it changes, or the observer loops forever.
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function head(titleNode, countNode, noteNode) {
    const h = el("div", "rsg-section-head");
    const dot = el("span", "rsg-dot");
    dot.setAttribute("aria-hidden", "true");
    h.append(dot, titleNode, countNode, noteNode);
    return h;
  }

  function ensureSection() {
    if (section) return;
    section = el("section", "rsg-section");
    section.setAttribute("aria-label", "Reddit results");
    titleEl = el("span", "rsg-section-title");
    countEl = el("span", "rsg-section-count");
    noteEl = el("span", "rsg-section-note");
    list = el("div", "rsg-section-list");
    section.append(head(titleEl, countEl, noteEl), list);
  }

  function ensureMore() {
    if (more) return;
    more = el("div", "rsg-more");
    moreHead = el("div", "rsg-more-head", "More from Reddit");
    moreList = el("div", "rsg-more-list");
    more.append(moreHead, moreList);
  }

  function ensureRail() {
    if (rail) return;
    // The rail spans the results column's full height; the panel inside it is
    // sticky, so it follows the scroll until the results end.
    rail = el("div", "rsg-rail");
    railPanel = el("aside", "rsg-rail-panel");
    railPanel.setAttribute("aria-label", "More from Reddit");
    railCount = el("span", "rsg-section-count");
    railPanel.append(
      head(el("span", "rsg-section-title", "More from Reddit"), railCount, el("span", "rsg-section-note", "Found by Overheard"))
    );
    rail.append(railPanel);
  }

  // Where the side panel can go, or null to show "More from Reddit" in the
  // results column instead: the window is too narrow for a right column, or
  // Google's own side panel leaves too little room below it.
  function railPlacement() {
    const col = document.querySelector("#center_col");
    if (!col || getComputedStyle(col).position === "static") return null;
    const c = col.getBoundingClientRect();
    if (!c.height) return null;
    const room = document.documentElement.clientWidth - 8 - c.right; // space right of the results
    let left;
    let width;
    let top = 0;
    const rhs = document.querySelector("#rhs");
    const r = rhs?.getBoundingClientRect();
    if (r && r.width > 200 && r.height && r.left >= c.right - 1) {
      // Line up with Google's side panel and go below its content. #rhs
      // stretches to the column's height; its content can be much shorter.
      left = r.left - c.left;
      width = r.width;
      const bottoms = [...rhs.children].map((ch) => ch.getBoundingClientRect()).filter((b) => b.height).map((b) => b.bottom);
      const contentBottom = Math.max(r.top, ...bottoms);
      if (contentBottom > r.top) top = contentBottom - c.top + 24;
    } else if (room >= RAIL_GAP + RAIL_WIDTH) {
      left = c.width + RAIL_GAP;
      width = RAIL_WIDTH;
    } else if (room >= RAIL_MIN_GAP + RAIL_MIN_WIDTH) {
      left = c.width + RAIL_MIN_GAP;
      width = Math.min(RAIL_WIDTH, room - RAIL_MIN_GAP);
    } else {
      return null; // window too narrow for a right column
    }
    if (c.height - top < RAIL_MIN_ROOM) return null;
    return { col, left: Math.round(left), width: Math.round(width), top: Math.round(Math.max(0, top)) };
  }

  function setStyle(node, prop, value) {
    if (node.style.getPropertyValue(prop) !== value) node.style.setProperty(prop, value);
  }

  function renderRail(spot, count) {
    if (!spot) {
      rail?.remove();
      return;
    }
    ensureRail();
    if (more.parentElement !== railPanel) railPanel.append(more);
    moreHead.hidden = true;
    setText(railCount, String(count));
    setStyle(rail, "left", `${spot.left}px`);
    setStyle(rail, "width", `${spot.width}px`);
    setStyle(rail, "top", `${spot.top}px`);
    if (rail.parentElement !== spot.col) spot.col.append(rail);
  }

  function findGoogleAI() {
    const label = [...document.querySelectorAll("h1, h2, strong, span, div")].find(
      (n) => n.childElementCount === 0 && AI_OVERVIEW_LABEL.test(plainText(n)) && !n.closest(".rsg-section, .rsg-rail")
    );
    if (!label) return null;
    const card = aiCard(label);
    if (card === document.body || card.matches("#rcnt, #center_col, #rso, main")) return null;
    return card;
  }

  // Where the section should sit: the first block of #center_col (above top ads
  // when Google renders them), falling back to just above the organic results.
  function anchorNode() {
    const col = document.querySelector("#center_col");
    if (col) {
      const first = [...col.children].find(
        (c) => c !== section && c !== rail && !/^(STYLE|SCRIPT|LINK)$/.test(c.tagName)
      );
      if (first) return first;
    }
    return document.querySelector("#rso");
  }

  function placeSection() {
    let anchor = anchorNode();
    if (!anchor) return false;
    if (settings.mode === "section" && settings.aboveAI) {
      const ai = findGoogleAI();
      // Only jump above the AI Overview when it renders above our anchor;
      // if Google moved it further down, we're already above it.
      if (ai && ai.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) anchor = ai;
    }
    if (section.nextElementSibling !== anchor || section.parentElement !== anchor.parentElement) {
      anchor.parentElement.insertBefore(section, anchor);
    }
    return true;
  }

  // Grouped blocks whose results all moved into the section would otherwise
  // leave an empty header ("Discussions and forums") behind.
  function hideEmptiedBlocks() {
    moved.forEach((ph) => {
      // Never hide #rso itself: only whole result blocks directly under it.
      const block = ph.parentNode?.closest?.("#rso > *");
      if (block && !block.querySelector(TITLE)) block.classList.add("rsg-emptied");
    });
  }

  // Whether a result's title is on screen: Google keeps some results in the page
  // without showing them (a carousel's off-screen cards, copies for another
  // layout), and moving those would leave empty rows in the section.
  function isShown(unit) {
    const t = unit.querySelector(TITLE);
    if (!t || !t.textContent.trim()) return false;
    const r = t.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    return t.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true;
  }

  const unmovable = new WeakSet(); // results that only render inside Google's own block

  function putBack(u) {
    const ph = moved.get(u);
    if (ph?.parentNode) ph.parentNode.replaceChild(u, ph);
    moved.delete(u);
    u.classList.remove("rsg-hit", "rsg-tile");
  }

  // Cards from a carousel (Top stories, Perspectives) have a fixed width. In the
  // section they sit side by side, like in Google's carousel, instead of one per
  // row with empty space beside them.
  // As many columns as fit (180px min), but no more than there are cards, so
  // two cards share the row instead of leaving an empty third column.
  const TILE_MIN = 180;
  const TILE_GAP = 12;
  function markTiles() {
    if (!list) return;
    const tiles = list.querySelectorAll(":scope > .rsg-tile").length;
    list.classList.toggle("rsg-has-tiles", tiles > 0);
    if (!tiles) return;
    const fit = Math.max(1, Math.floor((list.clientWidth + TILE_GAP) / (TILE_MIN + TILE_GAP)));
    setStyle(list, "--rsg-cols", String(Math.min(tiles, fit || 3)));
  }

  function moveIntoSection(units) {
    ensureSection();
    const fresh = units.filter(
      (u) => !moved.has(u) && !unmovable.has(u) && !u.closest(".rsg-section") && isShown(u)
    );
    // Measured before moving: in the section a regular result fills the row anyway.
    const rowWidth = document.querySelector("#rso")?.clientWidth || 0;
    fresh.forEach((u) => {
      if (u.getBoundingClientRect().width < rowWidth * 0.6) u.classList.add("rsg-tile");
    });
    fresh.forEach((u) => {
      const ph = document.createComment("rsg-moved");
      u.parentNode.insertBefore(ph, u);
      moved.set(u, ph);
      u.classList.add("rsg-hit");
      list.append(u);
    });
    // Some cards get their layout from the block they sit in, and render empty
    // once moved out of it. Leave those where Google put them. (The section has
    // to be on the page to tell; renderSection removes it again if it ends up empty.)
    if (fresh.length && placeSection()) {
      fresh.forEach((u) => {
        if (!isShown(u)) {
          putBack(u);
          unmovable.add(u);
        }
      });
    }
    if (fresh.length) hideEmptiedBlocks();
  }

  function restoreMoved() {
    [...moved.keys()].forEach(putBack);
    markTiles();
    document.querySelectorAll(".rsg-emptied").forEach((b) => b.classList.remove("rsg-emptied"));
  }

  // Show, hide and label the section and the side panel for what they hold.
  // "More from Reddit" goes in the side panel when there's room for one, and
  // into the section (at the top of the results) when there isn't.
  function renderSection() {
    const movedCount = list ? list.children.length : 0;
    const moreCount = settings.mode === "off" || settings.fetchMore === "off" ? 0 : moreItems.length;
    if (moreCount) {
      ensureMore();
      if (moreList.children.length !== moreItems.length) renderMoreItems();
    }
    if (more) more.hidden = moreCount === 0;

    const spot = moreCount ? railPlacement() : null;
    renderRail(spot, moreCount);
    const inlineMore = spot ? 0 : moreCount;

    // Match Google's link colour for the cards we build ourselves (light/dark themes).
    // Use a regular web result's title (one with an address line), not a special
    // block's heading, which can be a different colour.
    const googleTitle = [...document.querySelectorAll(".rsg-section-list a h3, #rso a h3")].find((h) =>
      h.closest(".rsg-hit, #rso > *")?.querySelector("cite")
    );
    const linkColor = googleTitle && getComputedStyle(googleTitle).color;
    if (linkColor && rail) setStyle(rail, "--rsg-link", linkColor);

    if (settings.mode === "off" || movedCount + inlineMore === 0) {
      section?.remove();
      return;
    }
    ensureSection();
    if (inlineMore && more.parentElement !== section) section.append(more);
    // With moved results the section is "Reddit results" and the fetched ones get
    // their own subheading; on its own (highlight mode) it's just "More from Reddit".
    if (more) moreHead.hidden = movedCount === 0 || !inlineMore;
    setText(titleEl, movedCount ? "Reddit results" : "More from Reddit");
    setText(noteEl, movedCount ? "Moved up by Overheard" : "Found by Overheard");
    setText(countEl, String(movedCount + inlineMore));
    if (linkColor) setStyle(section, "--rsg-link", linkColor);
    placeSection();
    markTiles();
  }

  // ---------- "More from Reddit": fetch Google's results for the query + "reddit" ----------

  // Searches that clearly aren't looking for people's opinions or experiences.
  const SKIP = new RegExp(
    [
      String.raw`\b(weather|forecast|temperature)\b`,
      String.raw`\b(score|scores|standings|schedule|fixtures)\b`,
      String.raw`\b(stock|share) price\b`,
      String.raw`\bnear me\b`,
      String.raw`\b(log ?in|sign ?in|sign ?up|account|download)\b`,
      String.raw`\b(translate|translation|define|definition|meaning of|synonyms?)\b`,
      String.raw`\b(directions|map of|time in|time zone|convert|converter|calculator)\b`,
      String.raw`^[\d\s+\-*/().,=x^%$€£]+$`, // maths
      String.raw`^\S+\.(com|org|net|io|ca|co|uk|de|gov|edu)(\/\S*)?$`, // a web address
    ].join("|"),
    "i"
  );
  // Searches where people's opinions and experiences tend to be the best answer.
  const INTENT = new RegExp(
    [
      String.raw`\?$`,
      String.raw`^(is|are|can|could|does|do|did|should|would|will|was|has|have|am)\b`,
      String.raw`\b(how (to|do|does|can|should|long|much|often)|why (is|does|do|did|are|am|won't|can't|isn't|doesn't))\b`,
      String.raw`\bwhat (is the best|are the best|should|do you|would you|to do|to buy|to expect)\b`,
      String.raw`\b(best|worst|top \d+|vs\.?|versus|or|alternatives?|compared?|comparison)\b`,
      String.raw`\b(recommend\w*|suggest\w*|review|reviews|worth it|worth buying|experiences?|opinions?|thoughts on|advice|tips|ideas|anyone)\b`,
      String.raw`\b(not working|won't|doesn't work|problem|issue|error|fix|broken|stuck|help)\b`,
      String.raw`\b(beginner|for a beginner|starter|budget|cheap|affordable)\b`,
      String.raw`\b(things to do|where to|places to|ways to)\b`,
    ].join("|"),
    "i"
  );
  const FORUM_BLOCK = /^(Discussions and forums|What people are saying)$/;

  function pageSignalsReddit() {
    if (moved.size || document.querySelector(".rsg-hit")) return true;
    return [...document.querySelectorAll(`${SCAN_ROOTS} span, ${SCAN_ROOTS} div`)].some(
      (n) => n.childElementCount === 0 && FORUM_BLOCK.test(n.textContent.trim())
    );
  }

  function wantsMore() {
    if (settings.mode === "off" || settings.fetchMore === "off") return false;
    const q = query.toLowerCase();
    if (/\breddit\b|\bsite:/.test(q)) return false; // the page already is a Reddit search
    if (settings.fetchMore === "always") return true;
    if (SKIP.test(q)) return false;
    // Google showing Reddit or a forum block is its own hint that people's
    // answers fit this search.
    return INTENT.test(q) || pageSignalsReddit();
  }

  function store(kind) {
    try {
      return kind === "session" ? window.sessionStorage : window.localStorage;
    } catch {
      return null;
    }
  }

  function readCache() {
    try {
      const raw = store("session")?.getItem(MORE_CACHE_PREFIX + query);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeCache(items) {
    try {
      store("session")?.setItem(MORE_CACHE_PREFIX + query, JSON.stringify(items));
    } catch {
      /* storage full or blocked: fine, we just refetch next time */
    }
  }

  function inCooldown() {
    try {
      return Date.now() < Number(store("local")?.getItem(COOLDOWN_KEY) || 0);
    } catch {
      return false;
    }
  }

  function startCooldown() {
    try {
      store("local")?.setItem(COOLDOWN_KEY, String(Date.now() + COOLDOWN_MS));
    } catch {
      /* ignore */
    }
  }

  function extractPost(unit) {
    const t = unit.querySelector(TITLE);
    const link = t?.closest("a[href]") || t?.querySelector("a[href]");
    const title = titleText(unit);
    if (!link || !title) return null;
    let url;
    try {
      url = new URL(link.getAttribute("href"), location.origin).href;
    } catch {
      return null;
    }

    const leaves = [];
    const walker = unit.ownerDocument.createTreeWalker(unit, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent.replace(/\s+/g, " ").trim();
      if (text && !walker.currentNode.parentElement.closest("script, style")) leaves.push(text);
    }
    const label = leaves.find((x) => /^Reddit\s*·\s*r\//.test(x));
    const sub = (label || unit.textContent).match(/\br\/[A-Za-z0-9_]{2,21}\b/)?.[0] || "";
    const cite = unit.querySelector("cite")?.textContent.replace(/\s+/g, " ").trim() || "";
    const meta = /comment|answer|vote|ago|follower|member|post/i.test(cite) && !/:\/\//.test(cite) ? cite : "";

    // Snippet: the text after the header lines, minus UI words.
    const skip = new Set([title, label, cite, "Read more", "·", "Web results"]);
    const lastHeader = Math.max(leaves.lastIndexOf(cite), leaves.lastIndexOf(label || "\u0000"), leaves.indexOf(title));
    const snippet = leaves
      .slice(lastHeader + 1)
      .filter((x) => !skip.has(x) && !/^\d+\s+answers?$/i.test(x))
      .join(" ")
      .replace(/\s+([.,;:!?])/g, "$1")
      .replace(/^[.,;:·\s]+/, "")
      .slice(0, 220);

    return { title, url, sub, meta, snippet };
  }

  function titleKey(t) {
    return t
      .toLowerCase()
      .replace(/\s*:\s*r\/\w+\s*$/, "")
      .replace(/(\.\.\.|…)\s*$/, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function sameTitle(a, b) {
    if (a === b) return true;
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    return s.length >= 15 && l.startsWith(s); // Google truncates long titles with "..."
  }

  async function fetchMorePosts() {
    const cached = readCache();
    if (cached) return cached;
    if (inCooldown()) return [];

    const url = new URL("/search", location.origin);
    url.searchParams.set("q", `${query} reddit`);
    for (const k of ["hl", "gl", "lr", "safe"]) if (params.get(k)) url.searchParams.set(k, params.get(k));

    let html;
    try {
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok || res.url.includes("/sorry/")) {
        if (res.status === 429 || res.url.includes("/sorry/")) startCooldown();
        return [];
      }
      html = await res.text();
    } catch {
      return [];
    }
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (!doc.querySelector("#rso")) {
      // Google's "unusual traffic" check instead of results: back off for a while.
      if (/unusual traffic|captcha/i.test(html)) startCooldown();
      return [];
    }
    const posts = findRedditUnits(doc).map(extractPost).filter(Boolean);
    writeCache(posts);
    return posts;
  }

  function renderMoreItems() {
    moreList.replaceChildren(
      ...moreItems.map((p) => {
        const item = el("div", "rsg-more-item");
        const a = el("a", "rsg-more-title", p.title);
        a.href = p.url;
        const meta = el("div", "rsg-more-meta");
        if (p.sub) meta.append(el("span", "rsg-sub", p.sub));
        if (p.meta) meta.append(el("span", null, p.meta));
        item.append(a, meta);
        if (p.snippet) item.append(el("div", "rsg-more-snippet", p.snippet));
        return item;
      })
    );
  }

  let moreState = "idle"; // "idle" | "loading" | "done"
  async function maybeFetchMore() {
    if (moreState !== "idle" || !wantsMore()) return;
    moreState = "loading";
    const posts = await fetchMorePosts();
    moreState = "done";

    // Skip posts the page already shows (in place or moved into the section).
    const onPage = [...findRedditUnits(), ...moved.keys()].map((u) => titleKey(titleText(u)));
    const seen = [];
    moreItems = posts.filter((p) => {
      const k = titleKey(p.title);
      if (!k || onPage.some((o) => sameTitle(o, k)) || seen.some((s) => sameTitle(s, k))) return false;
      seen.push(k);
      return true;
    }).slice(0, MORE_MAX);
    if (more) renderMoreItems();
    renderSection();
  }

  // ---------- "Reddit" tab next to Google's All / Images / News ----------

  // A plain link the user clicks: it reruns the search with site:reddit.com
  // (or, from that search, goes back without it). No request is made for them.
  let tab = null;

  function redditTabUrl() {
    const q = redditOnly ? query.replace(REDDIT_SITE, " ").replace(/\s+/g, " ").trim() : `${query} site:reddit.com`;
    const url = new URL("/search", location.origin);
    url.searchParams.set("q", q);
    for (const k of ["hl", "gl", "lr", "safe"]) if (params.get(k)) url.searchParams.set(k, params.get(k));
    return url.href;
  }

  function placeRedditTab() {
    // Google's tab bar: the [role=list] holding the current tab ("All").
    const current = document.querySelector('[role="listitem"] [aria-current="page"]');
    const item = current?.closest('[role="listitem"]');
    const list = item?.parentElement;
    if (!list || list.getAttribute("role") !== "list") return;
    if (tab?.parentElement === list) return;

    // Copy a plain tab after "All" (one link, not the current one, not "More"),
    // so ours gets Google's own styling in every theme and language.
    const items = [...list.children];
    const model = items
      .slice(items.indexOf(item) + 1)
      .find((c) => c.querySelectorAll("a[href]").length === 1 && !c.querySelector('[aria-current], [aria-haspopup], [aria-expanded]'));
    if (!model?.textContent.trim()) return;

    tab = model.cloneNode(true);
    for (const n of [tab, ...tab.querySelectorAll("*")]) {
      for (const { name } of [...n.attributes]) {
        if (/^(id|jsname|jsaction|jscontroller|jsdata|data-ved|data-hveid)$/.test(name)) n.removeAttribute(name);
      }
    }
    tab.classList.add("rsg-tab");
    const link = tab.querySelector("a[href]");
    link.href = redditTabUrl();
    link.title = redditOnly ? "Back to all results" : "Only results from Reddit";
    const label = [...tab.querySelectorAll("*")].reverse().find((n) => n.childElementCount === 0 && n.textContent.trim());
    label.textContent = "Reddit";
    label.classList.add("rsg-tab-label");
    if (redditOnly) {
      tab.classList.add("rsg-tab-on");
      // Same marks Google puts on the current tab, so it's styled as selected.
      for (const { name, value } of [...current.attributes]) {
        if (name === "aria-current" || name === "selected") label.parentElement.setAttribute(name, value);
      }
    }
    item.after(tab);
  }

  function removeRedditTab() {
    tab?.remove();
    tab = null;
  }

  // ---------- Run + keep up with Google's lazy rendering ----------

  let currentMode = null;
  function run() {
    if (currentMode !== settings.mode) {
      restoreMoved();
      clearHighlight();
      currentMode = settings.mode;
    }
    if (settings.redditTab) placeRedditTab();
    else removeRedditTab();
    if (settings.mode !== "off" && !redditOnly) {
      const units = findRedditUnits();
      document.documentElement.dataset.rsgCount = String(units.length + moved.size);
      if (settings.mode === "section") moveIntoSection(units);
      else applyHighlight(units);
      markAISources();
    } else {
      clearAISources();
    }
    renderSection();
    maybeFetchMore();
  }

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  }

  function start() {
    run();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    // The side panel needs a wide enough window; re-check when it's resized.
    window.addEventListener("resize", schedule);
  }

  if (hasChrome) {
    chrome.storage.sync.get(DEFAULTS, (s) => {
      settings = normalize(s);
      start();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      const next = { ...settings };
      for (const [k, v] of Object.entries(changes)) next[k] = v.newValue;
      settings = normalize(next);
      run();
    });
  } else {
    start();
  }

  // Exposed for debugging from DevTools.
  window.__rsg = {
    findRedditUnits,
    findGoogleAI,
    aiRegions,
    railPlacement,
    wantsMore,
    moreItems: () => moreItems,
    settings: () => settings,
    run,
  };
})();
