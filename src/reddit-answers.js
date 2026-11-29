// Content script for reddit.com/answers. It isn't in the manifest: the popup
// registers it with chrome.scripting once the user grants reddit.com access.
// Reddit Answers ignores ?q= in its URL, so the popup hands the question over
// through chrome.storage.local instead. This script picks it up, types it into
// the "Ask a question" box and sends it. It only acts on a question saved in
// the last minute, and clears it, so normal visits to Reddit Answers are never
// touched.

(async () => {
  "use strict";

  const KEY = "rsgPendingAsk";
  const MAX_AGE_MS = 60 * 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.debug("[Reddit Surface]", ...a);

  let pending;
  try {
    pending = (await chrome.storage.local.get(KEY))[KEY];
  } catch {
    return;
  }
  if (!pending?.q || Date.now() - pending.at > MAX_AGE_MS) return;
  await chrome.storage.local.remove(KEY);
  const question = pending.q;

  // Reddit's UI is built from web components, so the box and its send button
  // can sit inside (open) shadow roots that querySelector doesn't reach.
  function deepQueryAll(root, selector, out = []) {
    root.querySelectorAll(selector).forEach((n) => out.push(n));
    root.querySelectorAll("*").forEach((n) => {
      if (n.shadowRoot) deepQueryAll(n.shadowRoot, selector, out);
    });
    return out;
  }

  const visible = (n) => {
    const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const hint = (n) =>
    [
      n.getAttribute("placeholder"),
      n.getAttribute("aria-label"),
      n.getAttribute("aria-placeholder"),
      n.getAttribute("data-placeholder"),
      n.getAttribute("name"),
    ]
      .filter(Boolean)
      .join(" ");

  function findBox() {
    const fields = deepQueryAll(
      document,
      'textarea, input[type="text"], input:not([type]), [contenteditable="true"], [contenteditable=""], [role="textbox"]'
    ).filter(visible);
    // The "Ask a question" box, never the "Search Reddit" box in the header.
    const asks = fields.filter((n) => /ask|question/i.test(hint(n)) && !/search reddit/i.test(hint(n)));
    if (asks.length) return asks[0];
    // Fallback: the largest visible textarea (the header search is an <input>).
    const areas = fields.filter((n) => n.tagName === "TEXTAREA");
    areas.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
    return areas[0] || null;
  }

  async function waitFor(fn, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(200);
    }
    return null;
  }

  function typeInto(box, text) {
    box.focus();
    if (box.tagName === "TEXTAREA" || box.tagName === "INPUT") {
      // Use the native setter so frameworks that track the value notice the change.
      const proto = box.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(box, text);
    } else {
      document.execCommand("selectAll", false);
      document.execCommand("insertText", false, text);
    }
    box.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
    box.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  // The send button sits near the box, possibly across a shadow-root boundary.
  function findSendButton(box) {
    let scope = box;
    for (let i = 0; i < 8 && scope; i++) {
      const root = scope.parentNode instanceof ShadowRoot ? scope.parentNode : scope.parentElement;
      scope = root instanceof ShadowRoot ? root.host : root;
      if (!scope) break;
      const buttons = deepQueryAll(scope, 'button, [role="button"]').filter(
        (b) =>
          visible(b) &&
          (b.type === "submit" || /send|submit|ask|search/i.test(`${hint(b)} ${b.title || ""} ${b.textContent}`))
      );
      if (buttons.length) return buttons[buttons.length - 1];
    }
    return null;
  }

  function pressEnter(box) {
    for (const type of ["keydown", "keypress", "keyup"]) {
      box.dispatchEvent(
        new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, composed: true })
      );
    }
  }

  const box = await waitFor(findBox, 15000);
  if (!box) {
    log("couldn't find the Ask a question box");
    return;
  }
  typeInto(box, question);
  await sleep(300);

  // The send button often stays disabled until the app has seen the input.
  const button = await waitFor(() => {
    const b = findSendButton(box);
    return b && !b.disabled && b.getAttribute("aria-disabled") !== "true" ? b : null;
  }, 3000);
  if (button) {
    log("sending via button");
    button.click();
  } else {
    log("no send button found, pressing Enter");
    pressEnter(box);
  }
})();
