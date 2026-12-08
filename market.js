// Market data for the GMGN-style pages: candles, live trades, holders, top traders, trenches, portfolio, wallet activity.
// Sources: GeckoTerminal (free, ~30 req/min) and GMGN OpenAPI (shared public key, very small budget) with short caches.
// Everything degrades gracefully: a failing source returns { items: [], error } instead of throwing where possible.
const SOL = "So11111111111111111111111111111111111111112";
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export function createMarket({ gmgn, cached: cachedRaw, getJson, dsTokens, bestPairs, computeSafety, rpc, remember, forget }) {
  // results carrying an error are kept only briefly so a recovered source is used again soon
  const cached = (key, ttl, fn) => cachedRaw(key, ttl, fn).then((v) => { if (v && v.error && !v.__f) { v.__f = 1; setTimeout(() => forget(key), 6e3); } return v; });
  // ---------- GeckoTerminal limiter (serialize, ~2.2s average budget, pause on 429) ----------
  const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
  let gtPaused = 0, gtLast = 0, gtChain = Promise.resolve();
  const gtTimes = [];
  function gt(path) {
    const run = async () => {
      if (Date.now() < gtPaused) throw new Error("geckoterminal rate-limited");
      const now = Date.now();
      while (gtTimes.length && now - gtTimes[0] > 60e3) gtTimes.shift();
      if (gtTimes.length >= 26) throw new Error("geckoterminal budget used, retry soon");
      const wait = gtLast + 250 - now; if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      gtLast = Date.now(); gtTimes.push(gtLast);
      try { return await getJson(GT + path, { headers: { accept: "application/json;version=20230302" } }, 10000, 1); }
      catch (e) { if (/^429 /.test(e.message)) gtPaused = Date.now() + 20e3; throw e; }
    };
    const p = gtChain.then(run, run); gtChain = p.catch(() => {}); return p;
  }

  // ---------- candles ----------
  const GT_TF = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "1d": ["day", 1] };
  const RES_SEC = { "1s": 1, "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
  const TTL = { "1s": 4e3, "1m": 12e3, "5m": 25e3, "15m": 45e3, "1h": 90e3, "4h": 180e3, "1d": 300e3 };
  async function poolTrades(pair) {
    return cached("gt:trades:" + pair, 5e3, () => gt(`/pools/${pair}/trades`)).then((d) => d?.data || []);
  }
  function tradePrice(a, addr) {
    const toTok = a.to_token_address === addr;
    return { price: num(toTok ? a.price_to_in_usd : a.price_from_in_usd), tok: num(toTok ? a.to_token_amount : a.from_token_amount),
      sol: a.from_token_address === SOL ? num(a.from_token_amount) : a.to_token_address === SOL ? num(a.to_token_amount) : null };
  }
  async function kline(addr, pair, res) {
    if (!ADDR.test(addr || "")) throw bad("invalid token");
    if (pair && !ADDR.test(pair)) throw bad("invalid pair");
    if (!RES_SEC[res]) throw bad("invalid resolution");
    return cached(`kline:${addr}:${pair || ""}:${res}`, TTL[res], async () => {
      const errors = [];
      if (res === "1s") { // built from the latest trades (GMGN 1s candles are Pro-only)
        if (!pair) return { res, source: null, candles: [], error: "no pool for 1s candles" };
        const trades = await poolTrades(pair).catch((e) => { errors.push(e.message); return []; });
        const m = new Map();
        for (const tr of trades.slice().reverse()) {
          const a = tr.attributes || {}; const { price } = tradePrice(a, addr); if (!price) continue;
          const t = Math.floor(Date.parse(a.block_timestamp) / 1000); const v = num(a.volume_in_usd) || 0;
          const c = m.get(t); if (!c) m.set(t, { t, o: price, h: price, l: price, c: price, v }); else { c.h = Math.max(c.h, price); c.l = Math.min(c.l, price); c.c = price; c.v += v; }
        }
        const candles = [...m.values()].sort((a, b) => a.t - b.t);
        return { res, source: "geckoterminal-trades", candles, error: candles.length ? null : errors[0] || "no recent trades" };
      }
      if (pair) {
        try {
          const [tf, agg] = GT_TF[res];
          const d = await gt(`/pools/${pair}/ohlcv/${tf}?aggregate=${agg}&limit=${res === "1d" ? 365 : 300}&currency=usd&token=${addr}`);
          const list = d?.data?.attributes?.ohlcv_list || [];
          if (list.length) return { res, source: "geckoterminal", candles: list.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })).sort((a, b) => a.t - b.t) };
          errors.push("geckoterminal: empty");
        } catch (e) { errors.push("geckoterminal: " + e.message); }
      }
      try {
        const now = Date.now(); const span = RES_SEC[res] * 1000 * 300;
        const d = await gmgn("GET", "/v1/market/token_kline", { chain: "sol", address: addr, resolution: res, from: String(now - span), to: String(now) });
        const list = (d && d.list) || [];
        const candles = list.map((k) => ({ t: Math.floor(k.time / 1000), o: num(k.open), h: num(k.high), l: num(k.low), c: num(k.close), v: num(k.volume) || 0 })).filter((k) => k.o != null);
        if (candles.length) return { res, source: "gmgn", candles };
        errors.push("gmgn: empty");
      } catch (e) { errors.push("gmgn: " + e.message); }
      return { res, source: null, candles: [], error: errors.join("; ") };
    });
  }

  // ---------- live trades ----------
  async function trades(addr, pair) {
    if (!ADDR.test(addr || "") || !ADDR.test(pair || "")) throw bad("invalid token or pair");
    try {
      const list = await poolTrades(pair);
      const items = list.slice(0, 80).map((tr) => {
        const a = tr.attributes || {}; const p = tradePrice(a, addr);
        return { t: Date.parse(a.block_timestamp), side: a.kind === "sell" ? "sell" : "buy", maker: a.tx_from_address, usd: num(a.volume_in_usd), tok: p.tok, sol: p.sol, price: p.price, tx: a.tx_hash };
      });
      return { items, source: "geckoterminal", updated: Date.now() };
    } catch (e) { return { items: [], error: e.message, updated: Date.now() }; }
  }

  // ---------- holders / top traders (GMGN) ----------
  const TAGS = ["dev", "creator", "sniper", "bundler", "smart_degen", "renowned", "rat_trader", "fresh_wallet", "dex_bot", "whale", "kol", "insider", "top_holder", "transfer_in", "bluechip_owner", "photon", "axiom", "gmgn", "bullx", "trojan"];
  function slimWallet(h) {
    const tags = [...new Set([...(h.maker_token_tags || []), ...(h.tags || [])].filter((t) => typeof t === "string"))].slice(0, 6);
    return {
      addr: h.address, pct: num(h.amount_percentage), usd: num(h.usd_value), bal: num(h.balance ?? h.amount_cur), tags,
      name: h.name || h.twitter_name || null, tw: h.twitter_username || null, exchange: h.exchange || null,
      profit: num(h.profit), realized: num(h.realized_profit), unrealized: num(h.unrealized_profit), pnl: num(h.profit_change),
      bought: num(h.history_bought_cost ?? h.buy_volume_cur), sold: num(h.history_sold_income ?? h.sell_volume_cur),
      buys: num(h.buy_tx_count_cur), sells: num(h.sell_tx_count_cur), last: h.last_active_timestamp ? h.last_active_timestamp * 1000 : null,
      sus: !!h.is_suspicious,
    };
  }
  async function holders(addr) {
    if (!ADDR.test(addr || "")) throw bad("invalid token");
    return cached("holders:" + addr, 90e3, async () => {
      try {
        const d = await gmgn("GET", "/v1/market/token_top_holders", { chain: "sol", address: addr, limit: "100" });
        const items = ((d && d.list) || []).map(slimWallet);
        const tagCount = {}; for (const h of items) for (const t of h.tags) tagCount[t] = (tagCount[t] || 0) + 1;
        return { items, tagCount, source: "gmgn", updated: Date.now() };
      } catch (e) {
        // fallback: largest token accounts from RPC (no owner/tags)
        try {
          const [la, sup] = await Promise.all([rpc("getTokenLargestAccounts", [addr]), rpc("getTokenSupply", [addr])]);
          const total = Number(sup?.value?.uiAmount) || 0;
          const items = (la?.value || []).map((x) => ({ addr: x.address, account: true, pct: total ? Number(x.uiAmount) / total : null, bal: Number(x.uiAmount), tags: [] }));
          return { items, tagCount: {}, source: "rpc", note: "GMGN unavailable: showing top token accounts (not owners).", updated: Date.now() };
        } catch (e2) { return { items: [], error: e.message, updated: Date.now() }; }
      }
    });
  }
  async function traders(addr) {
    if (!ADDR.test(addr || "")) throw bad("invalid token");
    return cached("traders:" + addr, 90e3, async () => {
      try {
        const d = await gmgn("GET", "/v1/market/token_top_traders", { chain: "sol", address: addr, limit: "50", order_by: "profit", direction: "desc" });
        const items = ((d && d.list) || []).map(slimWallet).sort((a, b) => (b.profit ?? -1e18) - (a.profit ?? -1e18));
        return { items, source: "gmgn", updated: Date.now() };
      } catch (e) { return { items: [], error: e.message, updated: Date.now() }; }
    });
  }

  // ---------- trenches ----------
  function slimTrench(it) {
    const tw = it.twitter_handle || it.twitter || "";
    const socials = {
      twitter: tw ? (/^https?:/.test(tw) ? tw : /^(x|twitter)\.com\//.test(tw) ? "https://" + tw : `https://x.com/${String(tw).replace(/^@/, "")}`) : null,
      website: it.website ? (/^https?:/.test(it.website) ? it.website : "https://" + it.website) : null,
      telegram: it.telegram ? (/^https?:/.test(it.telegram) ? it.telegram : "https://" + it.telegram) : null,
    };
    let safety = null;
    try { const s = computeSafety({ token: { address: it.address, symbol: it.symbol, name: it.name, socials }, listItem: it }); safety = { score: s.score, level: s.level, fails: s.checks.filter((c) => c.status === "fail").map((c) => c.label).slice(0, 3) }; } catch {}
    return {
      address: it.address, symbol: it.symbol, name: it.name, icon: it.logo || null, created: it.created_timestamp ? it.created_timestamp * 1000 : null,
      completed: it.complete_timestamp ? it.complete_timestamp * 1000 : null,
      mcap: num(it.market_cap), vol24: num(it.volume_24h), liq: num(it.liquidity), holders: num(it.holder_count), swaps: num(it.swaps_24h),
      buys: num(it.buys_24h), sells: num(it.sells_24h), progress: num(it.progress),
      dev: Math.max(num(it.dev_team_hold_rate) || 0, num(it.creator_balance_rate) || 0), top10: num(it.top_10_holder_rate),
      snipers: num(it.top70_sniper_hold_rate), insiders: num(it.suspected_insider_hold_rate), bundler: num(it.bundler_trader_amount_rate),
      smart: num(it.smart_degen_count), kol: num(it.renowned_count), launchpad: it.launchpad_platform || it.launchpad || null,
      socials, safety, devStatus: it.creator_token_status || null, pool: it.pool_address || null, decimals: num(it.decimals),
    };
  }
  async function trenches() {
    return cached("api:trenches", 15e3, async () => {
      const sec = { filters: ["offchain", "onchain"], launchpad_platform_v2: true, limit: 60 };
      try {
        const d = await gmgn("POST", "/v1/trenches", { chain: "sol" }, { version: "v2", new_creation: sec, near_completion: sec, completed: sec });
        for (const k of Object.keys(d || {})) remember(d[k]);
        const col = (k) => ((d && d[k]) || []).map(slimTrench);
        return { new: col("new_creation"), almost: col("near_completion"), migrated: col("completed"), source: "gmgn", updated: Date.now() };
      } catch (e) { return { new: [], almost: [], migrated: [], error: e.message, updated: Date.now() }; }
    });
  }

  // ---------- wallet activity (GMGN) ----------
  function slimAct(a) {
    return {
      t: (a.timestamp || 0) * 1000, side: a.event_type, tx: a.tx_hash, wallet: a.wallet,
      token: a.token?.address, symbol: a.token?.symbol, icon: a.token?.logo || null,
      tok: num(a.token_amount), usd: num(a.cost_usd), price: num(a.price_usd), quote: a.quote_token?.symbol || null, quoteAmt: num(a.quote_amount),
      launchpad: a.launchpad_platform || a.launchpad || null,
    };
  }
  async function activity(wallet) {
    const limit = 100;
    if (!ADDR.test(wallet || "")) throw bad("invalid wallet");
    return cached("act:" + wallet, 20e3, async () => {
      try {
        const d = await gmgn("GET", "/v1/user/wallet_activity", { chain: "sol", wallet_address: wallet, limit: String(limit) });
        const items = ((d && d.activities) || []).map(slimAct).filter((a) => a.side === "buy" || a.side === "sell");
        return { items, source: "gmgn", updated: Date.now() };
      } catch (e) { return { items: [], error: e.message, updated: Date.now() }; }
    });
  }

  // ---------- portfolio ----------
  const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
  async function holdingsRpc(owner) {
    return cached("hold:" + owner, 20e3, async () => {
      const [bal, ...lists] = await Promise.all([rpc("getBalance", [owner]), ...TOKEN_PROGRAMS.map((p) => rpc("getTokenAccountsByOwner", [owner, { programId: p }, { encoding: "jsonParsed", commitment: "confirmed" }]))]);
      const m = new Map();
      for (const l of lists) for (const acc of l?.value || []) {
        const info = acc.account?.data?.parsed?.info; if (!info) continue;
        const amt = info.tokenAmount; if (!amt || amt.amount === "0") continue;
        const o = m.get(info.mint) || { mint: info.mint, raw: 0n, decimals: amt.decimals };
        o.raw += BigInt(amt.amount); m.set(info.mint, o);
      }
      return { sol: bal?.value ?? 0, tokens: [...m.values()].map((x) => ({ ...x, raw: x.raw.toString() })) };
    });
  }
  async function jupPrices(mints) {
    const out = {};
    for (let i = 0; i < mints.length; i += 50) {
      const chunk = mints.slice(i, i + 50);
      try {
        const d = await cachedRaw("jup:price:" + chunk.join(","), 30e3, async () => {
          try { return await getJson("https://api.jup.ag/price/v3?ids=" + chunk.join(",")); }
          catch { return await getJson("https://lite-api.jup.ag/price/v3?ids=" + chunk.join(",")); }
        });
        if (d && typeof d === "object") Object.assign(out, d);
      } catch {}
    }
    return out;
  }
  async function jupMeta(mints) {
    const out = {};
    for (let i = 0; i < Math.min(mints.length, 100); i += 50) {
      const chunk = mints.slice(i, i + 50);
      try {
        const d = await cachedRaw("jup:meta:" + chunk.join(","), 600e3, async () => {
          try { return await getJson("https://api.jup.ag/tokens/v2/search?query=" + chunk.join(",")); }
          catch { return await getJson("https://lite-api.jup.ag/tokens/v2/search?query=" + chunk.join(",")); }
        });
        if (Array.isArray(d)) for (const x of d) if (x && x.id) out[x.id] = { symbol: x.symbol || null, name: x.name || null, icon: x.icon || null };
      } catch {}
    }
    return out;
  }
  async function portfolio(owner) {
    if (!ADDR.test(owner || "")) throw bad("invalid wallet");
    const [h, act] = await Promise.all([holdingsRpc(owner).catch((e) => ({ error: e.message })), activity(owner)]);
    if (h.error) return { error: "Balances unavailable: " + h.error, recent: act.items.slice(0, 30), updated: Date.now() };
    const mints = h.tokens.filter((t) => t.mint !== SOL).map((t) => t.mint).slice(0, 90);
    let pairs = []; try { pairs = bestPairs(await dsTokens(mints)); } catch {}
    const pm = new Map(pairs.map((p) => [p.baseToken.address, p]));
    let solPrice = null; try { const sp = bestPairs(await dsTokens([SOL]))[0]; solPrice = Number(sp?.priceUsd) || null; } catch {}
    // Fallback prices from Jupiter Price v3 (keyless) for anything DexScreener missed
    const missing = mints.filter((m) => !Number(pm.get(m)?.priceUsd));
    if (!solPrice) missing.push(SOL);
    const [jp, jm] = await Promise.all([missing.length ? jupPrices(missing) : {}, jupMeta(mints.filter((m) => !pm.get(m)?.baseToken?.symbol))]);
    if (!solPrice && jp[SOL]) solPrice = jp[SOL].usdPrice || null;
    const flows = new Map(); // token -> { bought, sold, boughtTok, soldTok, n }
    for (const a of act.items) {
      const f = flows.get(a.token) || { bought: 0, sold: 0, boughtTok: 0, soldTok: 0, n: 0 };
      if (a.side === "buy") { f.bought += a.usd || 0; f.boughtTok += a.tok || 0; } else { f.sold += a.usd || 0; f.soldTok += a.tok || 0; }
      f.n++; flows.set(a.token, f);
    }
    const tokens = h.tokens.filter((t) => t.mint !== SOL).map((t) => {
      const p = pm.get(t.mint); const amount = Number(BigInt(t.raw)) / 10 ** t.decimals; const price = Number(p?.priceUsd) || Number(jp[t.mint]?.usdPrice) || null;
      const value = price ? amount * price : null; const f = flows.get(t.mint);
      let pnl = null, pnlPct = null, avg = null;
      if (f && f.bought > 0 && value !== null) { pnl = value + f.sold - f.bought; pnlPct = pnl / f.bought; avg = f.boughtTok ? f.bought / f.boughtTok : null; }
      return { mint: t.mint, raw: t.raw, decimals: t.decimals, amount, price, value, symbol: p?.baseToken?.symbol || jm[t.mint]?.symbol || null, name: p?.baseToken?.name || jm[t.mint]?.name || null, icon: p?.info?.imageUrl || jm[t.mint]?.icon || null,
        h24: p?.priceChange?.h24 ?? null, liq: p?.liquidity?.usd ?? null, pnl, pnlPct, avg, bought: f?.bought ?? null, sold: f?.sold ?? null };
    }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    const total = tokens.reduce((s, t) => s + (t.value || 0), 0) + (solPrice ? (h.sol / 1e9) * solPrice : 0);
    return { sol: h.sol, solPrice, total, tokens, recent: act.items.slice(0, 40), activityError: act.error || null, updated: Date.now(),
      note: "PnL is estimated from your last 100 swaps (GMGN). Tokens bought earlier show no PnL." };
  }

  // ---------- smart money / KOL feed (GMGN) ----------
  async function smart(kind = "smart") {
    const path = kind === "kol" ? "/v1/user/kol" : "/v1/user/smartmoney";
    return cached("smart:" + kind, 20e3, async () => {
      try {
        const d = await gmgn("GET", path, { chain: "sol", limit: "100" });
        const items = ((d && d.list) || []).map((x) => ({
          t: (x.timestamp || 0) * 1000, side: x.side, tx: x.transaction_hash, maker: x.maker, token: x.base_address, symbol: x.base_token?.symbol, icon: x.base_token?.logo || null,
          launchpad: x.base_token?.launchpad || null, usd: num(x.amount_usd), tok: num(x.token_amount), price: num(x.price_usd), open: x.is_open_or_close,
          name: x.maker_info?.name || x.maker_info?.twitter_name || null, tw: x.maker_info?.twitter_username || null, avatar: x.maker_info?.avatar || null, tags: (x.maker_info?.tags || []).slice(0, 4),
        }));
        return { items, source: "gmgn", updated: Date.now() };
      } catch (e) { return { items: [], error: e.message, updated: Date.now() }; }
    });
  }

  async function prices(ids) {
    const mints = [...new Set(String(ids || "").split(",").filter((m) => ADDR.test(m)))].slice(0, 50);
    if (!mints.length) throw bad("no valid ids");
    const d = await jupPrices(mints); const out = {};
    for (const m of mints) out[m] = d[m] && d[m].usdPrice != null ? { price: d[m].usdPrice, h24: d[m].priceChange24h ?? null } : null;
    const miss = mints.filter((m) => !out[m]);
    if (miss.length) { // DexScreener fallback (Jupiter rate-limits shared IPs)
      try { for (const p of bestPairs(await dsTokens(miss))) { const v = Number(p.priceUsd); if (v) out[p.baseToken.address] = { price: v, h24: p.priceChange?.h24 ?? null }; } } catch {}
    }
    return { prices: out, updated: Date.now() };
  }
  return { kline, trades, holders, traders, trenches, activity, portfolio, smart, prices, TAGS };
}
