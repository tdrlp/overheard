// Content script for Google search result pages.
// 1. Finds Reddit results and highlights them or lifts them to the top.
// 2. Adds a "From Reddit" panel built from Reddit's own search.
//
// Google's class names are obfuscated and change often, so detection leans on
// structure and visible text (the "Reddit · r/sub" site label, cite text, headings)
// rather than class names. Result links are often opaque /goto?url=... redirects,
// so the href alone can't be trusted to reveal the domain.

(() => {
  "use strict";

  const DEFAULTS = {
    mode: "highlight", // "off" | "highlight" | "top"
    panel: true,
    panelCount: 6,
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
        if (sig.closest(".rsg-panel")) return;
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

  // ---------- "From Reddit" panel ----------

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else n.setAttribute(k, v);
    }
    kids.flat().forEach((k) => k != null && n.append(k));
    return n;
  }

  function ago(ms) {
    if (!ms) return "";
    const d = (Date.now() - ms) / 86400000;
    if (d < 1) return "today";
    if (d < 30) return `${Math.floor(d)}d ago`;
    if (d < 365) return `${Math.floor(d / 30)}mo ago`;
    return `${Math.floor(d / 365)}y ago`;
  }

  function fmt(n) {
    return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
  }

  const redditSearchUrl = `https://www.reddit.com/search/?q=${encodeURIComponent(query)}`;

  function buildPanel() {
    const body = el("div", { class: "rsg-panel-body" }, el("div", { class: "rsg-muted", text: "Searching Reddit…" }));
    const panel = el(
      "section",
      { class: "rsg-panel", "aria-label": "Results from Reddit" },
      el(
        "header",
        { class: "rsg-panel-head" },
        el("span", { class: "rsg-logo", "aria-hidden": "true" }),
        el("strong", { text: "From Reddit search" }),
        el("a", { class: "rsg-link", href: redditSearchUrl, target: "_blank", rel: "noopener", text: "See all on Reddit ↗" })
      ),
      body
    );
    return { panel, body };
  }

  function renderPosts(body, res) {
    body.replaceChildren();
    if (!res || !res.ok) {
      body.append(
        el("div", { class: "rsg-muted", text: "Couldn't load Reddit results." }),
        el("div", { class: "rsg-muted rsg-small", text: (res?.errors || ["no response"]).join(" · ") }),
        el("div", { class: "rsg-muted rsg-small", text: "Signing in to reddit.com in this browser usually fixes this." })
      );
      return;
    }
    if (!res.posts.length) {
      body.append(el("div", { class: "rsg-muted", text: "No Reddit posts matched this search." }));
      return;
    }
    const list = el("ol", { class: "rsg-list" });
    res.posts.forEach((p) => {
      list.append(
        el(
          "li",
          { class: "rsg-item" },
          el("a", { class: "rsg-title", href: p.url, text: p.title }),
          el(
            "div",
            { class: "rsg-meta" },
            el("span", { class: "rsg-sub", text: p.subreddit }),
            el("span", { text: `▲ ${fmt(p.score)}` }),
            el("span", { text: `${fmt(p.comments)} comments` }),
            el("span", { text: ago(p.created) }),
            p.nsfw ? el("span", { class: "rsg-nsfw", text: "NSFW" }) : null
          ),
          p.snippet ? el("div", { class: "rsg-snippet", text: p.snippet }) : null
        )
      );
    });
    body.append(list);
  }

  let panelEl = null;
  function syncPanel() {
    if (!settings.panel) {
      panelEl?.remove();
      panelEl = null;
      return;
    }
    if (panelEl?.isConnected) return;
    const rso = document.querySelector("#rso");
    if (!rso) return;
    const { panel, body } = buildPanel();
    panelEl = panel;
    rso.parentElement.insertBefore(panel, rso);
    if (!hasChrome) {
      renderPosts(body, { ok: false, errors: ["extension APIs unavailable (test harness)"] });
      return;
    }
    chrome.runtime.sendMessage({ type: "redditSearch", q: query, limit: settings.panelCount }, (res) => {
      if (chrome.runtime.lastError) res = { ok: false, errors: [chrome.runtime.lastError.message] };
      renderPosts(body, res);
    });
  }

  // ---------- Run + keep up with Google's lazy rendering ----------

  function run() {
    applyResults();
    syncPanel();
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
      settings = { ...DEFAULTS, ...s };
      start();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      for (const [k, v] of Object.entries(changes)) settings[k] = v.newValue;
      if ("panelCount" in changes) {
        panelEl?.remove();
        panelEl = null;
      }
      run();
    });
  } else {
    start();
  }

  // Exposed for debugging from DevTools.
  window.__rsg = { findRedditUnits, settings: () => settings };
})();
