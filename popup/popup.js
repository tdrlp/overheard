import { TARGETS, REDDIT_ACCESS, ensureAnswersScript, queueAsk, googleQuery } from "../src/reddit-links.js";

const DEFAULTS = { mode: "highlight", aboveAI: false, fetchMore: "smart", redditTab: true, target: "answers" };

const form = document.getElementById("search");
const q = document.getElementById("q");
const targetInputs = document.querySelectorAll('input[name="target"]');
const modeInputs = document.querySelectorAll('input[name="mode"]');
const aboveAI = document.getElementById("aboveAI");
const redditTab = document.getElementById("redditTab");
const fetchInputs = document.querySelectorAll('input[name="fetchMore"]');
const shortcut = document.getElementById("shortcut");

function syncAboveAI(mode) {
  aboveAI.disabled = mode !== "section";
}

chrome.storage.sync.get(DEFAULTS, (s) => {
  const mode = s.mode === "top" ? "section" : s.mode; // v0.1 setting name
  targetInputs.forEach((i) => (i.checked = i.value === s.target));
  modeInputs.forEach((i) => (i.checked = i.value === mode));
  aboveAI.checked = s.aboveAI;
  syncAboveAI(mode);
  redditTab.checked = s.redditTab;
  fetchInputs.forEach((i) => (i.checked = i.value === s.fetchMore));
});

// Pre-fill with the Google query when the popup is opened on a results page.
// activeTab lets us read the current tab's URL only while the user has the popup open.
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  const gq = googleQuery(tab?.url);
  if (gq && !q.value) {
    q.value = gq;
    q.select();
  }
});

// Show the keyboard shortcut for this box, if one is set.
chrome.commands.getAll((commands) => {
  const keys = commands.find((c) => c.name === "_execute_action")?.shortcut;
  if (keys) {
    shortcut.textContent = `Shortcut: ${keys}. Change it at chrome://extensions/shortcuts.`;
    shortcut.hidden = false;
  }
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = q.value.trim();
  if (!text) return q.focus();
  const target = [...targetInputs].find((i) => i.checked)?.value || DEFAULTS.target;
  if (target === "answers") {
    // Ask first, while the click still counts as a user gesture. Once granted,
    // this resolves straight away with no prompt.
    const granted = await chrome.permissions.request(REDDIT_ACCESS).catch(() => false);
    if (granted) {
      await ensureAnswersScript();
      await queueAsk(text);
    }
    // If access is declined, Reddit Answers still opens; the question just isn't typed in.
  }
  await chrome.tabs.create({ url: TARGETS[target](text) });
  window.close();
});

targetInputs.forEach((i) =>
  i.addEventListener("change", () => {
    if (i.checked) chrome.storage.sync.set({ target: i.value });
    q.focus();
  })
);
modeInputs.forEach((i) =>
  i.addEventListener("change", () => {
    if (!i.checked) return;
    syncAboveAI(i.value);
    chrome.storage.sync.set({ mode: i.value });
  })
);
aboveAI.addEventListener("change", () => chrome.storage.sync.set({ aboveAI: aboveAI.checked }));
redditTab.addEventListener("change", () => chrome.storage.sync.set({ redditTab: redditTab.checked }));
fetchInputs.forEach((i) =>
  i.addEventListener("change", () => i.checked && chrome.storage.sync.set({ fetchMore: i.value }))
);
