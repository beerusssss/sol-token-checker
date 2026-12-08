// Phase 2: limit orders + take profit (Jupiter Trigger), Smart money / KOL feed, wallet tracker (copy buys), price & mcap alerts.
// All non-custodial: the server only builds unsigned transactions; the user signs in their own wallet.
import { esc, usd, price, ago, short, avatar, toast, api, haptic, num, amt, $ } from "/util.js";
import { quickSwap, settings, walletSheet, loadWallet, sheet } from "/trade-ui.js";

const SOL = "So11111111111111111111111111111111111111112";
const SOL_RAW = (s) => { const [i, f = ""] = String(s || "0").split("."); return BigInt((i || "0") + (f + "000000000").slice(0, 9)); };
const toRaw = (x, dec) => { const v = Math.floor(x * 10 ** dec); return Number.isFinite(v) && v > 0 ? BigInt(v) : 0n; };
const pnum = (v) => { const n = Number(String(v || "").replace(/[, $]/g, "").replace(/k$/i, "e3").replace(/m$/i, "e6").replace(/b$/i, "e9")); return Number.isFinite(n) && n > 0 ? n : null; };
const fmtMc = (v) => usd(v, 0);
const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
async function prices(mints) { const d = await api("/api/price?ids=" + [...new Set(mints)].slice(0, 50).join(",")); return d.prices || {}; }
// If our server's shared IP is rate-limited by Jupiter, call Jupiter's public Trigger API straight from the browser (CORS is open).
const TRIG = "https://lite-api.jup.ag/trigger/v1";
const busy = (e) => /too many|429|rate.?limit/i.test(e?.message || "");
async function jupDirect(path, body) {
  const r = await fetch(TRIG + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const d = await r.json().catch(() => ({})); if (!r.ok || (d.error && !d.transaction)) throw new Error(String(d.cause || d.error || d.message || "Jupiter " + r.status).slice(0, 200)); return d;
}
async function trig(serverPath, body, direct) { try { return await api(serverPath, body); } catch (e) { if (!busy(e)) throw e; return direct(); } }
async function connected() { const w = await loadWallet(); const s = w.status(); if (!s.connected) { toast("Connect a wallet first"); walletSheet(); return null; } return { w, s }; }

// ---------------------------------------------------------------- limit orders / take profit
export function limitSheet(t, initialSide = "buy") {
  let side = initialSide, mode = "price", pctSel = 100, exp = 0;
  const supply = t.mcap && t.price ? t.mcap / t.price : null;
  const sh = sheet(`<h3>Limit order · ${esc(t.symbol || short(t.address))}</h3>
    <div class="segs" id="lSide"><button data-v="buy">🎯 Buy the dip</button><button data-v="sell">💰 Take profit</button></div>
    <div class="mute sm" id="lNow" style="margin:8px 2px">Now: ${price(t.price)}${t.mcap ? ` · MC ${fmtMc(t.mcap)}` : ""}</div>
    <div class="setf"><label id="lTrgL">Trigger</label>
      <div class="inrow"><input id="lTrg" inputmode="decimal"><div class="pills sm" id="lMode"><button data-v="price" class="on">Price $</button>${supply ? `<button data-v="mcap">MCap $</button>` : ""}</div></div>
      <div class="pills" id="lQuick"></div></div>
    <div class="setf" id="lAmtBuy"><label>Amount</label><div class="inrow"><input id="lAmt" inputmode="decimal" value="${esc(settings.quickBuy)}"><span>SOL</span></div></div>
    <div class="setf" id="lAmtSell" style="display:none"><label>Sell part of your balance</label><div class="pills" id="lPct">${[25, 50, 100].map((p) => `<button data-v="${p}" class="${p === 100 ? "on" : ""}">${p}%</button>`).join("")}</div><div class="mute sm" id="lBal"></div></div>
    <div class="setf"><label>Expires</label><div class="pills" id="lExp">${[[0, "Never"], [3600, "1h"], [86400, "24h"], [604800, "7d"], [2592000, "30d"]].map(([v, l]) => `<button data-v="${v}" class="${v === 0 ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div class="qbox sm" id="lSum"></div>
    <button class="btn pri big" id="lGo">Place order & sign in wallet</button><button class="btn" data-close>Cancel</button>
    <p class="tnote" style="text-align:left">Orders are held by Jupiter's on-chain Trigger program, not by SolScope, and fill when the market reaches your price (minimum order ≈ $5). No SolScope fee on limit orders. Stop-loss (sell below) is not available yet. Cancel anytime to get unfilled funds back.</p>`);
  const el = sh.el;
  let bal = null, solUsd = null, loaded = false;
  const quick = () => {
    const opts = side === "buy" ? [-10, -25, -50, -75] : [25, 50, 100, 200];
    $("#lQuick", el).innerHTML = opts.map((p) => `<button data-p="${p}">${p > 0 ? "+" : ""}${p}%</button>`).join("");
    el.querySelectorAll("#lQuick button").forEach((b) => b.onclick = () => { const base = mode === "mcap" ? t.mcap : t.price; setTrg(base * (1 + Number(b.dataset.p) / 100)); haptic(); calc(); });
  };
  const setTrg = (v) => { $("#lTrg", el).value = v >= 1 ? +v.toPrecision(6) : +v.toPrecision(4); };
  const paintSide = () => {
    el.querySelectorAll("#lSide button").forEach((b) => b.classList.toggle("on", b.dataset.v === side));
    $("#lAmtBuy", el).style.display = side === "buy" ? "" : "none"; $("#lAmtSell", el).style.display = side === "sell" ? "" : "none";
    $("#lTrgL", el).textContent = side === "buy" ? "Buy when price drops to" : "Sell when price rises to";
    $("#lGo", el).className = "btn big " + (side === "buy" ? "buy" : "sell");
    setTrg((mode === "mcap" ? t.mcap : t.price) * (side === "buy" ? 0.75 : 2)); quick(); calc();
  };
  const targetPrice = () => { const v = pnum($("#lTrg", el).value); if (!v) return null; return mode === "mcap" ? v / supply : v; };
  let built = null;
  function calc() {
    built = null; const tp = targetPrice(); const s = $("#lSum", el);
    if (!tp) { s.innerHTML = `<div class="qrow"><span>Enter a trigger ${mode === "mcap" ? "market cap" : "price"}</span><b></b></div>`; return; }
    const dist = t.price ? (tp / t.price - 1) * 100 : null;
    const warn = side === "buy" && dist > 0 ? "Above the current price: it may fill right away." : side === "sell" && dist < 0 ? "Below the current price: it may fill right away (this is not a stop-loss)." : "";
    const dec = bal?.token?.decimals;
    if (!solUsd || dec == null) { s.innerHTML = `<div class="qrow"><span>Target</span><b>${price(tp)} (${dist >= 0 ? "+" : ""}${dist?.toFixed(1)}%)</b></div><div class="qrow"><span>${bal === false ? "Connect your wallet to place it" : loaded ? "Price data busy, close and try again in a moment" : "Loading balances…"}</span><b></b></div>`; $("#lGo", el).disabled = bal !== false; return; }
    let making, taking, inTxt, outTxt, usdSize;
    if (side === "buy") {
      const sol = pnum($("#lAmt", el).value) || 0; making = SOL_RAW(String(sol)); usdSize = sol * solUsd;
      const toks = (sol * solUsd) / tp; taking = toRaw(toks, dec); inTxt = `${sol} SOL`; outTxt = `≥ ${num(toks)} ${t.symbol || ""}`;
      if (bal && making + 10_000_000n > BigInt(bal.sol)) { s.innerHTML = `<div class="warn red">⛔ Not enough SOL (have ${(bal.sol / 1e9).toFixed(4)}).</div>`; return; }
    } else {
      const raw = BigInt(bal.token.raw || "0"); making = (raw * BigInt(pctSel)) / 100n;
      const toks = Number(making) / 10 ** dec; usdSize = toks * tp; const sol = usdSize / solUsd; taking = toRaw(sol, 9);
      inTxt = `${amt(toks)} ${t.symbol || ""}`; outTxt = `≥ ${sol.toFixed(sol < 1 ? 4 : 2)} SOL`;
      $("#lBal", el).textContent = `Balance: ${amt(Number(raw) / 10 ** dec)} ${t.symbol || ""}`;
      if (raw === 0n) { s.innerHTML = `<div class="warn red">⛔ You hold none of this token.</div>`; return; }
    }
    s.innerHTML = `<div class="qrow"><span>Target ${mode === "mcap" ? "MCap" : "price"}</span><b>${mode === "mcap" ? fmtMc(tp * supply) : price(tp)} <small class="${dist >= 0 ? "up" : "dn"}">${dist >= 0 ? "+" : ""}${dist.toFixed(1)}%</small></b></div>
      <div class="qrow"><span>You give</span><b>${esc(inTxt)}</b></div><div class="qrow"><span>You get</span><b>${esc(outTxt)}</b></div>
      <div class="qrow"><span>Order size</span><b>${usd(usdSize)}</b></div><div class="qrow fee"><span>Phí nền tảng</span><b>0% on limit orders</b></div>
      ${usdSize < 5 ? `<div class="warn red">⛔ Jupiter needs at least $5 per order.</div>` : ""}${warn ? `<div class="warn yellow">⚠️ ${esc(warn)}</div>` : ""}`;
    if (usdSize >= 5 && making > 0n && taking > 0n) built = { making, taking };
    $("#lGo", el).disabled = !built;
  }
  el.querySelectorAll("#lSide button").forEach((b) => b.onclick = () => { side = b.dataset.v; haptic(); paintSide(); });
  el.querySelectorAll("#lMode button").forEach((b) => b.onclick = () => { const tp = targetPrice(); mode = b.dataset.v; el.querySelectorAll("#lMode button").forEach((x) => x.classList.toggle("on", x === b)); if (tp) setTrg(mode === "mcap" ? tp * supply : tp); calc(); });
  el.querySelectorAll("#lPct button").forEach((b) => b.onclick = () => { pctSel = Number(b.dataset.v); el.querySelectorAll("#lPct button").forEach((x) => x.classList.toggle("on", x === b)); calc(); });
  el.querySelectorAll("#lExp button").forEach((b) => b.onclick = () => { exp = Number(b.dataset.v); el.querySelectorAll("#lExp button").forEach((x) => x.classList.toggle("on", x === b)); });
  $("#lTrg", el).oninput = calc; $("#lAmt", el).oninput = calc;
  paintSide();
  (async () => {
    try {
      const pr = await prices([SOL, t.address]); solUsd = pr[SOL]?.price || null;
      if (pr[t.address]?.price) { t = { ...t, price: pr[t.address].price }; }
      const w = await loadWallet(); const s = w.status();
      bal = s.connected ? await api(`/api/trade/balances?owner=${s.publicKey}&mint=${t.address}`) : false;
      if (bal === false) $("#lGo", el).textContent = "Connect wallet";
    } catch (e) { toast("Price unavailable: " + e.message); }
    loaded = true; calc();
  })();
  $("#lGo", el).onclick = async () => {
    const c = await connected(); if (!c) return;
    if (!built) return calc();
    const btn = $("#lGo", el); btn.disabled = true; btn.textContent = "Building order…";
    try {
      const req = { side, mint: t.address, maker: c.s.publicKey, makingAmount: built.making.toString(), takingAmount: built.taking.toString(), expiredAt: exp ? Math.floor(Date.now() / 1000) + exp : null };
      const r = await trig("/api/limit/create", req, () => jupDirect("/createOrder", { inputMint: side === "buy" ? SOL : t.address, outputMint: side === "buy" ? t.address : SOL, maker: req.maker, payer: req.maker,
        params: { makingAmount: req.makingAmount, takingAmount: req.takingAmount, ...(req.expiredAt ? { expiredAt: String(req.expiredAt) } : {}) }, computeUnitPrice: "auto", wrapAndUnwrapSol: true }));
      btn.textContent = "Approve in your wallet…";
      const sig = await c.w.signAndSend(r.transaction, t.address);
      sh.close(); toast("Order placed"); window.dispatchEvent(new CustomEvent("solscope:orders", { detail: { sig } }));
    } catch (e) { btn.disabled = false; btn.textContent = "Place order & sign in wallet"; toast(/reject|cancel|declin/i.test(e.message || "") ? "Cancelled in wallet" : (e.message || "Order failed").slice(0, 160)); }
  };
}

// Open orders list. opts.mint filters to one token; opts.meta maps mint -> {symbol, icon}.
export async function mountOrders(box, opts = {}) {
  if (!box) return;
  const w = await loadWallet().catch(() => null); const s = w && w.status();
  if (!s || !s.connected) { box.innerHTML = `<div class="empty">Connect your wallet to see your limit orders.<br><button class="btn pri" id="oCon" style="margin-top:10px">Connect wallet</button></div>`; $("#oCon", box).onclick = () => walletSheet(); return; }
  box.innerHTML = `<div class="skel" style="height:90px"></div>`;
  let d, pr = {};
  try { d = await trig(`/api/limit/orders?user=${s.publicKey}`, undefined, async () => { const j = await jupDirect(`/getTriggerOrders?user=${s.publicKey}&orderStatus=active&page=1`); return { orders: (j.orders || []).map((o) => ({ order: o.orderKey || o.publicKey, inputMint: o.inputMint, outputMint: o.outputMint, making: Number(o.makingAmount), taking: Number(o.takingAmount), remainingMaking: o.remainingMakingAmount != null ? Number(o.remainingMakingAmount) : null, expiredAt: o.expiredAt || null })) }; }); } catch (e) { box.innerHTML = `<div class="empty">Orders unavailable: ${esc(e.message)}</div>`; return; }
  let list = d.orders || []; if (opts.mint) list = list.filter((o) => o.inputMint === opts.mint || o.outputMint === opts.mint);
  try { pr = await prices([SOL, ...list.map((o) => (o.inputMint === SOL ? o.outputMint : o.inputMint))]); } catch {}
  const solUsd = pr[SOL]?.price;
  const meta = opts.meta || {};
  box.innerHTML = (list.length ? list.map((o) => {
    const buy = o.inputMint === SOL; const mint = buy ? o.outputMint : o.inputMint; const m = meta[mint] || {};
    const tgt = solUsd && o.making && o.taking ? (buy ? (o.making * solUsd) / o.taking : (o.taking * solUsd) / o.making) : null;
    const now = pr[mint]?.price; const dist = tgt && now ? (tgt / now - 1) * 100 : null;
    const filled = o.making && o.remainingMaking != null ? 100 - (o.remainingMaking / o.making) * 100 : 0;
    return `<div class="orow"><span class="sd ${buy ? "buy" : "sell"}">${buy ? "Limit buy" : "Take profit"}</span>
      <a class="ot" href="#/t/${esc(mint)}"><b>${esc(m.symbol || short(mint))}</b><small class="mute">${buy ? `${num(o.making)} SOL → ${num(o.taking)}` : `${num(o.making)} → ${num(o.taking)} SOL`}</small></a>
      <span class="hp"><b>${tgt ? price(tgt) : "–"}</b><small class="mute">${dist != null ? (dist >= 0 ? "+" : "") + dist.toFixed(1) + "% away" : ""}${filled > 0.5 ? ` · ${filled.toFixed(0)}% filled` : ""}${o.expiredAt ? ` · exp ${new Date(o.expiredAt).toLocaleDateString()}` : ""}</small></span>
      <button class="chip dn" data-cancel="${esc(o.order)}" data-m="${esc(mint)}">Cancel</button></div>`;
  }).join("") : `<div class="empty">No open limit orders${opts.mint ? " for this token" : ""}.</div>`) +
    `<div class="src">Jupiter Trigger · ${opts.mint ? "this token" : "all tokens"} · <a href="#" id="oRef">↻ refresh</a></div>`;
  $("#oRef", box).onclick = (e) => { e.preventDefault(); mountOrders(box, opts); };
  box.querySelectorAll("[data-cancel]").forEach((b) => b.onclick = async () => {
    haptic("medium"); b.disabled = true; b.textContent = "…";
    try {
      const r = await trig("/api/limit/cancel", { maker: s.publicKey, order: b.dataset.cancel }, () => jupDirect("/cancelOrder", { maker: s.publicKey, order: b.dataset.cancel, computeUnitPrice: "auto" }));
      await w.signAndSend(r.transaction, b.dataset.m); toast("Order cancelled. Funds return to your wallet."); setTimeout(() => mountOrders(box, opts), 4000);
    } catch (e) { b.disabled = false; b.textContent = "Cancel"; toast(/reject|cancel|declin/i.test(e.message || "") ? "Cancelled in wallet" : (e.message || "Cancel failed").slice(0, 140)); }
  });
}

// ---------------------------------------------------------------- tracked wallets
const TK = "solscope.track.v1";
export const tracked = { all: () => LS.get(TK, []), has: (a) => tracked.all().some((x) => x.addr === a),
  add(a, label = "") { const l = tracked.all().filter((x) => x.addr !== a); l.unshift({ addr: a, label: String(label).slice(0, 24), at: Date.now(), notify: false }); LS.set(TK, l.slice(0, 20)); },
  remove(a) { LS.set(TK, tracked.all().filter((x) => x.addr !== a)); },
  set(a, patch) { LS.set(TK, tracked.all().map((x) => (x.addr === a ? { ...x, ...patch } : x))); } };
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TAGL = { kol: "KOL", smart_degen: "Smart", sniper: "Sniper", whale: "Whale", renowned: "KOL", fresh_wallet: "Fresh" };
const tagsHtml = (tags) => (tags || []).filter((t) => TAGL[t]).slice(0, 2).map((t) => `<i class="tag ${t === "kol" || t === "renowned" ? "t-kol" : t === "smart_degen" ? "t-good" : t === "sniper" ? "t-bad" : ""}">${TAGL[t]}</i>`).join("");
function copyBuy(x) { haptic("medium"); quickSwap({ token: { address: x.token, symbol: x.symbol, decimals: null }, side: "buy", amountRaw: SOL_RAW(settings.quickBuy) }); }
function feedRow(x, opts = {}) {
  const who = x.name || (opts.label) || short(x.maker);
  return `<div class="frow ${x.side}">
    <div class="fw">${x.avatar ? `<div class="av sm"><img loading="lazy" referrerpolicy="no-referrer" src="${esc(x.avatar)}" alt="" onerror="this.parentNode.textContent='${esc((who || "?").slice(0, 1).toUpperCase()).replace(/'/g, "")}'"></div>` : `<div class="av sm">${esc((who || "?").slice(0, 1).toUpperCase())}</div>`}</div>
    <div class="fm"><div class="fl1"><b>${esc(who)}</b>${tagsHtml(x.tags)}<span class="mute">${ago(x.t)}</span></div>
      <a class="fl2" href="#/t/${esc(x.token)}"><span class="sd ${x.side}">${x.side === "buy" ? "Bought" : "Sold"}</span> <b>${usd(x.usd, x.usd < 10 ? 2 : 0)}</b> of ${x.icon ? `<img class="ti" loading="lazy" src="${esc(x.icon)}" alt="" onerror="this.remove()">` : ""}<b>${esc(x.symbol || short(x.token))}</b>${x.price ? ` <small class="mute">@ ${price(x.price)}</small>` : ""}</a></div>
    <div class="fa">${x.side === "buy" ? `<button class="qb" data-copy-buy="${esc(x.token)}">⚡ ${esc(settings.quickBuy)}</button>` : ""}${opts.track !== false ? `<button class="chip ${tracked.has(x.maker) ? "on" : ""}" data-track="${esc(x.maker)}" data-name="${esc(x.name || "")}">${tracked.has(x.maker) ? "✓ Tracked" : "+ Track"}</button>` : ""}</div></div>`;
}
function wireFeed(root, items) {
  root.onclick = (e) => {
    const cb = e.target.closest("[data-copy-buy]"); if (cb) { e.preventDefault(); const x = items().find((i) => i.token === cb.dataset.copyBuy); if (x) copyBuy(x); return; }
    const tb = e.target.closest("[data-track]"); if (tb) { e.preventDefault(); const a = tb.dataset.track; if (tracked.has(a)) { tracked.remove(a); toast("Stopped tracking"); } else { tracked.add(a, tb.dataset.name); toast("Wallet tracked. See the Tracker tab."); } haptic(); root.querySelectorAll(`[data-track="${a}"]`).forEach((b) => { const on = tracked.has(a); b.classList.toggle("on", on); b.textContent = on ? "✓ Tracked" : "+ Track"; }); }
  };
}

// ---------------------------------------------------------------- Smart money / KOL page
const SM = { kind: localStorage.getItem("solscope.sm.kind") || "smart", buys: localStorage.getItem("solscope.sm.buys") === "1", data: {} };
export function renderSmart(view) {
  view.innerHTML = `<div class="segs big" id="smSeg"><button data-v="smart">🧠 Smart money</button><button data-v="kol">🎙️ KOL</button></div>
    <div class="bar"><button class="chip ${SM.buys ? "on" : ""}" id="smBuys">Buys only</button><button class="chip" id="smQb">⚡ Copy buy ${esc(settings.quickBuy)} SOL</button><span class="mute sm" id="smUpd" style="margin-left:auto"></span></div>
    <section class="card feed" id="smList"><div class="skel" style="height:300px"></div></section>
    <p class="note">Live trades from wallets GMGN labels as smart money or KOLs. Copy buy opens a confirm step; you sign in your wallet. Not financial advice.</p>`;
  const paint = () => {
    const d = SM.data[SM.kind]; const list = $("#smList"); if (!list || !d) return;
    let items = d.items || []; if (SM.buys) items = items.filter((x) => x.side === "buy");
    $("#smUpd").textContent = d.error ? "Source busy" : "Live · " + new Date(d.updated || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    list.innerHTML = items.length ? items.slice(0, 80).map((x) => feedRow(x)).join("") : `<div class="empty">${d.error ? "GMGN is busy, retrying…" : "No trades right now."}</div>`;
  };
  wireFeed($("#smList"), () => SM.data[SM.kind]?.items || []);
  view.querySelectorAll("#smSeg button").forEach((b) => { b.classList.toggle("on", b.dataset.v === SM.kind); b.onclick = () => { SM.kind = b.dataset.v; localStorage.setItem("solscope.sm.kind", SM.kind); view.querySelectorAll("#smSeg button").forEach((x) => x.classList.toggle("on", x === b)); haptic(); paint(); load(); }; });
  $("#smBuys").onclick = (e) => { SM.buys = !SM.buys; localStorage.setItem("solscope.sm.buys", SM.buys ? "1" : "0"); e.currentTarget.classList.toggle("on", SM.buys); paint(); };
  $("#smQb").onclick = () => import("/pages.js").then((p) => p.settingsSheet());
  const list = $("#smList"); let timer;
  async function load() {
    clearTimeout(timer); if (!document.body.contains(list)) return;
    const k = SM.kind;
    try { const d = await api(`/api/smart?kind=${k}`); if (!d.error || !SM.data[k]) SM.data[k] = { ...d, updated: Date.now() }; } catch (e) { if (!SM.data[k]) SM.data[k] = { items: [], error: e.message }; }
    if (k === SM.kind) paint();
    timer = setTimeout(() => (document.visibilityState === "visible" ? load() : (timer = setTimeout(load, 20000))), 20000);
  }
  if (SM.data[SM.kind]) paint();
  load();
}

// ---------------------------------------------------------------- Tracker page (wallets + alerts)
export function renderTracker(view) {
  view.innerHTML = `<section class="card"><h3>Track a wallet</h3>
      <div class="inrow"><input id="trkA" placeholder="Wallet address" autocomplete="off" spellcheck="false"></div>
      <div class="inrow" style="margin-top:8px"><input id="trkL" placeholder="Label (optional)" maxlength="24"><button class="btn pri" id="trkAdd">Add</button></div>
      <p class="tnote" style="text-align:left">Saved on this device only. Tip: tap “+ Track” on the Smart money tab. Copy buy uses your quick-buy amount (${esc(settings.quickBuy)} SOL) and always asks you to confirm.</p></section>
    <section class="card"><div class="h3row"><h3>Tracked wallets</h3><button class="chip" id="trkNot">🔔 Notify</button></div><div id="trkList"></div></section>
    <section class="card"><div class="h3row"><h3>Price alerts</h3><span class="mute sm">add from a token page (🔔)</span></div><div id="alList"></div></section>`;
  const add = () => {
    const a = $("#trkA").value.trim(); if (!ADDR.test(a)) { toast("Enter a valid Solana wallet address"); return; }
    tracked.add(a, $("#trkL").value.trim()); $("#trkA").value = ""; $("#trkL").value = ""; haptic(); toast("Wallet tracked"); paintList();
  };
  $("#trkAdd").onclick = add; $("#trkA").onkeydown = (e) => e.key === "Enter" && add();
  const notOn = () => tracked.all().some((x) => x.notify);
  const paintNot = () => { const b = $("#trkNot"); if (b) { b.classList.toggle("on", notOn()); b.textContent = notOn() ? "🔔 Notifying" : "🔕 Notify off"; } };
  $("#trkNot").onclick = async () => {
    const on = !notOn(); if (on && !(await askNotify())) return;
    LS.set(TK, tracked.all().map((x) => ({ ...x, notify: on }))); paintNot(); toast(on ? "You'll get a notification for new trades while SolScope is open" : "Trade notifications off"); startWatchers();
  };
  paintNot();
  const acts = {};
  async function paintList() {
    const box = $("#trkList"); if (!box) return; const list = tracked.all();
    if (!list.length) { box.innerHTML = `<div class="empty">No wallets yet. Add one above or from Smart money.</div>`; return; }
    box.innerHTML = list.map((x) => `<div class="twal" data-w="${esc(x.addr)}"><div class="twh"><b>${esc(x.label || short(x.addr))}</b><a class="mute sm" data-ext href="https://solscan.io/account/${esc(x.addr)}">${esc(short(x.addr))} ↗</a><button class="chip" data-rm="${esc(x.addr)}">✕</button></div>
      <div class="twb">${acts[x.addr] ? actHtml(x, acts[x.addr]) : `<div class="skel" style="height:44px"></div>`}</div></div>`).join("");
    for (const x of list) { // one at a time: GMGN's free tier is rate-limited
      if (!$("#trkList")) return;
      if (!acts[x.addr]) { try { acts[x.addr] = await api(`/api/wallet/activity?addr=${x.addr}`); } catch (e) { acts[x.addr] = { items: [], error: e.message }; } }
      const b = document.querySelector(`.twal[data-w="${x.addr}"] .twb`); if (b) b.innerHTML = actHtml(x, acts[x.addr]);
    }
  }
  const actHtml = (x, a) => (a.items || []).length ? a.items.slice(0, 5).map((i) => feedRow({ ...i, maker: x.addr }, { label: x.label, track: false })).join("") : `<div class="empty sm">${a.error ? "Activity busy, try again soon." : "No recent swaps."}</div>`;
  const tl = $("#trkList");
  tl.addEventListener("click", (e) => { const rm = e.target.closest("[data-rm]"); if (rm) { tracked.remove(rm.dataset.rm); delete acts[rm.dataset.rm]; paintList(); } });
  wireFeed(tl, () => Object.values(acts).flatMap((a) => a.items || []));
  paintList();
  paintAlerts();
}
function paintAlerts() {
  const box = $("#alList"); if (!box) return; const list = alerts.all();
  box.innerHTML = list.length ? list.map((a) => `<div class="orow"><span class="sd ${a.dir === "above" ? "buy" : "sell"}">${a.dir === "above" ? "▲ above" : "▼ below"}</span>
      <a class="ot" href="#/t/${esc(a.mint)}"><b>${esc(a.symbol || short(a.mint))}</b><small class="mute">${a.kind === "mcap" ? "MCap " + fmtMc(a.value) : "Price " + price(a.value)}</small></a>
      <span class="hp"><small class="${a.fired ? "up" : "mute"}">${a.fired ? "Triggered " + ago(a.fired) + " ago" : "Watching"}</small></span><button class="chip" data-al="${esc(a.id)}">✕</button></div>`).join("") : `<div class="empty">No alerts. Open a token and tap 🔔 Alert.</div>`;
  box.onclick = (e) => { const b = e.target.closest("[data-al]"); if (b) { alerts.remove(b.dataset.al); paintAlerts(); } };
}

// ---------------------------------------------------------------- alerts (browser notifications while the page is open)
const AK = "solscope.alerts.v1";
export const alerts = { all: () => LS.get(AK, []), add(a) { const l = alerts.all(); l.unshift(a); LS.set(AK, l.slice(0, 40)); startWatchers(); }, remove(id) { LS.set(AK, alerts.all().filter((x) => x.id !== id)); }, save(l) { LS.set(AK, l); } };
async function askNotify() {
  if (!("Notification" in window)) { toast("This browser has no notifications; alerts will show in-app"); return true; }
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") { toast("Notifications are blocked for this site; alerts will show in-app"); return true; }
  const p = await Notification.requestPermission().catch(() => "default"); return p === "granted" || (toast("Alerts will show in-app only"), true);
}
function notify(title, body, url) {
  toast(title + " · " + body);
  try { if ("Notification" in window && Notification.permission === "granted") { const n = new Notification(title, { body, icon: "/icons/icon-192.png", tag: url }); n.onclick = () => { window.focus(); location.hash = url; n.close(); }; } } catch {}
  try { navigator.vibrate && navigator.vibrate(120); } catch {}
}
export function alertSheet(t) {
  const supply = t.mcap && t.price ? t.mcap / t.price : null; let kind = "price", dir = "above";
  const sh = sheet(`<h3>🔔 Alert · ${esc(t.symbol || short(t.address))}</h3>
    <div class="mute sm" style="margin:0 2px 8px">Now: ${price(t.price)}${t.mcap ? ` · MC ${fmtMc(t.mcap)}` : ""}</div>
    <div class="segs" id="aDir"><button data-v="above" class="on">▲ Goes above</button><button data-v="below">▼ Drops below</button></div>
    <div class="setf"><label>Value</label><div class="inrow"><input id="aVal" inputmode="decimal"><div class="pills sm" id="aKind"><button data-v="price" class="on">Price $</button>${supply ? `<button data-v="mcap">MCap $</button>` : ""}</div></div><div class="pills" id="aQuick"></div></div>
    <p class="tnote" style="text-align:left">Checked every 30s while SolScope is open in a tab or the app (no account needed). Saved on this device.</p>
    <button class="btn pri big" id="aGo">Create alert</button><button class="btn" data-close>Cancel</button>`);
  const el = sh.el; const base = () => (kind === "mcap" ? t.mcap : t.price);
  const setV = (v) => { $("#aVal", el).value = v >= 1 ? +v.toPrecision(6) : +v.toPrecision(4); };
  const quick = () => { const o = dir === "above" ? [10, 25, 50, 100] : [-10, -25, -50]; $("#aQuick", el).innerHTML = o.map((p) => `<button data-p="${p}">${p > 0 ? "+" : ""}${p}%</button>`).join(""); el.querySelectorAll("#aQuick button").forEach((b) => b.onclick = () => setV(base() * (1 + b.dataset.p / 100))); };
  el.querySelectorAll("#aDir button").forEach((b) => b.onclick = () => { dir = b.dataset.v; el.querySelectorAll("#aDir button").forEach((x) => x.classList.toggle("on", x === b)); setV(base() * (dir === "above" ? 1.25 : 0.75)); quick(); });
  el.querySelectorAll("#aKind button").forEach((b) => b.onclick = () => { kind = b.dataset.v; el.querySelectorAll("#aKind button").forEach((x) => x.classList.toggle("on", x === b)); setV(base() * (dir === "above" ? 1.25 : 0.75)); });
  setV(base() * 1.25); quick();
  $("#aGo", el).onclick = async () => {
    const v = pnum($("#aVal", el).value); if (!v) { toast("Enter a value"); return; }
    await askNotify();
    alerts.add({ id: Math.random().toString(36).slice(2, 10), mint: t.address, symbol: t.symbol, kind, dir, value: v, supply, created: Date.now(), fired: 0 });
    sh.close(); toast("Alert created");
  };
}
let alertTimer = null, tradeTimer = null;
const seen = LS.get("solscope.track.seen", {});
export function startWatchers() {
  if (!alertTimer && alerts.all().some((a) => !a.fired)) alertTimer = setTimeout(checkAlerts, 3000);
  if (!tradeTimer && tracked.all().some((x) => x.notify)) tradeTimer = setTimeout(checkTrades, 5000);
}
async function checkAlerts() {
  alertTimer = null; const list = alerts.all(); const live = list.filter((a) => !a.fired); if (!live.length) return;
  if (document.visibilityState === "visible" || true) {
    try {
      const pr = await prices(live.map((a) => a.mint)); let changed = false;
      for (const a of live) {
        const p = pr[a.mint]?.price; if (!p) continue; const cur = a.kind === "mcap" && a.supply ? p * a.supply : p;
        if ((a.dir === "above" && cur >= a.value) || (a.dir === "below" && cur <= a.value)) {
          a.fired = Date.now(); changed = true;
          notify(`${a.symbol || short(a.mint)} ${a.dir === "above" ? "▲ above" : "▼ below"} ${a.kind === "mcap" ? fmtMc(a.value) : price(a.value).replace(/<\/?sub>/g, "")}`, `Now ${a.kind === "mcap" ? "MCap " + fmtMc(cur) : "$" + p.toPrecision(4)}`, `#/t/${a.mint}`);
        }
      }
      if (changed) { alerts.save(list); paintAlerts(); }
    } catch {}
  }
  alertTimer = setTimeout(checkAlerts, 30000);
}
async function checkTrades() {
  tradeTimer = null; const list = tracked.all().filter((x) => x.notify); if (!list.length) return;
  for (const x of list.slice(0, 8)) {
    try {
      const a = await api(`/api/wallet/activity?addr=${x.addr}`); const last = seen[x.addr] || 0; const fresh = (a.items || []).filter((i) => i.t > last);
      if (last && fresh.length) { const i = fresh[0]; notify(`${x.label || short(x.addr)} ${i.side === "buy" ? "bought" : "sold"} ${i.symbol || short(i.token)}`, `${usd(i.usd)}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ""}`, `#/t/${i.token}`); }
      if ((a.items || []).length) seen[x.addr] = Math.max(last, ...a.items.map((i) => i.t));
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  LS.set("solscope.track.seen", seen);
  tradeTimer = setTimeout(checkTrades, 60000);
}
