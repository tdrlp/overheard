const DEFAULTS = { mode: "highlight", panel: true, panelCount: 6, target: "answers" };

const TARGETS = {
  answers: (q) => `https://www.reddit.com/answers/?q=${encodeURIComponent(q)}`,
  search: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
};

const form = document.getElementById("search");
const q = document.getElementById("q");
const targetInputs = document.querySelectorAll('input[name="target"]');
const modeInputs = document.querySelectorAll('input[name="mode"]');
const panel = document.getElementById("panel");
const panelCount = document.getElementById("panelCount");

chrome.storage.sync.get(DEFAULTS, (s) => {
  targetInputs.forEach((i) => (i.checked = i.value === s.target));
  modeInputs.forEach((i) => (i.checked = i.value === s.mode));
  panel.checked = s.panel;
  panelCount.value = String(s.panelCount);
  panelCount.disabled = !s.panel;
});

// Pre-fill with the Google query when the popup is opened on a results page.
// activeTab lets us read the current tab's URL only while the user has the popup open.
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  try {
    const url = new URL(tab?.url || "");
    if (/(^|\.)google\.[a-z.]+$/.test(url.hostname) && url.pathname === "/search") {
      const gq = url.searchParams.get("q");
      if (gq && !q.value) {
        q.value = gq;
        q.select();
      }
    }
  } catch {
    /* not a URL we can read; leave the box empty */
  }
});

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = q.value.trim();
  if (!text) return q.focus();
  const target = [...targetInputs].find((i) => i.checked)?.value || DEFAULTS.target;
  chrome.tabs.create({ url: TARGETS[target](text) });
  window.close();
});

targetInputs.forEach((i) =>
  i.addEventListener("change", () => {
    if (i.checked) chrome.storage.sync.set({ target: i.value });
    q.focus();
  })
);
modeInputs.forEach((i) =>
  i.addEventListener("change", () => i.checked && chrome.storage.sync.set({ mode: i.value }))
);
panel.addEventListener("change", () => {
  panelCount.disabled = !panel.checked;
  chrome.storage.sync.set({ panel: panel.checked });
});
panelCount.addEventListener("change", () =>
  chrome.storage.sync.set({ panelCount: Number(panelCount.value) })
);
