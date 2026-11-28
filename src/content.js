// Content script for Google search result pages.
// Finds Reddit results and either highlights them in place or gathers them into
// a "Reddit results" section at the top of the results column.
//
// Google's class names are obfuscated and change often, so detection leans on
// structure and visible text (the "Reddit · r/sub" site label, cite text, headings)
// rather than class names. Result links are often opaque /goto?url=... redirects,
// so the href alone can't be trusted to reveal the domain.
//
// Placement deliberately ignores ads and the AI Overview: both come and go (ad
// blockers, A/B tests). The section is anchored to the top of #center_col, which
// exists on every results page, so Reddit is always the first block of results.

(() => {
  "use strict";

  const DEFAULTS = {
    mode: "highlight", // "off" | "highlight" | "section"
    aboveAI: false, // section mode: also go above an AI Overview that sits higher up
  };

  const HEADING = 'h3, [role="heading"]';
  // Case-sensitive on purpose: Google writes the site name as "Reddit", while a
  // lowercase "reddit" is the query word (e.g. "Missing: reddit | Show results with: reddit").
  const REDDIT_LABEL = /^Reddit(\s*[·›•|-]\s*r\/[\w.-]+)?$/;
  // Places a "Reddit" word can appear that say nothing about the result's site.
  const NOT_A_LABEL = 's, del, strike, a[href^="/search"], a[href*="google."][href*="/search"]';
  const SCAN_ROOTS = "#rso, #botstuff";

  const params = new URLSearchParams(location.search);
  const query = (params.get("q") || "").trim();
  const udm = params.get("udm");
  // Only the main "All"/"Web" tabs. Images, news, shopping, AI Mode etc. are skipped.
  if (!query || params.get("tbm") || (udm && udm !== "14")) return;

  let settings = { ...DEFAULTS };
  const hasChrome = typeof chrome !== "undefined" && !!chrome.storage;

  function normalize(s) {
    const out = { ...DEFAULTS, ...s };
    if (out.mode === "top") out.mode = "section"; // v0.1 setting name
    return out;
  }

  // ---------- Reddit result detection ----------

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

  // A bare "Reddit" label also shows up as a source chip inside Google's own
  // summary blocks. Those use div[role=heading]; real results have an <h3> title.
  function isWeakSignal(sig) {
    return sig.tagName !== "A" && sig.tagName !== "CITE" && sig.textContent.trim() === "Reddit";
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

  // Cards are defined by their <h3> result title. Sub-headings inside a card
  // (e.g. "Top answer" in forum results, which use div[role=heading]) must not
  // split it into several units, or the card gets two "Reddit" pills.
  function resultUnit(sig) {
    const weak = isWeakSignal(sig);
    if (weak) {
      const near = climb(sig, HEADING);
      if (!near || !near.querySelector("h3")) return null; // source chip in a summary block
    }
    return climb(sig, "h3") || (weak ? null : climb(sig, HEADING));
  }

  // Safety net: if two units still nest, keep the outer card when it wraps just
  // that one result; if it wraps several, it's a group, so keep the inner ones.
  function dropNested(units) {
    const inner = (o) => units.filter((i) => i !== o && o.contains(i));
    const isCard = (o) => inner(o).length <= 1 && o.querySelectorAll("h3").length <= 1;
    return units.filter((u) => {
      if (inner(u).length && !isCard(u)) return false;
      return !units.some((o) => o !== u && o.contains(u) && isCard(o));
    });
  }

  // Google's AI Overview / AI Mode answers cite Reddit and can render inside the
  // results list (Google A/B tests this). They're Google's content, not a Reddit
  // result, so signals inside them are ignored.
  const AI_LABEL = /^(AI Overview|AI Mode\b.*)$/;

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

  function aiBlocks() {
    return [...document.querySelectorAll("h1, h2, h3, strong, span, div")]
      .filter(
        (n) =>
          n.childElementCount === 0 &&
          AI_LABEL.test(n.textContent.trim()) &&
          // Not the "AI Mode" tab in the search navigation bar, or our own section.
          !n.closest('a[href], [role="navigation"], .rsg-section')
      )
      .map(aiCard)
      // An AI answer never wraps the results list; if the climb got that far,
      // the label wasn't an AI answer, so ignore it rather than hide every result.
      .filter((card) => !card.matches(PAGE_LEVEL) && !card.querySelector(PAGE_LEVEL));
  }

  // Real result cards have a clickable title. AI answers have headings that
  // aren't links ("AI Mode replied:"), so this also catches them if the label
  // text differs (e.g. Google in another language).
  function hasLinkedTitle(unit) {
    if (!unit.querySelector("h3")) return true; // role=heading layouts: no h3 to check
    return !!unit.querySelector("a[href] h3, h3 a[href]");
  }

  function findRedditUnits() {
    const units = new Set();
    const ai = aiBlocks();
    const inAI = (el) => ai.some((b) => b.contains(el) || el.contains(b));
    document.querySelectorAll(SCAN_ROOTS).forEach((root) => {
      redditSignals(root).forEach((sig) => {
        if (inAI(sig)) return;
        const u = resultUnit(sig);
        if (u && !inAI(u) && hasLinkedTitle(u) && !showsOtherSite(u)) units.add(u);
      });
    });
    // Document order, so the section keeps Google's ranking among Reddit results.
    return dropNested([...units]).sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    );
  }

  // ---------- Highlight mode ----------

  function applyHighlight(units) {
    units.forEach((u) => u.classList.add("rsg-hit"));
  }

  function clearHighlight() {
    document.querySelectorAll(".rsg-hit").forEach((u) => u.classList.remove("rsg-hit"));
  }

  // ---------- Section mode ----------

  const moved = new Map(); // unit -> placeholder comment at its original spot
  let section = null;
  let list = null;
  let countEl = null;

  function buildSection() {
    section = document.createElement("section");
    section.className = "rsg-section";
    section.setAttribute("aria-label", "Reddit results");

    const head = document.createElement("div");
    head.className = "rsg-section-head";
    const dot = document.createElement("span");
    dot.className = "rsg-dot";
    dot.setAttribute("aria-hidden", "true");
    const title = document.createElement("span");
    title.className = "rsg-section-title";
    title.textContent = "Reddit results";
    countEl = document.createElement("span");
    countEl.className = "rsg-section-count";
    const note = document.createElement("span");
    note.className = "rsg-section-note";
    note.textContent = "Moved up by Reddit Surface";
    head.append(dot, title, countEl, note);

    list = document.createElement("div");
    list.className = "rsg-section-list";
    section.append(head, list);
  }

  function findGoogleAI() {
    const label = [...document.querySelectorAll("h1, h2, strong, span, div")].find(
      (n) => n.childElementCount === 0 && /^AI Overview$/i.test(n.textContent.trim()) && !n.closest(".rsg-section")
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
      const first = [...col.children].find((c) => c !== section && !/^(STYLE|SCRIPT|LINK)$/.test(c.tagName));
      if (first) return first;
    }
    return document.querySelector("#rso");
  }

  function placeSection() {
    let anchor = anchorNode();
    if (!anchor) return false;
    if (settings.aboveAI) {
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
      if (block && !block.querySelector("h3")) block.classList.add("rsg-emptied");
    });
  }

  function applySection(units) {
    if (!section) buildSection();
    const fresh = units.filter((u) => !moved.has(u) && !u.closest(".rsg-section"));
    fresh.forEach((u) => {
      const ph = document.createComment("rsg-moved");
      u.parentNode.insertBefore(ph, u);
      moved.set(u, ph);
      u.classList.add("rsg-hit");
      list.append(u);
    });
    const total = list.children.length;
    countEl.textContent = total ? String(total) : "";
    if (!total) {
      section.remove();
      return;
    }
    if (!placeSection()) return;
    if (fresh.length) hideEmptiedBlocks();
  }

  function clearSection() {
    moved.forEach((ph, u) => {
      if (ph.parentNode) ph.parentNode.replaceChild(u, ph);
      u.classList.remove("rsg-hit");
    });
    moved.clear();
    document.querySelectorAll(".rsg-emptied").forEach((b) => b.classList.remove("rsg-emptied"));
    section?.remove();
  }

  // ---------- Run + keep up with Google's lazy rendering ----------

  let currentMode = null;
  function run() {
    if (currentMode !== settings.mode) {
      clearSection();
      clearHighlight();
      currentMode = settings.mode;
    }
    if (settings.mode === "off") return;
    const units = findRedditUnits();
    document.documentElement.dataset.rsgCount = String(units.length + moved.size);
    if (settings.mode === "section") applySection(units);
    else applyHighlight(units);
  }

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  }

  function start() {
    run();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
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
  window.__rsg = { findRedditUnits, findGoogleAI, settings: () => settings, run };
})();
