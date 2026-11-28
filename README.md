# Reddit Surface for Google

A Chrome extension (Manifest V3) that makes Reddit easier to find in Google search:

- **Highlights Reddit results** in place with an orange accent and a "Reddit" badge, or **groups them into a "Reddit results" section** at the top of the results.
- **Popup search box**: click the extension icon, type a question, and open it in **Reddit Answers** or **Reddit Search** in a new tab. When you open it on a Google results page, it pre-fills that query. The last target you picked is remembered.
- **Settings** (in the same popup): highlight in place, group at the top, or off; plus "also put them above Google's AI Overview" for the grouped mode.

Ads are never hidden or moved.

## Install (unpacked, for testing)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Search something on Google, e.g. `best budget mechanical keyboard`.

After editing the code, click the reload icon on the extension's card and refresh the Google tab.

## How it works

```
Google results page
 └─ src/content.js + content.css   finds Reddit results, highlights them or groups them at the top
 popup/                            search box (opens reddit.com/answers or /search in a new tab)
                                   + settings, saved in chrome.storage.sync
```

Permissions: `storage` for settings. `activeTab` is only used to read the current Google query to pre-fill the popup's search box, and only while you have the popup open. The extension makes no network requests of its own.

### Detecting Reddit results

Google's result links are now often opaque redirects (`/goto?url=CAES…`), so the link address doesn't reveal the site. Class names are scrambled and change often. Detection uses what's visible instead:

- the site label, e.g. `Reddit · r/buildapc`
- a green URL line (`cite`) containing `reddit.com`
- any direct `reddit.com` link, for layouts that still use plain links

From each of those, the script climbs up to the largest element that still contains exactly one result title. That gives the result card, so grouped blocks highlight item by item. A bare "Reddit" label only counts when the card has a real `<h3>` title, which filters out the source chips in Google's own summary blocks.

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
- The AI Overview is found by its English "AI Overview" heading, so the "above the AI Overview" option only works with Google in English.
- Google changes its results markup often, so detection will need upkeep. `window.__rsg.findRedditUnits()` in DevTools shows what's being detected.

## Parked ideas

### Reddit search panel (blocked: needs official API access)

A "From Reddit search" panel above the Google results, listing posts from Reddit's own search. It was built in the first commit (`bc1082c`, see `src/background.js` there) and fetched `reddit.com/search.json` using the user's Reddit login.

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
