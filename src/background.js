// Handles the keyboard shortcuts that skip the popup. The shortcut that opens
// the popup (_execute_action) is handled by Chrome itself.
import { TARGETS, REDDIT_ACCESS, ensureAnswersScript, queueAsk, googleQuery } from "./reddit-links.js";

const COMMAND_TARGET = { "ask-answers": "answers", "search-reddit": "search" };

// Pressing a shortcut grants activeTab, so tab.url is readable here.
chrome.commands.onCommand.addListener(async (command, tab) => {
  const target = COMMAND_TARGET[command];
  if (!target) return;
  const q = googleQuery(tab?.url);

  // Not on a Google search, or reddit.com access not granted yet (Chrome only
  // shows that prompt from a page like the popup): open the popup on this
  // target instead, so the user can type a question or allow access there.
  const needsPopup = !q || (target === "answers" && !(await chrome.permissions.contains(REDDIT_ACCESS)));
  if (needsPopup) {
    await chrome.storage.sync.set({ target });
    try {
      await chrome.action.openPopup();
    } catch {
      /* no focused browser window */
    }
    return;
  }

  if (target === "answers") {
    await ensureAnswersScript();
    await queueAsk(q);
  }
  await chrome.tabs.create({ url: TARGETS[target](q) });
});
