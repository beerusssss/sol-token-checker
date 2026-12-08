// Anonymous visit / trade analytics. Logs single-line JSON to stdout (Render app logs) and keeps
// today's counts in memory (reset on restart/sleep). Never logs raw IPs, user agents or wallet addresses.
import crypto from "node:crypto";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const STATS_TOKEN = process.env.STATS_TOKEN || "";
// Secret used for the daily visitor salt. With STATS_TOKEN set, visitor ids stay stable across restarts.
const SECRET = STATS_TOKEN || crypto.randomBytes(32).toString("hex");

const BOT_RE = /bot\b|bot\/|bot;|crawl|spider|slurp|preview|facebookexternalhit|curl\/|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|java\/|libwww|scrapy|headless|phantomjs|lighthouse|pagespeed|pingdom|uptimerobot|statuscake|betteruptime|site24x7|monitor|healthcheck|health-check|render-health|kube-probe|axios\/|node-fetch|undici|postman|insomnia|^mozilla\/5\.0 \(compatible/i;

const dayOf = (d = new Date()) => d.toISOString().slice(0, 10);

export function clientIp(req) {
  const h = req.headers;
  const cf = h["cf-connecting-ip"];
  if (cf) return String(cf).trim();
  const xff = h["x-forwarded-for"];
  if (xff) return String(xff).split(",")[0].trim();
  return req.socket?.remoteAddress || "";
}
export function visitorId(req, day = dayOf()) {
  const salt = crypto.createHmac("sha256", SECRET).update("solscope-visit-salt:" + day).digest();
  const ua = String(req.headers["user-agent"] || "");
  return crypto.createHmac("sha256", salt).update(clientIp(req) + "\n" + ua).digest("hex").slice(0, 12);
}
export function isBot(req) {
  const ua = String(req.headers["user-agent"] || "").trim();
  if (!ua) return true;
  return BOT_RE.test(ua);
}
function country(req) {
  const h = req.headers;
  const c = String(h["cf-ipcountry"] || h["x-vercel-ip-country"] || h["x-country-code"] || h["x-render-country"] || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return null;
  return c;
}
function device(req, tgHint, standaloneHint) {
  const ua = String(req.headers["user-agent"] || "");
  if (tgHint || /telegram/i.test(ua)) return "telegram";
  const mob = /mobile|android|iphone|ipod|ipad|tablet/i.test(ua) || String(req.headers["sec-ch-ua-mobile"] || "") === "?1";
  if (standaloneHint) return mob ? "mobile-pwa" : "desktop-pwa";
  return mob ? "mobile" : "desktop";
}
function refHost(ref) {
  try {
    if (!ref) return null;
    const host = new URL(String(ref)).hostname.toLowerCase().slice(0, 100);
    return host || null;
  } catch { return null; }
}
// Keep only the route shape: path + hash, no query strings (Phantom returns ?phantom=..&t=..), token mints masked.
export function cleanRoute(r) {
  let s = String(r || "/").slice(0, 300);
  const hi = s.indexOf("#");
  let p = hi >= 0 ? s.slice(0, hi) : s, h = hi >= 0 ? s.slice(hi) : "";
  p = p.split("?")[0]; h = h.split("?")[0];
  s = (p || "/") + h;
  s = s.replace(/[1-9A-HJ-NP-Za-km-z]{32,44}/g, (m) => (m.length >= 32 ? "<addr>" : m));
  s = s.replace(/[^\w\-./#<>]/g, "");
  if (s.startsWith("/s/")) s = "/s/<query>";
  return s.slice(0, 80) || "/";
}

// ---------- in-memory daily stats ----------
let stats = null;
function fresh(day) {
  return {
    day, since: new Date().toISOString(),
    visitors: new Set(), sessions: 0, pageViews: 0,
    devices: {}, countries: {}, routes: {}, referrers: {},
    trades: { quotes: 0, swaps: 0, buy: 0, sell: 0, feeApplied: 0, solBuckets: {} },
  };
}
function today() {
  const d = dayOf();
  if (!stats || stats.day !== d) stats = fresh(d);
  return stats;
}
const bump = (o, k) => { if (k == null) k = "unknown"; o[k] = (o[k] || 0) + 1; };

// de-dupe identical visit (same visitor + route + kind) within 15s
const recent = new Map();
function dup(key) {
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 15_000) recent.delete(k);
  if (recent.has(key)) return true;
  recent.set(key, now);
  return false;
}

export function logVisit(req, { route, kind = "session", ref, tg = false, standalone = false } = {}) {
  if (isBot(req)) return false;
  const s = today();
  const visitor = visitorId(req, s.day);
  const r = cleanRoute(route);
  const k = kind === "page" ? "page" : "session";
  if (dup(`${visitor}|${r}|${k}`)) return false;
  const dev = device(req, tg, standalone);
  const c = country(req);
  const rh = refHost(ref ?? req.headers.referer);
  s.visitors.add(visitor);
  if (k === "session") s.sessions++;
  s.pageViews++;
  bump(s.devices, dev); bump(s.routes, r);
  if (c) bump(s.countries, c);
  if (rh && !/onrender\.com$/.test(rh)) bump(s.referrers, rh);
  console.log("[visit] " + JSON.stringify({ ts: new Date().toISOString(), visitor, kind: k, route: r, device: dev, ref: rh, country: c }));
  return true;
}

export function solBucket(lamports) {
  const sol = Number(lamports) / 1e9;
  if (!isFinite(sol) || sol <= 0) return "unknown";
  if (sol < 0.1) return "<0.1";
  if (sol < 0.5) return "0.1-0.5";
  if (sol < 1) return "0.5-1";
  if (sol < 5) return "1-5";
  if (sol < 10) return "5-10";
  return ">=10";
}

// event: "quote" | "swap" (swap-tx built)
export function logTrade(req, event, { side, mint, solLamports, fee }) {
  if (isBot(req)) return false;
  const s = today();
  side = side === "sell" ? "sell" : "buy";
  const bucket = solBucket(solLamports);
  const feeOn = !!fee;
  if (event === "quote") s.trades.quotes++;
  else if (event === "swap") { s.trades.swaps++; s.trades[side]++; if (feeOn) s.trades.feeApplied++; bump(s.trades.solBuckets, bucket); }
  console.log("[trade] " + JSON.stringify({ ts: new Date().toISOString(), event, side, mint: String(mint || "").slice(0, 44), sol: bucket, fee: feeOn }));
  return true;
}

// Extract side / token mint / SOL size / fee from a Jupiter quoteResponse (used for swap builds).
export function tradeInfoFromQuote(q) {
  if (!q) return { side: "buy", mint: "", solLamports: 0, fee: false };
  const buy = q.inputMint === SOL_MINT;
  return {
    side: buy ? "buy" : "sell",
    mint: buy ? q.outputMint : q.inputMint,
    solLamports: buy ? q.inAmount : q.outAmount,
    fee: Number(q.platformFee?.feeBps || 0) > 0,
  };
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}
export function statsAuthorized(req) {
  if (!STATS_TOKEN) return false;
  const h = req.headers.authorization || "";
  const bearer = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  const x = req.headers["x-stats-token"] || "";
  return (!!bearer && safeEqual(bearer, STATS_TOKEN)) || (!!x && safeEqual(x, STATS_TOKEN));
}
export function statsConfigured() { return !!STATS_TOKEN; }
const top = (o, n = 15) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
export function statsSnapshot() {
  const s = today();
  return {
    day: s.day, tz: "UTC", countingSince: s.since,
    uniqueVisitors: s.visitors.size, sessions: s.sessions, pageViews: s.pageViews,
    devices: top(s.devices), countries: top(s.countries), routes: top(s.routes), referrers: top(s.referrers),
    trades: { ...s.trades, solBuckets: top(s.trades.solBuckets) },
    note: "In-memory counts for the current UTC day; they reset when the instance restarts or sleeps. Render app logs keep every [visit] / [trade] line.",
  };
}
