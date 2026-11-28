# Reddit Surface for Google

A Chrome extension (Manifest V3) that makes Reddit easier to find in Google search:

- **Highlights Reddit results** with an orange accent and a "Reddit" badge, or **moves them to the top** of the results.
- **Adds a "From Reddit search" panel** above the results, showing posts from Reddit's own search (subreddit, score, comment count, age). Each post links straight to the thread.
- **Popup search box**: click the extension icon, type a question, and open it in **Reddit Answers** or **Reddit Search** in a new tab. When you open it on a Google results page, it pre-fills that query. The last target you picked is remembered.
- **Settings** (in the same popup): highlight, highlight and move to top, or off; panel on/off; number of posts.

## Install (unpacked, for testing)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Search something on Google, e.g. `best budget mechanical keyboard`.

After editing the code, click the reload icon on the extension's card and refresh the Google tab.

## How it works

```
Google results page
 └─ src/content.js + content.css   finds Reddit results, highlights/moves them, draws the panel
        │ chrome.runtime.sendMessage({type: "redditSearch", q})
        ▼
 src/background.js                 calls reddit.com/search.json with the user's Reddit cookies,
                                   falls back to old.reddit.com, caches for 10 minutes
 popup/                            search box (opens reddit.com/answers or /search in a new tab)
                                   + settings, saved in chrome.storage.sync
```

The `activeTab` permission is only used to read the current Google query to pre-fill the popup's search box, and only while you have the popup open.

### Detecting Reddit results

Google's result links are now often opaque redirects (`/goto?url=CAES…`), so the link address doesn't reveal the site. Class names are scrambled and change often. Detection uses what's visible instead:

- the site label, e.g. `Reddit · r/buildapc`
- a green URL line (`cite`) containing `reddit.com`
- any direct `reddit.com` link, for layouts that still use plain links

From each of those, the script climbs up to the largest element that still contains exactly one result title. That gives the result card, so grouped blocks highlight item by item. A bare "Reddit" label only counts when the card has a real `<h3>` title, which filters out the source chips in Google's own summary blocks.

"Move to top" only moves whole top-level result blocks inside `#rso`. Reddit items inside grouped blocks are highlighted where they are.

### Reddit search data

`https://www.reddit.com/search.json` returns 403 to anonymous, non-browser requests. The background worker sends the request with the user's Reddit cookies, which usually gets through. If the panel shows an error, signing in to reddit.com in the same Chrome profile is the first thing to try.

## Known limits

- Only `google.com`, `google.ca`, `google.co.uk` and `google.com.au` are matched. Add more in `manifest.json`.
- Only the main "All" tab is touched. Images, News, AI Mode and so on are skipped.
- Moved results can visibly jump just after the page loads.
- Google changes its results markup often, so detection will need upkeep. `window.__rsg.findRedditUnits()` in DevTools shows what's being detected.

## Future prototype: Google AI / Reddit Answers toggle

The plan is a switch above Google's AI Overview that swaps it for **Reddit Answers** (Reddit's own AI search) for the same query.

What we know so far:

- Reddit Answers has no public API.
- `reddit.com/answers/?q=…` sends `X-Frame-Options: SAMEORIGIN`, so it can't be embedded as-is. A `declarativeNetRequest` rule could remove that header for frames loaded inside Google pages. It's still unproven whether Reddit's page works in a frame (code that blocks framing, the login cookie in a cross-site frame, availability by region). Removing those headers is also the part most likely to draw extra Chrome Web Store review.
- A plain link to Reddit Answers adds little value. The fallback would be our own summary of the top Reddit threads, made with an LLM.
- Google's AI Overview sits outside `#center_col`. The reliable way to find it is its "AI Overview" heading text (English only).

Next step: a minimal test extension that only embeds Reddit Answers on a Google page, to see whether the frame works at all.
