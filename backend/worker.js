// Pinterest Downloader API — Cloudflare Worker (no dependencies)
// GET  /?url=<pinterest pin url>            -> JSON {ok,type,url,thumbnail,title,source}
// GET  /download?media=<pinimg media url>  -> streams file with Content-Disposition: attachment
// POST /  { "url": "..." }                  -> same JSON as GET
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS } });
}
function isPinterestHost(host) {
  return /(^|\.)pinterest\.[a-z.]+$/.test(host) || host === "pin.it";
}
function meta(html, names) {
  for (const n of names) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let m = html.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + esc + '["\'][^>]+content=["\']([^"\']+)', "i"));
    if (!m) m = html.match(new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + esc + '["\']', "i"));
    if (m) return m[1].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  }
  return null;
}
function scoreVideo(u) {
  let s = 0;
  if (/\/1080p\//.test(u) || /1080/.test(u)) s += 50;
  else if (/\/720p\//.test(u) || /720/.test(u)) s += 40;
  else if (/480/.test(u)) s += 30;
  else if (/360/.test(u)) s += 20;
  else if (/240/.test(u)) s += 10;
  if (/hevc/i.test(u)) s -= 60;          // HEVC variants play on fewer devices — prefer plain MP4
  if (/\/mc\//.test(u) || /\/iht\//.test(u)) s += 5;
  return s;
}
function extract(html) {
  const found = new Set();
  const patterns = [
    /https:\\?\/\\?\/v\d*\.pinimg\.com[^"'\\\s<>]+?\.mp4/g,
    /https:\/\/v\d*\.pinimg\.com[^"'\s<>]+?\.mp4/g,
  ];
  for (const p of patterns) {
    for (const m of html.matchAll(p)) found.add(m[0].replace(/\\\//g, "/").replace(/\\u002F/g, "/").replace(/&amp;/g, "&"));
  }
  const ogVideo = meta(html, ["og:video", "og:video:url", "og:video:secure_url", "twitter:player:stream", "twitter:player:stream:url"]);
  if (ogVideo && /\.mp4/i.test(ogVideo)) found.add(ogVideo);
  const videos = [...found].sort((a, b) => scoreVideo(b) - scoreVideo(a));
  const image = meta(html, ["og:image", "twitter:image"]);
  const title = meta(html, ["og:title", "twitter:title"]) || "Pinterest Pin";
  return { videos, image, title };
}
async function handleExtract(inputUrl) {
  if (!inputUrl) return json({ ok: false, error: "URL missing hai — pehle Pinterest pin ka link paste karein." }, 400);
  let u;
  try { u = new URL(inputUrl.trim()); } catch { return json({ ok: false, error: "Ye valid URL nahi hai. Poora Pinterest link paste karein, masalan https://www.pinterest.com/pin/123456/" }, 400); }
  if (!isPinterestHost(u.hostname)) return json({ ok: false, error: "Ye Pinterest link nahi hai. Sirf pinterest.com ya pin.it links supported hain." }, 400);
  let res;
  try {
    res = await fetch(u.toString(), { redirect: "follow", headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" } });
  } catch (e) {
    return json({ ok: false, error: "Pinterest page fetch nahi ho saka. Thodi der baad dobara try karein." }, 502);
  }
  if (res.status === 404) return json({ ok: false, error: "Pin nahi mila — ye pin delete ho chuka hai ya private hai. Sirf public pins download hote hain." }, 404);
  if (!res.ok) return json({ ok: false, error: "Pinterest ne page nahi diya (HTTP " + res.status + "). Dobara try karein." }, 502);
  const html = await res.text();
  if (/pin is private|this pin is private/i.test(html)) return json({ ok: false, error: "Ye pin private hai — private pins download nahi ho sakte." }, 403);
  const { videos, image, title } = extract(html);
  if (videos.length) return json({ ok: true, type: "video", url: videos[0], alternatives: videos.slice(1, 4), thumbnail: image, title, source: res.url });
  if (image) return json({ ok: true, type: "image", url: image.replace(/\/736x\//, "/originals/"), thumbnail: image, title, source: res.url });
  return json({ ok: false, error: "Is pin mein koi video ya image nahi mili. Ho sakta hai ye sirf link/story pin ho." }, 422);
}
async function handleDownload(media) {
  if (!media) return json({ ok: false, error: "media parameter missing hai." }, 400);
  let u; try { u = new URL(media); } catch { return json({ ok: false, error: "Invalid media URL." }, 400); }
  if (!/(^|\.)pinimg\.com$/.test(u.hostname)) return json({ ok: false, error: "Sirf pinimg.com media proxy hota hai." }, 400);
  const r = await fetch(u.toString(), { headers: { "User-Agent": UA, "Referer": "https://www.pinterest.com/" } });
  if (!r.ok) return json({ ok: false, error: "Media fetch fail (HTTP " + r.status + ")." }, 502);
  const name = (u.pathname.split("/").pop() || "pinterest-download").replace(/[^a-zA-Z0-9._-]/g, "_");
  const headers = new Headers(r.headers);
  headers.set("Content-Disposition", 'attachment; filename="pinterest-' + name + '"');
  headers.set("Access-Control-Allow-Origin", "*");
  return new Response(r.body, { status: 200, headers });
}
export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/download") return await handleDownload(url.searchParams.get("media"));
      if (request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        return await handleExtract(body.url || url.searchParams.get("url"));
      }
      return await handleExtract(url.searchParams.get("url"));
    } catch (e) {
      return json({ ok: false, error: "Server error: " + (e && e.message ? e.message : "unknown") }, 500);
    }
  },
};
