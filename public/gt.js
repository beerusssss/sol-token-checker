// Browser-side GeckoTerminal fallback. Render's shared server IP is often rate-limited by GeckoTerminal;
// each visitor's own IP has its own free budget (~30 calls/min), and the API allows CORS.
const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
const SOL = "So11111111111111111111111111111111111111112";
const n = (x) => (x == null || x === "" || isNaN(Number(x)) ? null : Number(x));
const memo = new Map(); let pausedUntil = 0;
async function gt(path, ttl = 5000) {
  const hit = memo.get(path); if (hit && Date.now() - hit.at < ttl) return hit.p;
  if (Date.now() < pausedUntil) throw new Error("busy");
  const p = fetch(GT + path, { headers: { accept: "application/json;version=20230302" } }).then(async (r) => { if (r.status === 429) { pausedUntil = Date.now() + 20000; throw new Error("busy"); } if (!r.ok) throw new Error("gt " + r.status); return r.json(); });
  memo.set(path, { at: Date.now(), p }); p.catch(() => memo.delete(path)); if (memo.size > 40) memo.delete(memo.keys().next().value);
  return p;
}
function tp(a, addr) {
  const toTok = a.to_token_address === addr;
  return { price: n(toTok ? a.price_to_in_usd : a.price_from_in_usd), tok: n(toTok ? a.to_token_amount : a.from_token_amount), sol: a.from_token_address === SOL ? n(a.from_token_amount) : a.to_token_address === SOL ? n(a.to_token_amount) : null };
}
export async function gtTrades(addr, pair) {
  const d = await gt(`/pools/${pair}/trades`);
  return (d.data || []).slice(0, 80).map((tr) => { const a = tr.attributes || {}; const p = tp(a, addr); return { t: Date.parse(a.block_timestamp), side: a.kind === "sell" ? "sell" : "buy", maker: a.tx_from_address, usd: n(a.volume_in_usd), tok: p.tok, sol: p.sol, price: p.price, tx: a.tx_hash }; });
}
const TF = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "1d": ["day", 1] };
export async function gtKline(addr, pair, res) {
  if (res === "1s") {
    const d = await gt(`/pools/${pair}/trades`); const m = new Map();
    for (const tr of (d.data || []).slice().reverse()) {
      const a = tr.attributes || {}; const { price } = tp(a, addr); if (!price) continue;
      const t = Math.floor(Date.parse(a.block_timestamp) / 1000); const v = n(a.volume_in_usd) || 0; const c = m.get(t);
      if (!c) m.set(t, { t, o: price, h: price, l: price, c: price, v }); else { c.h = Math.max(c.h, price); c.l = Math.min(c.l, price); c.c = price; c.v += v; }
    }
    return { source: "geckoterminal-trades", candles: [...m.values()].sort((a, b) => a.t - b.t) };
  }
  const [tf, agg] = TF[res]; const d = await gt(`/pools/${pair}/ohlcv/${tf}?aggregate=${agg}&limit=${res === "1d" ? 365 : 300}&currency=usd&token=${addr}`, 15000);
  return { source: "geckoterminal", candles: (d?.data?.attributes?.ohlcv_list || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })).sort((a, b) => a.t - b.t) };
}
