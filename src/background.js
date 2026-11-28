// Service worker: fetches Reddit search results on behalf of the content script.
// Requests go out from the extension with the user's Reddit cookies, which is what
// gets past Reddit's block on anonymous/bot traffic (plain curl gets a 403).

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // key -> { at, data }

function endpoints(q, limit) {
  const params = new URLSearchParams({
    q,
    limit: String(limit),
    sort: "relevance",
    t: "all",
    type: "link",
    raw_json: "1",
  });
  return [
    `https://www.reddit.com/search.json?${params}`,
    `https://old.reddit.com/search.json?${params}`,
  ];
}

function mapPost(child) {
  const p = child.data || {};
  return {
    id: p.id,
    title: p.title,
    subreddit: p.subreddit_name_prefixed || (p.subreddit ? `r/${p.subreddit}` : ""),
    score: p.score ?? 0,
    comments: p.num_comments ?? 0,
    created: p.created_utc ? p.created_utc * 1000 : null,
    url: p.permalink ? `https://www.reddit.com${p.permalink}` : p.url,
    snippet: (p.selftext || "").replace(/\s+/g, " ").slice(0, 220),
    nsfw: !!p.over_18,
  };
}

async function redditSearch(q, limit) {
  const key = `${q}::${limit}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

  const errors = [];
  for (const url of endpoints(q, limit)) {
    try {
      const res = await fetch(url, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      const type = res.headers.get("content-type") || "";
      if (!res.ok || !type.includes("json")) {
        errors.push(`${new URL(url).host}: HTTP ${res.status} (${type.split(";")[0] || "no type"})`);
        continue;
      }
      const json = await res.json();
      const posts = (json?.data?.children || []).map(mapPost).filter((p) => p.title);
      const data = { ok: true, posts, source: new URL(url).host };
      cache.set(key, { at: Date.now(), data });
      return data;
    } catch (e) {
      errors.push(`${new URL(url).host}: ${e.message}`);
    }
  }
  return { ok: false, posts: [], errors };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "redditSearch") {
    redditSearch(msg.q, msg.limit || 6).then(sendResponse);
    return true; // async response
  }
  return false;
});
