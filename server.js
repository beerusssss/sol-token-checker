// Sol Token Checker — tiny Node server: static files + cached proxy to DexScreener, GMGN OpenAPI and RugCheck.
// No private keys. GMGN uses its documented PUBLIC test key (override with GMGN_API_KEY env).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import dns from "node:dns";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { computeSafety } from "./safety.js";
import * as trade from "./trade.js";
import * as analytics from "./analytics.js";
import * as limit from "./limit.js";
import { createMarket } from "./market.js";

dns.setDefaultResultOrder("ipv4first");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const GMGN_KEY = process.env.GMGN_API_KEY || "gmgn_solbscbaseethmonadtron";
const GMGN_HOST = "https://openapi.gmgn.ai";
const DS = "https://api.dexscreener.com";
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// ---------- cache ----------
const cache = new Map(); // key -> {t, ttl, v, p}
async function cached(key, ttlMs, fn) {
  const c = cache.get(key);
  const now = Date.now();
  if (c && c.v !== undefined && now - c.t < ttlMs) return c.v;
  if (c && c.p) return c.p;
  const p = (async () => {
    try {
      const v = await fn();
      cache.set(key, { t: Date.now(), v });
      return v;
    } catch (e) {
      // serve stale on error
      if (c && c.v !== undefined) { cache.set(key, { t: c.t, v: c.v }); return c.v; }
      cache.delete(key);
      throw e;
    }
  })();
  cache.set(key, { ...(c || {}), p });
  return p;
}
setInterval(() => { const now = Date.now(); for (const [k, c] of cache) if (c.t && now - c.t > 30 * 60e3) cache.delete(k); }, 5 * 60e3).unref();

async function getJson(url, opts = {}, timeout = 12000, tries = 2) {
  try { return await getJsonOnce(url, opts, timeout); }
  catch (e) { if (tries <= 1 || /^4\d\d /.test(e.message) && !/^429 /.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 500)); return getJson(url, opts, timeout, tries - 1); }
}
async function getJsonOnce(url, opts = {}, timeout = 12000) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal, headers: { "accept": "application/json", "user-agent": "sol-token-checker/1.0", ...(opts.headers || {}) } });
    if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
    return await r.json();
  } finally { clearTimeout(tm); }
}

// ---------- GMGN (same auth as gmgn-cli "exist" routes: X-APIKEY + timestamp + client_id) ----------
let gmgnPausedUntil = 0;
const gmgnStatus = { ok: 0, fail: 0, lastError: "" };
let gmgnInflight = 0; const gmgnQueue = [];
// The public key is shared and strictly rate-limited: run GMGN calls one at a time with a small gap.
const GMGN_GAP_MS = Number(process.env.GMGN_GAP_MS || 700);
let gmgnLast = 0;
async function gmgnSlot() {
  if (gmgnInflight >= 1) await new Promise(r => gmgnQueue.push(r));
  gmgnInflight++;
  const wait = gmgnLast + GMGN_GAP_MS - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
function gmgnRelease() { gmgnLast = Date.now(); gmgnInflight--; const n = gmgnQueue.shift(); if (n) n(); }
async function gmgn(method, subPath, query = {}, body = null) {
  if (Date.now() < gmgnPausedUntil) throw new Error("gmgn rate-limited");
  await gmgnSlot();
  try {
    const q = new URLSearchParams({ ...query, timestamp: String(Math.floor(Date.now() / 1000)), client_id: crypto.randomUUID() });
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 12000);
    let r;
    try {
      r = await fetch(`${GMGN_HOST}${subPath}?${q}`, { method, signal: ctl.signal, body: body ? JSON.stringify(body) : undefined,
        headers: { "X-APIKEY": GMGN_KEY, "Content-Type": "application/json", "User-Agent": "gmgn-cli/1.7.3" } });
    } finally { clearTimeout(tm); }
    if (r.status === 429) {
      const reset = Number(r.headers.get("x-ratelimit-reset")) || 0;
      const until = reset > 1e9 ? reset * 1000 + 500 : Date.now() + 5e3;
      gmgnPausedUntil = Math.min(until, Date.now() + 60e3);
      gmgnStatus.lastRateLimit = { at: new Date().toISOString(), resetHeader: r.headers.get("x-ratelimit-reset"), pausedMs: gmgnPausedUntil - Date.now() };
      throw new Error("gmgn 429");
    }
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || (d.code !== undefined && d.code !== 0)) throw new Error(`gmgn ${r.status} ${d && (d.msg || d.message || d.code)}`);
    gmgnStatus.ok++;
    let out = d;
    while (out && typeof out === "object" && !Array.isArray(out) && "data" in out && "code" in out) {
      if (out.code !== 0 && out.code !== undefined) throw new Error(`gmgn code ${out.code} ${out.message || ""}`);
      out = out.data;
    }
    return out;
  } catch (e) { gmgnStatus.fail++; gmgnStatus.lastError = String(e.message || e).slice(0, 120); throw e; }
  finally { gmgnRelease(); }
}
const safe = (p) => p.then(v => v, () => null);

// GMGN lists (carry social fields like follower count / rename count used by the X check)
const socialMap = new Map(); // address -> list item with social fields
function remember(items) { for (const it of items || []) if (it && it.address) socialMap.set(it.address, { ...(socialMap.get(it.address) || {}), ...it, _seen: Date.now() }); }
async function gmgnTrenches() {
  return cached("gmgn:trenches", 60e3, async () => {
    const sec = { filters: ["offchain", "onchain"], launchpad_platform_v2: true, limit: 60 };
    const d = await gmgn("POST", "/v1/trenches", { chain: "sol" }, { version: "v2", new_creation: sec, near_completion: sec, completed: sec });
    for (const k of Object.keys(d || {})) remember(d[k]);
    return d;
  });
}
async function gmgnRank(interval = "1h") {
  return cached("gmgn:rank:" + interval, 60e3, async () => {
    const d = await gmgn("GET", "/v1/market/rank", { chain: "sol", interval, limit: "60" });
    const r = Array.isArray(d) ? d : (d && d.rank) || [];
    remember(r); return r;
  });
}

// ---------- DexScreener ----------
async function dsTokens(addrs) {
  const out = [];
  for (let i = 0; i < addrs.length; i += 30) {
    const chunk = addrs.slice(i, i + 30);
    try {
      const d = await cached("ds:tokens:" + chunk.join(","), 45e3, () => getJson(`${DS}/tokens/v1/solana/${chunk.join(",")}`));
      if (Array.isArray(d)) out.push(...d);
    } catch (e) { console.warn("dexscreener tokens failed:", e.message); }
  }
  return out;
}
const pairWeight = (p) => Math.max(p?.liquidity?.usd || 0, p?.volume?.h24 || 0) + (p?.marketCap ? 1 : 0);
const clean = (x) => (x == null ? x : String(x).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim());
function bestPairs(pairs) { // one pair per base token, highest liquidity
  const m = new Map();
  for (const p of pairs) {
    if (!p || p.chainId !== "solana") continue;
    const a = p.baseToken && p.baseToken.address; if (!a) continue;
    const o = m.get(a);
    if (!o || pairWeight(p) > pairWeight(o)) m.set(a, p);
  }
  return [...m.values()];
}
function slimPair(p, extra = {}) {
  return {
    address: p.baseToken?.address, pair: p.pairAddress, dex: p.dexId, name: clean(p.baseToken?.name), symbol: clean(p.baseToken?.symbol),
    quote: p.quoteToken?.symbol, icon: p.info?.imageUrl || null, price: Number(p.priceUsd) || null,
    m5: p.priceChange?.m5 ?? null, h1: p.priceChange?.h1 ?? null, h6: p.priceChange?.h6 ?? null, h24: p.priceChange?.h24 ?? null,
    vol24: p.volume?.h24 ?? null, vol1: p.volume?.h1 ?? null, liq: p.liquidity?.usd ?? null, mcap: p.marketCap ?? p.fdv ?? null, fdv: p.fdv ?? null,
    buys24: p.txns?.h24?.buys ?? null, sells24: p.txns?.h24?.sells ?? null, created: p.pairCreatedAt || null, boosts: p.boosts?.active || 0,
    ...extra,
  };
}
function quickFlags(addr) { // cheap list-level flags from GMGN list fields if we have them
  const g = socialMap.get(addr); if (!g) return null;
  const t = (v) => v === true || v === 1 || v === "1" || v === "true";
  const flags = [];
  if (g.renounced_mint !== undefined && !t(g.renounced_mint)) flags.push("mint");
  if (g.renounced_freeze_account !== undefined && !t(g.renounced_freeze_account)) flags.push("freeze");
  const top10 = Number(g.top_10_holder_rate); if (top10 > 0.25) flags.push("top10");
  const dev = Math.max(Number(g.dev_team_hold_rate) || 0, Number(g.creator_balance_rate) || 0); if (dev > 0.03) flags.push("dev");
  return { flags, holders: Number(g.holder_count) || null };
}

// ---------- API handlers ----------
async function apiTrending() {
  return cached("api:trending", 45e3, async () => {
    const [boostTop, boostLatest, rank] = await Promise.all([
      safe(cached("ds:boosts:top", 60e3, () => getJson(`${DS}/token-boosts/top/v1`))),
      safe(cached("ds:boosts:latest", 60e3, () => getJson(`${DS}/token-boosts/latest/v1`))),
      safe(gmgnRank("1h")),
    ]);
    const addrs = [];
    const add = (a) => { if (a && SOL_ADDR.test(a) && !addrs.includes(a)) addrs.push(a); };
    (rank || []).slice(0, 40).forEach(x => add(x.address));
    (boostTop || []).filter(x => x.chainId === "solana").forEach(x => add(x.tokenAddress));
    (boostLatest || []).filter(x => x.chainId === "solana").forEach(x => add(x.tokenAddress));
    const pairs = bestPairs(await dsTokens(addrs.slice(0, 90)));
    const rankPos = new Map((rank || []).map((x, i) => [x.address, i]));
    const list = pairs.map(p => slimPair(p, { rank: rankPos.has(p.baseToken.address) ? rankPos.get(p.baseToken.address) : 999, q: quickFlags(p.baseToken.address) }));
    list.sort((a, b) => (a.rank - b.rank) || ((b.vol24 || 0) - (a.vol24 || 0)));
    if (!rank) setTimeout(() => cache.delete("api:trending"), 8e3); // retry GMGN soon
    return { updated: Date.now(), sources: { gmgnRank: !!rank, dsBoosts: !!boostTop }, items: list };
  });
}
async function apiNew() {
  return cached("api:new", 45e3, async () => {
    const [profiles, tr] = await Promise.all([
      safe(cached("ds:profiles", 60e3, () => getJson(`${DS}/token-profiles/latest/v1`))),
      safe(gmgnTrenches()),
    ]);
    const addrs = [];
    const add = (a) => { if (a && SOL_ADDR.test(a) && !addrs.includes(a)) addrs.push(a); };
    ((tr && tr.completed) || []).forEach(x => add(x.address));
    (profiles || []).filter(x => x.chainId === "solana").forEach(x => add(x.tokenAddress));
    ((tr && tr.near_completion) || []).slice(0, 20).forEach(x => add(x.address));
    const pairs = bestPairs(await dsTokens(addrs.slice(0, 90)));
    const list = pairs.map(p => slimPair(p, { q: quickFlags(p.baseToken.address) }));
    list.sort((a, b) => (b.created || 0) - (a.created || 0));
    if (!tr) setTimeout(() => cache.delete("api:new"), 8e3);
    return { updated: Date.now(), sources: { gmgnTrenches: !!tr, dsProfiles: !!profiles }, items: list };
  });
}
async function apiSearch(q) {
  q = (q || "").trim().slice(0, 80);
  if (!q) return { items: [] };
  if (SOL_ADDR.test(q)) {
    const pairs = await cached("ds:tp:" + q, 30e3, () => getJson(`${DS}/token-pairs/v1/solana/${q}`)).catch(() => []);
    let items = bestPairs(pairs || []).map(p => slimPair(p));
    if (!items.length) { // maybe it's a pair address
      const d = await cached("ds:pair:" + q, 30e3, () => getJson(`${DS}/latest/dex/pairs/solana/${q}`)).catch(() => null);
      items = bestPairs((d && d.pairs) || []).map(p => slimPair(p));
    }
    return { items };
  }
  const d = await cached("ds:search:" + q.toLowerCase(), 30e3, () => getJson(`${DS}/latest/dex/search?q=${encodeURIComponent(q)}`));
  const items = bestPairs(((d && d.pairs) || []).filter(p => p.chainId === "solana")).map(p => slimPair(p));
  items.sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0) || (b.liq || 0) - (a.liq || 0));
  return { items: items.slice(0, 30) };
}
async function apiToken(addr) {
  if (!SOL_ADDR.test(addr)) throw Object.assign(new Error("invalid address"), { status: 400 });
  return cached("api:token:" + addr, 40e3, async () => {
    const [pairs, info, sec, rc] = await Promise.all([
      cached("ds:tp:" + addr, 30e3, () => getJson(`${DS}/token-pairs/v1/solana/${addr}`)).catch(() => []),
      safe(cached("gmgn:info:" + addr, 60e3, () => gmgn("GET", "/v1/token/info", { chain: "sol", address: addr }))),
      safe(cached("gmgn:sec:" + addr, 60e3, () => gmgn("GET", "/v1/token/security", { chain: "sol", address: addr }))),
      safe(cached("rc:" + addr, 120e3, () => getJson(`https://api.rugcheck.xyz/v1/tokens/${addr}/report/summary`, {}, 10000))),
    ]);
    const all = (pairs || []).filter(p => p.chainId === "solana" && p.baseToken?.address === addr);
    all.sort((a, b) => pairWeight(b) - pairWeight(a));
    const main = all[0] || null;
    if (!main && !info) throw Object.assign(new Error("token not found"), { status: 404 });
    const listItem = socialMap.get(addr) || null;
    const link = info?.link || {};
    const ds = main?.info || {};
    const socials = { twitter: null, telegram: null, website: null };
    for (const s of ds.socials || []) { if (s.type === "twitter" && !socials.twitter) socials.twitter = s.url; if (s.type === "telegram" && !socials.telegram) socials.telegram = s.url; }
    if (ds.websites && ds.websites[0]) socials.website = ds.websites[0].url;
    const tw = link.twitter_username || listItem?.twitter || listItem?.twitter_username || "";
    if (!socials.twitter && tw) socials.twitter = /^https?:/.test(tw) ? tw : `https://x.com/${tw.replace(/^@/, "")}`;
    socials.telegram = socials.telegram || link.telegram || listItem?.telegram || null;
    socials.website = socials.website || link.website || listItem?.website || null;
    const token = {
      address: addr,
      name: clean(main?.baseToken?.name || info?.name), symbol: clean(main?.baseToken?.symbol || info?.symbol),
      icon: ds.imageUrl || info?.logo || null, header: ds.header || null,
      price: Number(main?.priceUsd) || Number(info?.price?.price) || null,
      mcap: main?.marketCap ?? (Number(info?.price?.price) && Number(info?.circulating_supply) ? Number(info.price.price) * Number(info.circulating_supply) : null), fdv: main?.fdv ?? null, liq: main?.liquidity?.usd || Number(info?.liquidity) || null,
      change: main?.priceChange || {}, volume: main?.volume || {}, txns: main?.txns || {},
      holders: Number(info?.holder_count) || Number(listItem?.holder_count) || null,
      created: main?.pairCreatedAt || (info?.creation_timestamp ? info.creation_timestamp * 1000 : null),
      launchpad: info?.launchpad_platform || info?.launchpad || null,
      launchpadStatus: info?.launchpad_status ?? null, progress: info?.launchpad_progress ?? null,
      mainPair: main ? { address: main.pairAddress, dex: main.dexId, quote: main.quoteToken?.symbol, url: main.url } : null,
      pairs: all.slice(0, 8).map(p => ({ address: p.pairAddress, dex: p.dexId, quote: p.quoteToken?.symbol, liq: p.liquidity?.usd ?? null, vol24: p.volume?.h24 ?? null, price: Number(p.priceUsd) || null, url: p.url })),
      socials,
      creator: info?.dev?.creator_address || null,
      decimals: Number.isFinite(Number(info?.decimals)) && info?.decimals !== null ? Number(info.decimals) : await trade.mintDecimals(addr).catch(() => null),
    };
    const safety = computeSafety({ token, info, sec, rc, listItem, mainPair: main });
    if (!main || !info || !sec) setTimeout(() => cache.delete("api:token:" + addr), 8e3); // partial data: refetch soon
    return { token, safety, sources: { dexscreener: !!main, gmgnInfo: !!info, gmgnSecurity: !!sec, rugcheck: !!rc, gmgnSocialList: !!listItem }, updated: Date.now() };
  });
}

const market = createMarket({ gmgn, cached, getJson, dsTokens, bestPairs, computeSafety, rpc: trade.rpc, remember, forget: (k) => cache.delete(k) });
// ---------- HTTP ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json" };
function send(res, code, body, type = "application/json; charset=utf-8", extra = {}) {
  res.writeHead(code, { "content-type": type, "x-content-type-options": "nosniff", ...extra });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on("data", (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error("body too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { reject(Object.assign(new Error("invalid JSON"), { status: 400 })); } });
    req.on("error", reject);
  });
}
const NOSTORE = { "cache-control": "no-store" };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname === "/healthz") return send(res, 200, { ok: true, fee: (({ enabled, bps, reason }) => ({ enabled, bps, reason }))(trade.feeStatus()), gmgn: { ...gmgnStatus, pausedFor: Math.max(0, gmgnPausedUntil - Date.now()) }, uptime: process.uptime() | 0 });
    if (u.pathname === "/api/visit" && req.method === "POST") {
      const b = await readBody(req, 2_000).catch(() => ({}));
      analytics.logVisit(req, { route: b.route, kind: b.kind, ref: b.ref, tg: !!b.tg, standalone: !!b.standalone });
      res.writeHead(204, { "cache-control": "no-store" }); return res.end();
    }
    if (u.pathname === "/api/stats") {
      if (!analytics.statsConfigured()) return send(res, 404, { error: "not found" }, undefined, NOSTORE);
      if (!analytics.statsAuthorized(req)) return send(res, 401, { error: "unauthorized" }, undefined, NOSTORE);
      return send(res, 200, analytics.statsSnapshot(), undefined, NOSTORE);
    }
    if (u.pathname === "/api/kline") return send(res, 200, await market.kline(u.searchParams.get("addr"), u.searchParams.get("pair"), u.searchParams.get("res") || "15m"), undefined, { "cache-control": "public, max-age=3" });
    if (u.pathname === "/api/trades") return send(res, 200, await market.trades(u.searchParams.get("addr"), u.searchParams.get("pair")), undefined, { "cache-control": "public, max-age=3" });
    if (u.pathname === "/api/holders") return send(res, 200, await market.holders(u.searchParams.get("addr")), undefined, { "cache-control": "public, max-age=30" });
    if (u.pathname === "/api/traders") return send(res, 200, await market.traders(u.searchParams.get("addr")), undefined, { "cache-control": "public, max-age=30" });
    if (u.pathname === "/api/trenches") return send(res, 200, await market.trenches(), undefined, { "cache-control": "public, max-age=5" });
    if (u.pathname === "/api/wallet/activity") return send(res, 200, await market.activity(u.searchParams.get("addr")), undefined, NOSTORE);
    if (u.pathname === "/api/portfolio") return send(res, 200, await market.portfolio(u.searchParams.get("owner")), undefined, NOSTORE);
    if (u.pathname === "/api/price") return send(res, 200, await market.prices(u.searchParams.get("ids")), undefined, { "cache-control": "public, max-age=10" });
    if (u.pathname === "/api/smart") return send(res, 200, await market.smart(u.searchParams.get("kind") === "kol" ? "kol" : "smart"), undefined, { "cache-control": "public, max-age=10" });
    if (u.pathname === "/api/trending") return send(res, 200, await apiTrending(), undefined, { "cache-control": "public, max-age=20" });
    if (u.pathname === "/api/new") return send(res, 200, await apiNew(), undefined, { "cache-control": "public, max-age=20" });
    if (u.pathname === "/api/search") return send(res, 200, await apiSearch(u.searchParams.get("q")), undefined, { "cache-control": "public, max-age=20" });
    if (u.pathname === "/api/rpc" && req.method === "POST") return send(res, 200, await trade.rpcProxy(await readBody(req)), undefined, NOSTORE);
    if (u.pathname === "/api/trade/fee-status") { const f = req.method === "POST" ? await trade.recheckFee() : trade.feeStatus(); return send(res, 200, { enabled: f.enabled, bps: f.bps, wallet: f.wallet, account: f.wallet ? trade.ataOf(f.wallet, trade.SOL_MINT) : null, reason: f.reason }, undefined, NOSTORE); }
    if (u.pathname === "/api/trade/config") { const f = trade.feeStatus(); return send(res, 200, { fee: { enabled: f.enabled, bps: f.bps, reason: f.reason }, solMint: trade.SOL_MINT }, undefined, NOSTORE); }
    if (u.pathname === "/api/trade/quote") {
      const side = u.searchParams.get("side") === "sell" ? "sell" : "buy";
      const r = await trade.quote({ side: u.searchParams.get("side"), mint: u.searchParams.get("mint"), amount: u.searchParams.get("amount"), slippage: u.searchParams.get("slippage"), user: u.searchParams.get("user") });
      try { analytics.logTrade(req, "quote", { side, mint: u.searchParams.get("mint"), solLamports: side === "buy" ? r.quote.inAmount : r.quote.outAmount, fee: r.fee?.enabled }); } catch {}
      return send(res, 200, r, undefined, NOSTORE);
    }
    if (u.pathname === "/api/trade/balances") return send(res, 200, await trade.balances(u.searchParams.get("owner"), u.searchParams.get("mint")), undefined, NOSTORE);
    if (u.pathname === "/api/trade/swap" && req.method === "POST") {
      const b = await readBody(req); const r = await trade.buildSwap(b);
      try { analytics.logTrade(req, "swap", analytics.tradeInfoFromQuote(b.quoteResponse)); } catch {}
      return send(res, 200, r, undefined, NOSTORE);
    }
    if (u.pathname === "/api/limit/create" && req.method === "POST") {
      const b = await readBody(req); const r = await limit.create(b); limit.forgetOrders(b.maker);
      try { analytics.logTrade(req, "limit", { side: b.side, mint: b.mint, solLamports: b.side === "buy" ? b.makingAmount : b.takingAmount, fee: false }); } catch {}
      return send(res, 200, r, undefined, NOSTORE);
    }
    if (u.pathname === "/api/limit/cancel" && req.method === "POST") { const b = await readBody(req); const r = await limit.cancel(b); limit.forgetOrders(b.maker); return send(res, 200, r, undefined, NOSTORE); }
    if (u.pathname === "/api/limit/orders") return send(res, 200, await limit.orders(u.searchParams.get("user"), u.searchParams.get("status")), undefined, NOSTORE);
    if (u.pathname === "/api/trade/simulate" && req.method === "POST") { const b = await readBody(req); return send(res, 200, await trade.simulate(b.tx), undefined, NOSTORE); }
    if (u.pathname === "/api/trade/send" && req.method === "POST") { const b = await readBody(req); return send(res, 200, await trade.send(b.tx), undefined, NOSTORE); }
    if (u.pathname === "/api/tokens") {
      const ids = (u.searchParams.get("ids") || "").split(",").filter((a) => SOL_ADDR.test(a)).slice(0, 60);
      const items = ids.length ? bestPairs(await dsTokens(ids)).map((p) => slimPair(p, { q: quickFlags(p.baseToken.address) })) : [];
      return send(res, 200, { items }, undefined, { "cache-control": "public, max-age=20" });
    }
    if (u.pathname.startsWith("/api/token/")) return send(res, 200, await apiToken(decodeURIComponent(u.pathname.slice(11))), undefined, { "cache-control": "public, max-age=20" });
    if (u.pathname.startsWith("/api/")) return send(res, 404, { error: "not found" });
    if (u.pathname === "/.well-known/assetlinks.json") return fs.readFile(path.join(__dirname, "public", ".well-known", "assetlinks.json"), (e, b) => e ? send(res, 404, { error: "not found" }) : send(res, 200, b, "application/json", { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" }));
    if (u.pathname === "/privacy" || u.pathname === "/privacy/") return fs.readFile(path.join(__dirname, "public", "privacy.html"), (e, b) => e ? send(res, 404, "not found", "text/plain") : send(res, 200, b, MIME[".html"], { "cache-control": "no-cache" }));
    if (u.pathname === "/sw.js") return fs.readFile(path.join(__dirname, "public", "sw.js"), (e, b) => send(res, 200, b, MIME[".js"], { "cache-control": "no-cache", "service-worker-allowed": "/" }));
    // static
    let p = u.pathname === "/" ? "/index.html" : u.pathname;
    const fp = path.join(__dirname, "public", path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    if (!fp.startsWith(path.join(__dirname, "public"))) return send(res, 403, "forbidden", "text/plain");
    fs.readFile(fp, (err, buf) => {
      if (err) { // SPA fallback
        return fs.readFile(path.join(__dirname, "public", "index.html"), (e2, b2) => e2 ? send(res, 404, "not found", "text/plain") : send(res, 200, b2, MIME[".html"], { "cache-control": "no-cache" }));
      }
      send(res, 200, buf, MIME[path.extname(fp)] || "application/octet-stream", { "cache-control": p.endsWith(".html") ? "no-cache" : "public, max-age=300" });
    });
  } catch (e) {
    send(res, e.status || 502, { error: String(e.message || e).slice(0, 200) });
  }
});
server.listen(PORT, () => console.log(`sol-token-checker listening on :${PORT}`));
// warm caches so first visitor is fast
setTimeout(async () => { await apiTrending().catch(() => {}); await apiNew().catch(() => {}); }, 500);
