// Content script for Google search result pages.
// Finds Reddit results and highlights them or lifts them to the top.
//
// Google's class names are obfuscated and change often, so detection leans on
// structure and visible text (the "Reddit · r/sub" site label, cite text, headings)
// rather than class names. Result links are often opaque /goto?url=... redirects,
// so the href alone can't be trusted to reveal the domain.

(() => {
  "use strict";

  const DEFAULTS = {
    mode: "highlight", // "off" | "highlight" | "top"
  };

  const HEADING = 'h3, [role="heading"]';
  const REDDIT_LABEL = /^Reddit(\s*[·›•|-]\s*r\/[\w.-]+)?$/i;
  const SCAN_ROOTS = "#rso, #botstuff";

  const params = new URLSearchParams(location.search);
  const query = (params.get("q") || "").trim();
  const udm = params.get("udm");
  // Only the main "All"/"Web" tabs. Images, news, shopping, AI Mode etc. are skipped.
  if (!query || params.get("tbm") || (udm && udm !== "14")) return;

  let settings = { ...DEFAULTS };
  const hasChrome = typeof chrome !== "undefined" && !!chrome.storage;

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
      if (el.childElementCount === 0 && REDDIT_LABEL.test(el.textContent.trim())) out.push(el);
    });
    return out;
  }

  // A bare "Reddit" label also shows up as a source chip inside Google's own
  // summary blocks. Those use div[role=heading]; real results have an <h3> title.
  function isWeakSignal(sig) {
    return sig.tagName !== "A" && sig.tagName !== "CITE" && /^Reddit$/i.test(sig.textContent.trim());
  }

  // From a signal element, climb to the largest ancestor that still holds exactly
  // one result heading. That is the result "card", and it stops before grouped
  // blocks (e.g. "Discussions and forums") that hold several results.
  function resultUnit(signal) {
    let el = signal;
    while (el && el.querySelectorAll(HEADING).length === 0) {
      if (el.matches?.(SCAN_ROOTS)) return null;
      el = el.parentElement;
    }
    if (!el || el.matches(SCAN_ROOTS)) return null;
    while (
      el.parentElement &&
      !el.parentElement.matches(SCAN_ROOTS) &&
      el.parentElement.querySelectorAll(HEADING).length === 1
    ) {
      el = el.parentElement;
    }
    return el;
  }

  function findRedditUnits() {
    const units = new Set();
    document.querySelectorAll(SCAN_ROOTS).forEach((root) => {
      redditSignals(root).forEach((sig) => {
        const u = resultUnit(sig);
        if (!u) return;
        if (isWeakSignal(sig) && !u.querySelector("h3")) return;
        units.add(u);
      });
    });
    return [...units];
  }

  function applyResults() {
    const units = findRedditUnits();
    document.documentElement.dataset.rsgCount = String(units.length);

    if (settings.mode === "off") {
      document.querySelectorAll(".rsg-hit").forEach((u) => u.classList.remove("rsg-hit"));
      return units;
    }
    units.forEach((u) => u.classList.add("rsg-hit"));

    if (settings.mode === "top") {
      const rso = document.querySelector("#rso");
      if (rso) {
        // Only move whole top-level blocks; items inside grouped blocks stay put.
        const movable = units
          .map((u) => (u.parentElement === rso ? u : u.closest("#rso > *")))
          .filter((b, i, arr) => b && arr.indexOf(b) === i)
          .filter((b) => b.querySelectorAll(HEADING).length === 1 && !b.dataset.rsgMoved);
        // Insert after any blocks already moved, so original Reddit order is kept.
        const moved = rso.querySelectorAll(':scope > [data-rsg-moved="1"]');
        let ref = moved.length ? moved[moved.length - 1].nextElementSibling : rso.firstElementChild;
        movable.forEach((b) => {
          b.dataset.rsgMoved = "1";
          rso.insertBefore(b, ref);
          ref = b.nextElementSibling;
        });
      }
    }
    return units;
  }

  // ---------- Run + keep up with Google's lazy rendering ----------

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(applyResults, 250);
  }

  function start() {
    applyResults();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  }

  if (hasChrome) {
    chrome.storage.sync.get(DEFAULTS, (s) => {
      settings = { ...DEFAULTS, ...s };
      start();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      for (const [k, v] of Object.entries(changes)) settings[k] = v.newValue;
      applyResults();
    });
  } else {
    start();
  }

  // Exposed for debugging from DevTools.
  window.__rsg = { findRedditUnits, settings: () => settings };
})();
