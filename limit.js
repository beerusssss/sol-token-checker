// Limit orders / take-profit via Jupiter Trigger v1 (keyless lite-api). Non-custodial:
// the server only asks Jupiter for an UNSIGNED transaction; the user signs it in their own wallet.
// No platform fee here (Trigger v1 fees need a Jupiter referral account), so orders are fee-free.
const BASES = (process.env.JUP_TRIGGER_API || "https://api.jup.ag/trigger/v1,https://lite-api.jup.ag/trigger/v1").split(",").map((b) => b.trim().replace(/\/$/, "")).filter(Boolean);
export const SOL_MINT = "So11111111111111111111111111111111111111112";
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const INT = /^[1-9][0-9]{0,30}$/;
const bad = (m) => Object.assign(new Error(m), { status: 400 });

// Keyless Jupiter hosts are rate-limited per IP (Render shares IPs), so try each host and back off on 429/5xx.
async function call(path, opts = {}) {
  let last;
  for (let i = 0; i < BASES.length * 2; i++) {
    try { return await callOnce(BASES[i % BASES.length], path, opts); }
    catch (e) { last = e; if (e.status !== 429 && e.status !== 502) throw e; await new Promise((r) => setTimeout(r, 300 + 500 * i)); }
  }
  throw last;
}
async function callOnce(BASE, path, opts = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(BASE + path, { ...opts, signal: ctl.signal, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
    const text = await r.text(); let d; try { d = JSON.parse(text); } catch { d = { error: text.slice(0, 160) || `trigger ${r.status}` }; }
    if (!r.ok || (d && d.error && !d.transaction)) {
      const msg = String(d.cause || d.error || d.message || `trigger ${r.status}`).slice(0, 200);
      throw Object.assign(new Error(msg), { status: r.status === 429 || /too many requests/i.test(msg) ? 429 : r.status >= 500 ? 502 : 400 });
    }
    return d;
  } finally { clearTimeout(t); }
}

// side buy: SOL -> mint (fills when price <= target). side sell: mint -> SOL (take profit, fills when price >= target).
export async function create({ side, mint, maker, makingAmount, takingAmount, expiredAt }) {
  if (side !== "buy" && side !== "sell") throw bad("side must be buy or sell");
  if (!ADDR.test(mint || "") || mint === SOL_MINT) throw bad("invalid token");
  if (!ADDR.test(maker || "")) throw bad("invalid wallet");
  if (!INT.test(String(makingAmount)) || !INT.test(String(takingAmount))) throw bad("amounts must be positive integers");
  const params = { makingAmount: String(makingAmount), takingAmount: String(takingAmount) };
  if (expiredAt != null && expiredAt !== "") {
    const e = Number(expiredAt); if (!Number.isFinite(e) || e < Date.now() / 1000 + 60 || e > Date.now() / 1000 + 400 * 86400) throw bad("bad expiry");
    params.expiredAt = String(Math.floor(e));
  }
  const body = { inputMint: side === "buy" ? SOL_MINT : mint, outputMint: side === "buy" ? mint : SOL_MINT, maker, payer: maker, params, computeUnitPrice: "auto", wrapAndUnwrapSol: true };
  const d = await call("/createOrder", { method: "POST", body: JSON.stringify(body) });
  if (!d.transaction) throw Object.assign(new Error("Jupiter did not return a transaction"), { status: 502 });
  return { order: d.order, transaction: d.transaction, requestId: d.requestId };
}

export async function cancel({ maker, order }) {
  if (!ADDR.test(maker || "") || !ADDR.test(order || "")) throw bad("invalid order");
  const d = await call("/cancelOrder", { method: "POST", body: JSON.stringify({ maker, order, computeUnitPrice: "auto" }) });
  if (!d.transaction) throw Object.assign(new Error("Jupiter did not return a transaction"), { status: 502 });
  return { transaction: d.transaction, requestId: d.requestId };
}

const n = (x) => (x == null || x === "" ? null : Number(x));
function slim(o) {
  return {
    order: o.orderKey || o.publicKey || o.order || o.id, inputMint: o.inputMint, outputMint: o.outputMint,
    making: n(o.makingAmount), taking: n(o.takingAmount), remainingMaking: n(o.remainingMakingAmount), remainingTaking: n(o.remainingTakingAmount),
    rawMaking: o.rawMakingAmount || null, rawTaking: o.rawTakingAmount || null,
    status: o.status || o.orderStatus || null, createdAt: o.createdAt || null, expiredAt: o.expiredAt || null, updatedAt: o.updatedAt || null,
    openTx: o.openTx || null, closeTx: o.closeTx || null, trades: Array.isArray(o.trades) ? o.trades.length : 0,
  };
}
const ordersCache = new Map();
export async function orders(user, status = "active") {
  if (!ADDR.test(user || "")) throw bad("invalid wallet");
  status = status === "history" ? "history" : "active";
  const k = user + ":" + status; const hit = ordersCache.get(k);
  if (hit && Date.now() - hit.at < 5000) return hit.v;
  const d = await call(`/getTriggerOrders?user=${user}&orderStatus=${status}&page=1`);
  const v = { orders: (d.orders || []).slice(0, 100).map(slim), total: d.totalItems ?? (d.orders || []).length, status };
  ordersCache.set(k, { at: Date.now(), v }); if (ordersCache.size > 300) ordersCache.delete(ordersCache.keys().next().value);
  return v;
}
export function forgetOrders(user) { ordersCache.delete(user + ":active"); ordersCache.delete(user + ":history"); }
