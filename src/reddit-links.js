// Shared by the popup and the background script (keyboard shortcuts).

export const TARGETS = {
  answers: (q) => `https://www.reddit.com/answers/?q=${encodeURIComponent(q)}`,
  search: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
};

// reddit.com access is optional: Chrome asks for it the first time someone
// sends a question to Reddit Answers, not at install.
export const REDDIT_ACCESS = { origins: ["https://www.reddit.com/*"] };

const ANSWERS_SCRIPT = {
  id: "reddit-answers",
  matches: ["https://www.reddit.com/answers*"],
  js: ["src/reddit-answers.js"],
  runAt: "document_idle",
  persistAcrossSessions: true,
};

// Registered at runtime (not in the manifest) so it only exists once access is
// granted. Also covers access granted from chrome://extensions instead of the prompt.
export async function ensureAnswersScript() {
  const found = await chrome.scripting.getRegisteredContentScripts({ ids: [ANSWERS_SCRIPT.id] });
  if (!found.length) await chrome.scripting.registerContentScripts([ANSWERS_SCRIPT]);
}

// Reddit Answers ignores ?q=, so src/reddit-answers.js picks the question up
// from here and types it into the page's "Ask a question" box.
export function queueAsk(q) {
  return chrome.storage.local.set({ rsgPendingAsk: { q, at: Date.now() } });
}

// The query of a Google results page, or "" for any other page.
export function googleQuery(url) {
  try {
    const u = new URL(url || "");
    if (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === "/search") {
      return (u.searchParams.get("q") || "").trim();
    }
  } catch {
    /* not a URL we can read */
  }
  return "";
}
