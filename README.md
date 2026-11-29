# Overheard

See what people are talking about. Overheard is a Chrome extension (Manifest V3) that makes Reddit easier to find in Google search:

- **Highlights Reddit results** in place with an orange accent and a "Reddit" badge, or **groups them into a "Reddit results" section** at the top of the results.
- **More from Reddit**: for searches that suit Reddit (questions, "best…", "… vs …", reviews, troubleshooting, or when Google itself shows Reddit or a forum block), the extension also runs your search with "reddit" added, in the background, and shows up to 5 Reddit posts the page didn't already show in a **side panel right of the results** that follows you as you scroll. Google's results keep their order. Set it to smart (default), every search, or off.
- **Reddit sources in the AI Overview**: the Reddit posts Google's AI Overview cites get an orange outline, both the cards in its source list and the inline citation chips, and a line above the source list says how many of its sources are Reddit ("2 of 8 sources are from Reddit"). Nothing in the Overview is moved. Works with Google in 13 languages.
- **"Reddit" tab**: a tab next to Google's All / Images / News that reruns your search with `site:reddit.com`. On that search it shows as selected, and clicking it takes you back. It's a plain link, so no request is made for you. Can be turned off in the popup.
- **Popup search box**: click the extension icon, type a question, and open it in **Reddit Answers** or **Reddit Search** in a new tab. When you open it on a Google results page, it pre-fills that query. The last target you picked is remembered. Reddit Answers ignores `?q=` in its URL, so the popup saves the question to `chrome.storage.local` and `src/reddit-answers.js` (a content script on `reddit.com/answers`) types it into the "Ask a question" box and sends it. The first time you use Reddit Answers, Chrome asks to allow access to reddit.com; if you decline, the page still opens, but you type the question yourself. It only acts on a question saved in the last minute and clears it straight away, so visiting Reddit Answers yourself is never affected.
- **Keyboard shortcuts**: **Alt+Shift+R** (Control+Shift+R on Mac) opens the popup with the search box focused. Two more are available but unassigned, so you can pick your own keys at `chrome://extensions/shortcuts`: "Ask Reddit Answers about the current Google search" and "Search Reddit for the current Google search". Those open Reddit straight away with the Google query. On any other page, or before reddit.com access is granted, they open the popup instead.
- **Settings** (in the same popup): highlight in place, group at the top, or off; plus "also put them above Google's AI Overview" for the grouped mode.

Ads are never hidden or moved.

Not affiliated with, or endorsed by, Reddit or Google. Reddit is a trademark of Reddit Inc., and Google is a trademark of Google LLC.

## Install (unpacked, for testing)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Search something on Google, e.g. `best budget mechanical keyboard`.

After editing the code, click the reload icon on the extension's card and refresh the Google tab.

## How it works

```
Google results page
 └─ src/content.js + content.css   finds Reddit results, highlights them or groups them at the top,
                                   and fetches "More from Reddit" (same-origin request to /search)
 popup/                            search box (opens reddit.com/answers or /search in a new tab)
                                   + settings, saved in chrome.storage.sync
 src/background.js                 keyboard shortcuts that open Reddit without the popup
 src/reddit-links.js               Reddit URLs and the Reddit Answers handoff, shared by both
 src/reddit-answers.js             types the question into Reddit Answers (registered once access is granted)
```

Permissions:

- `storage` for settings and the Reddit Answers handoff.
- `activeTab` only to read the current Google query to pre-fill the popup's search box, and only while you have the popup open.
- `reddit.com` access is **optional** (`optional_host_permissions`), so installing the extension shows no Reddit warning. The popup requests it the first time you send a question to Reddit Answers, then registers `src/reddit-answers.js` with `chrome.scripting` (hence the `scripting` permission, which shows no warning on its own). The script only types the question you sent from the popup. You can remove the access again under the extension's "Site access" in `chrome://extensions`.

Network: the only request the extension makes is the "More from Reddit" search, sent from the Google page to Google itself (`/search?q=<your query> reddit`, same language settings), so no new party sees your query. It runs at most once per results page, results are cached for the browser session, and if Google answers with its "unusual traffic" check the extension stops fetching for 30 minutes.

### More from Reddit

1. **Should this search get more Reddit?** Skipped when the query already mentions reddit or uses `site:`, and in smart mode for clearly factual or navigational searches (weather, scores, "near me", log in, maths, a web address, definitions). Otherwise it runs if the query looks like a question or opinion search (`?`, "is/are/should…", "how to", "why does", "best", "vs", "review", "worth it", "not working", "budget"…), or if Google already shows a Reddit result or a "Discussions and forums" / "What people are saying" block.
2. **Fetch:** the same Google search with "reddit" added, parsed with the same Reddit detection as the page.
3. **Merge:** posts already on the page are dropped (titles compared, allowing for Google's "..." truncation), and up to 5 are shown with their subreddit and activity ("20+ comments · 5 years ago"). Links are Google's own result links.
4. **Show:** in a side panel right of the results, in both modes. It lines up with Google's own side panel (76px right of the results, 372px wide, shrinking to 300px with a 40px gap on medium-width windows). It starts level with the top of the results, below the AI Overview, and sticks just under Google's fixed search bar until the results end. When Google shows its own side panel (a place, product or person), ours goes below it.
5. **Fallback:** when the window is too narrow for a right column, or Google's side panel leaves less than 360px below it, the posts go to the top of the results instead: inside the "Reddit results" section in grouped mode, or as their own "More from Reddit" box in highlight mode. This is re-checked when the window is resized.

Automated requests to Google's results pages are a grey area under Google's terms, even when a person's own search triggers them, which is why it's limited to one request per page with a cooldown.

### Detecting Reddit results

Google's result links are now often opaque redirects (`/goto?url=CAES…`), so the link address doesn't reveal the site. Class names are scrambled and change often. Detection uses what's visible instead:

- the site label, e.g. `Reddit · r/buildapc`
- a green URL line (`cite`) containing `reddit.com`
- any direct `reddit.com` link, for layouts that still use plain links

From each of those, the script climbs up to the largest element that still contains exactly one result title. That gives the result card, so grouped blocks highlight item by item. A bare "Reddit" label only counts when the card has a real `<h3>` title, which filters out the source chips in Google's own summary blocks.

### Reddit sources in the AI Overview

The AI Overview is found by its heading, or by the `data-aioc` attribute Google puts on it. The script climbs from there to the largest block that doesn't take in the results column, so the source list on its right is included. Each source is a transparent link laid over a card or chip, labelled "Reddit · r/sub" (inline chips) or "<post title> - Reddit" (source cards). The card or chip underneath gets the mark: an orange bar and outline for cards, a ring for chips. Organic results inside an AI block are still never highlighted as results.

The headings were read off Google's own pages in 13 languages: English, French, German, Spanish, Portuguese (Brazil), Italian, Dutch, Japanese, Korean, Polish, Indonesian, Turkish and Hindi. The "AI Mode" names in those languages are listed too, so AI Mode answers are kept apart from results. `data-aioc` doesn't depend on the language, so it covers the rest for as long as Google keeps it.

The source count: Google shows a short preview of the source list and keeps the full list in the page, hidden. The script counts from the full list (the biggest list in the Overview that holds all of the preview's links), counting each entry with a link. Google's own place cards have no link, so they don't count.

### Placing the "Reddit results" section

The section goes at the **top of `#center_col`**, the main results column. In a 14-search sample (shopping, local, news, how-to, finance and others), `#center_col` and `#rso` were on every page, while the top-ads wrapper `#taw` was only on 4. The section is therefore anchored to the column, not to ads or the AI Overview, because those come and go (ad blockers, searches without ads, Google moving the AI Overview in A/B tests):

- **AI Overview above the results column** (the current layout): Reddit sits right below it, above ads and everything else.
- **AI Overview moved down into the results:** Reddit is above it automatically.
- **"Also put them above Google's AI Overview":** if the AI Overview renders above the section, the section moves above it; otherwise nothing changes.

The actual Google result elements are moved into the section rather than copied, so their links stay Google's own. A placeholder marks each one's original spot, so switching modes puts everything back. Grouped blocks (e.g. "Discussions and forums") left empty after their Reddit items move are hidden.

## Known limits

- Only `google.com`, `google.ca`, `google.co.uk` and `google.com.au` are matched. Add more in `manifest.json`.
- Only the main "All" tab is touched. Images, News, AI Mode and so on are skipped.
- Results visibly jump into the section just after the page loads.
- The AI Overview is recognised in 13 languages (plus `data-aioc` for the rest), but some other text matching is still English only: the smart "More from Reddit" filter (question words, "best", "vs"…) and the "Discussions and forums" block it looks for. In other languages, smart mode mostly triggers when Google already shows Reddit results.
- The "Reddit" tab copies one of Google's own tabs to get the same look. If Google changes the tab bar, the tab may stop appearing until detection is updated.
- The side panel's position comes from Google's current layout (`#center_col`, `#rhs`) and the 71px fixed search bar. If Google changes those, the panel may need adjusting.
- Google changes its results markup often, so detection will need upkeep. `window.__rsg.findRedditUnits()` in the DevTools Console shows what's being detected (with the Console's context set to "Overheard").

## Parked ideas

### Reddit search panel (blocked: needs official API access)

A "From Reddit search" panel above the Google results, listing posts from Reddit's own search. It was built in the first commit (`bc1082c`, see that commit's `src/background.js`, since replaced) and fetched `reddit.com/search.json` using the user's Reddit login.

It didn't work: Reddit answers `search.json` with "You've been blocked by network security" (HTTP 403), even in a normal Chrome tab and even when logged in. Reading Reddit's HTML search page instead would work, but scraping it goes against Reddit's terms. The proper route is Reddit's official Data API, which requires Reddit's approval for new apps.

### Google AI / Reddit Answers toggle

The plan is a switch above Google's AI Overview that swaps it for **Reddit Answers** (Reddit's own AI search) for the same query.

What we know so far:

- Reddit Answers has no public API.
- `reddit.com/answers/?q=…` sends `X-Frame-Options: SAMEORIGIN`, so it can't be embedded as-is. A `declarativeNetRequest` rule could remove that header for frames loaded inside Google pages. It's still unproven whether Reddit's page works in a frame (code that blocks framing, the login cookie in a cross-site frame, availability by region). Removing those headers is also the part most likely to draw extra Chrome Web Store review.
- A plain link to Reddit Answers adds little value. The fallback would be our own summary of the top Reddit threads, made with an LLM.
- Google's AI Overview sits outside `#center_col`. The reliable way to find it is its "AI Overview" heading text (English only).

### Decided against: replacing ads

We considered putting the Reddit section in the top ad slot (`#tads`) and hiding sponsored results. We dropped it because:

- Hiding ads would be a second purpose under the Chrome Web Store's single-purpose rule, and would draw extra scrutiny.
- With ad blockers, or on searches without ads, the slot is empty or missing, so the placement would be inconsistent.

The section now anchors to the top of the results column instead, which puts it above ads without touching them.

## Contributing

This is a small side project maintained on a best-effort basis. Issues and pull requests are welcome.

- **Something stopped working?** Google changes its results page often, so detection breaks now and then. Open a "Detection broke" issue with the search, your Google language and country, and a screenshot. `window.__rsg.findRedditUnits()` in the DevTools Console on that page shows what the extension found (switch the Console's context menu from "top" to "Overheard" first).
- **Another language:** the AI Overview and AI Mode headings live in `AI_OVERVIEW_NAMES` and `AI_MODE_NAMES` in `src/content.js`. Copy the heading exactly as Google shows it with `&hl=<language>`.
- **Code:** plain JavaScript with no build step. Load the folder unpacked (see Install), and test on a few real searches before opening a pull request: one with an AI Overview, one with a "Discussions and forums" block, and one in grouped mode.
- **Scope:** the extension's one job is finding Reddit's take on your search. It never hides or moves ads, and it makes no network requests beyond the ones described under "How it works". Changes that break either rule won't be merged.

## License

[MIT](LICENSE)
