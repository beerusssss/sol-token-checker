// SolScope trade panel (non-custodial). Quotes + unsigned tx from our server (Jupiter); user signs in their own wallet.
const SOL = "So11111111111111111111111111111111111111112";
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const tg = window.Telegram && window.Telegram.WebApp;
const inTg = !!(tg && tg.platform && tg.platform !== "unknown");
const PEND_KEY = "solscope.pending.v1";
const SET_KEY = "solscope.trade.settings.v1";

let walletMod = null;
export async function loadWallet() { if (!walletMod) walletMod = (await import("/vendor/wallet.js")).default || window.SolWallet; return walletMod; }

// ---------- helpers ----------
function toRaw(str, decimals) { // decimal string -> raw BigInt
  const [i, f = ""] = String(str).trim().split("."); if (!/^\d*$/.test(i) || !/^\d*$/.test(f)) return null;
  return BigInt((i || "0") + (f + "0".repeat(decimals)).slice(0, decimals));
}
function fromRaw(raw, decimals, max = 6) {
  raw = BigInt(raw || 0); const neg = raw < 0n; if (neg) raw = -raw; const d = 10n ** BigInt(decimals);
  const i = raw / d; let f = (raw % d).toString().padStart(decimals, "0");
  let digits = max; if (i === 0n) { const lead = f.match(/^0*/)[0].length; digits = Math.max(max, lead + 3); }
  f = f.slice(0, digits).replace(/0+$/, "");
  return (neg ? "-" : "") + Number(i).toLocaleString("en-US") + (f ? "." + f : "");
}
const short = (a) => a ? a.slice(0, 4) + "…" + a.slice(-4) : "";
async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || r.statusText); return d;
}
function openExt(url) { if (tg && inTg) { if (/^https:\/\/t\.me\//.test(url)) tg.openTelegramLink(url); else tg.openLink(url); } else location.href = url; }
const haptic = (t = "light") => { try { tg && tg.HapticFeedback && tg.HapticFeedback.impactOccurred(t); } catch {} };

// ---------- state ----------
export const settings = Object.assign({ slippage: "auto", priority: "fast", quickBuy: "0.1", buyPresets: ["0.1", "0.5", "1"] }, JSON.parse(localStorage.getItem(SET_KEY) || "{}"));
export const saveSettings = () => { localStorage.setItem(SET_KEY, JSON.stringify(settings)); window.dispatchEvent(new Event("solscope:settings")); };
export function walletStatus() { return walletMod ? walletMod.status() : { connected: false }; }
let T = null; // current token context

export function tradeCardHtml() {
  return `<section class="card trade" id="trade">
    <div class="trh"><div class="bs2"><button data-side="buy" class="on">Buy</button><button data-side="sell">Sell</button></div>
      <button class="wbtn" id="wBtn">Connect wallet</button></div>
    <div class="bal" id="tBal">Connect your own wallet to trade. Non-custodial: we never see your keys.</div>
    <div id="tAmt"></div>
    <div class="opt"><span>Slippage</span><div class="pills" id="slip">${["auto", "1", "2", "3", "5"].map((v) => `<button data-v="${v}">${v === "auto" ? "Auto" : v + "%"}</button>`).join("")}</div></div>
    <div class="opt"><span>Priority fee</span><div class="pills" id="prio">${[["normal", "Normal"], ["fast", "Fast"], ["turbo", "Turbo"]].map(([v, l]) => `<button data-v="${v}">${l}</button>`).join("")}</div></div>
    <div class="qbox" id="tQuote"><div class="qrow"><span>Quote</span><b>Choose an amount</b></div></div>
    <div id="tWarn"></div>
    <button class="btn pri big" id="tGo" disabled>Buy</button>
    <div id="tRes"></div>
    <div class="trx"><button class="btn" id="tLimit">🎯 Limit / Take profit</button><button class="btn" id="tAlert">🔔 Alert</button></div>
    <p class="tnote">Swaps route through Jupiter. You sign every transaction in your own wallet. Not financial advice.</p>
  </section>`;
}

export async function mountTrade(token, safety) {
  T = { token, safety, side: "buy", amountStr: "0.1", pct: 50, quote: null, qerr: null, bal: null, qTimer: null, seq: 0, fee: { enabled: false, bps: 0 } };
  const root = $("#trade"); if (!root) return;
  root.querySelectorAll("[data-side]").forEach((b) => b.onclick = () => { T.side = b.dataset.side; root.querySelectorAll("[data-side]").forEach((x) => x.classList.toggle("on", x === b)); haptic(); renderAmt(); requote(); });
  const pills = (id, key) => { const el = $("#" + id); const paint = () => el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === settings[key])); el.querySelectorAll("button").forEach((b) => b.onclick = () => { settings[key] = b.dataset.v; saveSettings(); paint(); haptic(); requote(); }); paint(); };
  pills("slip", "slippage"); pills("prio", "priority");
  $("#wBtn").onclick = () => walletSheet();
  $("#tGo").onclick = () => go();
  renderAmt();
  api("/api/trade/config").then((c) => { T.fee = c.fee; renderQuote(); }).catch(() => {});
  const w = await loadWallet().catch(() => null);
  if (!w) { $("#tBal").textContent = "Wallet module failed to load."; return; }
  w.onChange(() => { paintWallet(); refreshBal(); requote(); });
  paintWallet(); refreshBal(); requote();
  clearInterval(window.__tqInt); window.__tqInt = setInterval(() => { if (!document.body.contains(root)) return clearInterval(window.__tqInt); if (document.visibilityState === "visible" && !$(".sheet")) requote(true); }, 15000);
  // returning from Phantom deeplink?
  const pr = window.__phantomResult; window.__phantomResult = null;
  if (pr && pr.token === token.address) handlePhantomReturn(pr);
}

function paintWallet() {
  if (!$("#wBtn")) return;
  const s = walletMod && walletMod.status();
  $("#wBtn").innerHTML = s && s.connected ? `<i class="dot"></i>${esc(short(s.publicKey))}` : "Connect wallet";
  $("#wBtn").classList.toggle("on", !!(s && s.connected));
}
async function refreshBal() {
  const s = walletMod && walletMod.status(); const el = $("#tBal"); if (!el) return;
  if (!s || !s.connected) { T.bal = null; el.textContent = "Connect your own wallet to trade. Non-custodial: we never see your keys."; renderAmt(); return; }
  try {
    const b = await api(`/api/trade/balances?owner=${s.publicKey}&mint=${T.token.address}`);
    T.bal = b; if (T.token.decimals == null && b.token.decimals != null) T.token.decimals = b.token.decimals;
    el.innerHTML = `<span>◎ <b>${fromRaw(b.sol, 9, 4)}</b> SOL</span><span><b>${fromRaw(b.token.raw, T.token.decimals ?? 6, 4)}</b> ${esc(T.token.symbol)}</span>`;
  } catch (e) { el.textContent = "Balance unavailable: " + e.message; }
  renderAmt();
}
function renderAmt() {
  const el = $("#tAmt"); if (!el) return;
  if (T.side === "buy") {
    const presets = (settings.buyPresets || ["0.1", "0.5", "1"]).slice(0, 3);
    el.innerHTML = `<div class="amts">${presets.map((v) => `<button data-a="${v}" class="${T.amountStr === v ? "on" : ""}">${v} SOL</button>`).join("")}
      <label class="cust ${presets.includes(T.amountStr) ? "" : "on"}"><input id="tCustom" inputmode="decimal" placeholder="Other" value="${presets.includes(T.amountStr) ? "" : esc(T.amountStr)}"><span>SOL</span></label></div>`;
    el.querySelectorAll("[data-a]").forEach((b) => b.onclick = () => { T.amountStr = b.dataset.a; haptic(); renderAmt(); requote(); });
    const ci = $("#tCustom"); ci.oninput = () => { const v = ci.value.replace(",", "."); if (/^\d*\.?\d*$/.test(v) && Number(v) > 0) { T.amountStr = v; el.querySelectorAll("[data-a]").forEach((b) => b.classList.remove("on")); ci.parentNode.classList.add("on"); requote(); } };
  } else {
    el.innerHTML = `<div class="amts">${[25, 50, 100].map((p) => `<button data-p="${p}" class="${T.pct === p ? "on" : ""}">${p === 100 ? "Max" : p + "%"}</button>`).join("")}</div>
      <div class="sellamt">${T.bal ? `Selling <b>${fromRaw(sellRaw(), T.token.decimals ?? 6, 4)}</b> ${esc(T.token.symbol)}` : "Connect a wallet to see your token balance."}</div>`;
    el.querySelectorAll("[data-p]").forEach((b) => b.onclick = () => { T.pct = +b.dataset.p; haptic(); renderAmt(); requote(); });
  }
}
function sellRaw() { if (!T.bal) return 0n; const r = BigInt(T.bal.token.raw || 0); return T.pct === 100 ? r : (r * BigInt(T.pct)) / 100n; }
function inputRaw() {
  if (T.side === "buy") return toRaw(T.amountStr, 9);
  return sellRaw();
}

function requote(silent) {
  clearTimeout(T.qTimer);
  T.qTimer = setTimeout(async () => {
    const raw = inputRaw(); const seq = ++T.seq;
    if (!raw || raw <= 0n) { T.quote = null; T.qerr = T.side === "sell" ? (T.bal ? "No tokens to sell" : "Connect a wallet to sell") : "Enter an amount"; renderQuote(); return; }
    if (!silent) { $("#tQuote").classList.add("loading"); }
    try {
      const s = walletMod && walletMod.status();
      const q = await api(`/api/trade/quote?side=${T.side}&mint=${T.token.address}&amount=${raw}&slippage=${settings.slippage}${s && s.connected ? "&user=" + s.publicKey : ""}`);
      if (seq !== T.seq) return; T.quote = q; T.qerr = null; T.qAt = Date.now();
    } catch (e) { if (seq !== T.seq) return; T.quote = null; T.qerr = /could not find any route|no route|not tradable|TOKEN_NOT_TRADABLE/i.test(e.message) ? "No swap route for this token yet (it may still be on the bonding curve with no Jupiter route, or have no liquidity)." : e.message; }
    renderQuote();
  }, silent ? 0 : 350);
}
function impactPct() { return T.quote ? Number(T.quote.quote.priceImpactPct || 0) * 100 : 0; }
function riskInfo() {
  const s = T.safety; const imp = impactPct(); const out = [];
  if (s && (s.level === "red" || s.score < 50)) out.push({ lvl: "red", txt: `High-risk token: safety score ${s.score}/100. ${s.checks.filter((c) => c.status === "fail").slice(0, 3).map((c) => c.label).join(" · ")}` });
  else if (s && s.level === "yellow") out.push({ lvl: "yellow", txt: `Caution: safety score ${s.score}/100. Read the safety reasons below.` });
  if (imp >= 15) out.push({ lvl: "red", txt: `Very high price impact: ${imp.toFixed(1)}%. You will get much less than market price.` });
  else if (imp >= 5) out.push({ lvl: "yellow", txt: `High price impact: ${imp.toFixed(1)}%.` });
  if (T.side === "buy" && T.bal) { const raw = inputRaw() || 0n; if (raw + 10_000_000n > BigInt(T.bal.sol)) out.push({ lvl: "red", txt: "Not enough SOL (keep ~0.01 SOL for fees and token account rent)." }); }
  return out;
}
function renderQuote() {
  const el = $("#tQuote"); if (!el) return; el.classList.remove("loading");
  const feeLine = (q) => {
    const on = q ? q.fee.enabled : T.fee.enabled; const bps = q ? q.fee.bps : (T.fee.enabled ? T.fee.bps : 0);
    let amt = "";
    if (q && on) { const solRaw = T.side === "buy" ? BigInt(q.quote.inAmount) * BigInt(bps) / 10000n : BigInt(q.fee.amount || 0); amt = ` (≈ ${fromRaw(solRaw, 9, 6)} SOL)`; }
    return `<div class="qrow fee"><span>Phí nền tảng ${on ? (bps / 100).toString() : "0"}%</span><b>${on ? "platform fee" + amt : "not active"}</b></div>`;
  };
  if (!T.quote) { el.innerHTML = `<div class="qrow"><span>Quote</span><b class="mute">${esc(T.qerr || "…")}</b></div>${feeLine(null)}`; paintGo(); $("#tWarn").innerHTML = riskHtml(); return; }
  const q = T.quote.quote; const dec = T.token.decimals ?? 6;
  const outDec = T.side === "buy" ? dec : 9; const outSym = T.side === "buy" ? T.token.symbol : "SOL";
  const route = (q.routePlan || []).map((r) => r.swapInfo.label).filter((v, i, a) => a.indexOf(v) === i).join(" → ");
  const imp = impactPct();
  el.innerHTML = `
    <div class="qrow main"><span>You receive</span><b>${fromRaw(q.outAmount, outDec, 4)} ${esc(outSym)}</b></div>
    <div class="qrow"><span>Minimum received</span><b>${fromRaw(q.otherAmountThreshold, outDec, 4)} ${esc(outSym)}</b></div>
    <div class="qrow"><span>Price impact</span><b class="${imp >= 15 ? "red" : imp >= 5 ? "yel" : ""}">${imp < 0.01 ? "<0.01" : imp.toFixed(2)}%</b></div>
    <div class="qrow"><span>Slippage</span><b>${T.quote.auto ? "Auto (max 3%)" : (T.quote.slippageBps / 100) + "%"}</b></div>
    <div class="qrow"><span>Route</span><b>${esc(route || "–")}</b></div>
    ${feeLine(T.quote)}`;
  $("#tWarn").innerHTML = riskHtml(); paintGo();
}
function riskHtml() { return riskInfo().map((w) => `<div class="warn ${w.lvl}">${w.lvl === "red" ? "⛔" : "⚠️"} ${esc(w.txt)}</div>`).join(""); }
function paintGo() {
  const b = $("#tGo"); if (!b) return; const s = walletMod && walletMod.status();
  if (!s || !s.connected) { b.disabled = false; b.textContent = "Connect wallet"; b.className = "btn pri big"; return; }
  b.disabled = !T.quote; b.textContent = `${T.side === "buy" ? "Buy" : "Sell"} ${T.token.symbol}`; b.className = "btn big " + (T.side === "buy" ? "buy" : "sell");
}

// ---------- wallet sheet ----------
export function sheet(html) {
  const d = document.createElement("div"); d.className = "sheet"; d.innerHTML = `<div class="sbg"></div><div class="sbox">${html}</div>`;
  document.body.appendChild(d); requestAnimationFrame(() => d.classList.add("on"));
  const close = () => { d.classList.remove("on"); setTimeout(() => d.remove(), 200); };
  d.querySelector(".sbg").onclick = close; d.querySelectorAll("[data-close]").forEach((x) => x.onclick = close);
  return { el: d, close };
}
export async function walletSheet() {
  const w = await loadWallet(); const s = w.status();
  if (s.connected) {
    const sh = sheet(`<h3>Wallet</h3><div class="wrow"><b>${esc(s.wallet)}</b><span class="mono">${esc(s.publicKey)}</span></div>
      <a class="btn" target="_blank" rel="noopener" href="https://solscan.io/account/${esc(s.publicKey)}">View on Solscan</a>
      <button class="btn danger" id="wDis">Disconnect</button><button class="btn" data-close>Close</button>`);
    $("#wDis", sh.el).onclick = async () => { await w.disconnect(); sh.close(); };
    return;
  }
  const list = w.list(); const here = T && document.getElementById("trade") ? location.origin + "/#/t/" + T.token.address : location.href;
  const mobile = w.isMobile || inTg;
  const phIcon = esc((list.find((x) => x.name === "Phantom") || {}).icon || "/icons/icon-192.png");
  const items = list.map((x) => `<button class="wopt" data-w="${esc(x.name)}"><img src="${esc(x.icon)}" alt=""><b>${esc(x.mobile ? "Mobile wallet app" : x.name)}</b><span>${x.mobile ? "Phantom, Solflare… on this phone" : x.ready === "Installed" ? "Detected" : x.installed ? "Web / app sign-in" : "Not installed"}</span></button>`).join("");
  const mob = mobile ? `<div class="wsec">On a phone / in Telegram</div>
      <button class="wopt" id="wPhDl"><img src="${phIcon}" alt=""><b>Phantom app</b><span>Connect via deeplink</span></button>
      <button class="wopt" id="wPhBr"><img src="${phIcon}" alt=""><b>Open in Phantom browser</b><span>Best inside Telegram</span></button>
      <button class="wopt" id="wSfBr"><img src="https://solflare.com/favicon.ico" alt=""><b>Open in Solflare browser</b><span>Uses Solflare's in-app browser</span></button>` : "";
  const sh = sheet(`<h3>Connect a wallet</h3><p class="mute sm">SolScope never asks for your seed phrase or private key. You approve each swap in your wallet.</p>
    ${mobile ? mob + `<div class="wsec">Browser wallets</div>` : ""}${items}<button class="btn" data-close>Cancel</button>`);
  sh.el.querySelectorAll("[data-w]").forEach((b) => b.onclick = async () => {
    const name = b.dataset.w; const item = list.find((x) => x.name === name);
    if (!item.installed && !item.mobile && item.url) { openExt(item.url); return; }
    try { b.classList.add("busy"); await w.connect(name); sh.close(); haptic("medium"); }
    catch (e) { b.classList.remove("busy"); toast(e.message || "Connection failed"); }
  });
  if (mobile) {
    $("#wPhDl", sh.el).onclick = () => w.phantomDeeplink.connect(T && document.getElementById("trade") ? T.token.address : null);
    $("#wPhBr", sh.el).onclick = () => openExt(`https://phantom.app/ul/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(location.origin)}`);
    $("#wSfBr", sh.el).onclick = () => openExt(`https://solflare.com/ul/v1/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(location.origin)}`);
  }
}
export function toast(msg) { const t = document.getElementById("toast"); if (!t) return; t.textContent = msg; t.classList.add("on"); clearTimeout(window.__tt); window.__tt = setTimeout(() => t.classList.remove("on"), 2200); }

// ---------- trade flow ----------
async function go() {
  const w = await loadWallet(); const s = w.status();
  if (!s.connected) return walletSheet();
  if (!T.quote) return;
  if (Date.now() - T.qAt > 20000) { requote(true); await new Promise((r) => setTimeout(r, 1200)); if (!T.quote) return; }
  const q = T.quote.quote; const dec = T.token.decimals ?? 6; const risks = riskInfo(); const red = risks.some((r) => r.lvl === "red");
  const inTxt = T.side === "buy" ? `${fromRaw(q.inAmount, 9, 4)} SOL` : `${fromRaw(q.inAmount, dec, 4)} ${T.token.symbol}`;
  const outTxt = T.side === "buy" ? `${fromRaw(q.outAmount, dec, 4)} ${T.token.symbol}` : `${fromRaw(q.outAmount, 9, 6)} SOL`;
  confirmFlow({ side: T.side, token: T.token, quote: T.quote, risks, inTxt, outTxt, publicKey: s.publicKey, onSent: (sig) => onSent(sig, inTxt, outTxt) });
}

// Shared confirm sheet: review -> build unsigned tx on server (Jupiter) -> sign + send in the user's wallet.
function confirmFlow({ side, token, quote, risks, inTxt, outTxt, publicKey, onSent: sent }) {
  const red = risks.some((r) => r.lvl === "red");
  const imp = Number(quote.quote.priceImpactPct || 0) * 100;
  const feeTxt = quote.fee.enabled ? `Phí nền tảng ${quote.fee.bps / 100}%` : "Phí nền tảng 0%";
  const sh = sheet(`<h3>Confirm ${side === "buy" ? "buy" : "sell"} ${esc(token.symbol || "")}</h3>
    <div class="cf"><div><span>You pay</span><b>${esc(inTxt)}</b></div><div class="arrow">↓</div><div><span>You receive (est.)</span><b>${esc(outTxt)}</b></div></div>
    <div class="qbox sm"><div class="qrow"><span>Price impact</span><b>${imp.toFixed(2)}%</b></div><div class="qrow"><span>Slippage</span><b>${quote.auto ? "Auto" : quote.slippageBps / 100 + "%"}</b></div><div class="qrow"><span>Priority</span><b>${esc(settings.priority)}</b></div><div class="qrow fee"><span>${esc(feeTxt)}</span><b>${quote.fee.enabled ? "included in quote" : "–"}</b></div><div class="qrow"><span>Wallet</span><b>${esc(short(publicKey))}</b></div></div>
    ${risks.map((r) => `<div class="warn ${r.lvl}">${r.lvl === "red" ? "⛔" : "⚠️"} ${esc(r.txt)}</div>`).join("")}
    ${red ? `<label class="ack"><input type="checkbox" id="cfAck"> I understand the risks and may lose all of this money.</label>` : ""}
    <button class="btn big ${side}" id="cfGo" ${red ? "disabled" : ""}>Confirm & sign in wallet</button><button class="btn" data-close>Cancel</button>
    <p class="tnote">Your wallet will show the final transaction. Network + priority fees apply.</p>`);
  const btn = $("#cfGo", sh.el); const ack = $("#cfAck", sh.el); if (ack) ack.onchange = () => (btn.disabled = !ack.checked);
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = "Building transaction…";
    try {
      const w = await loadWallet();
      const built = await api("/api/trade/swap", { quoteResponse: quote.quote, userPublicKey: publicKey, priority: settings.priority, auto: quote.auto });
      if (built.simulationError) throw new Error("Swap would fail: " + (built.simulationError.error || JSON.stringify(built.simulationError)));
      btn.textContent = "Approve in your wallet…";
      localStorage.setItem(PEND_KEY, JSON.stringify({ token: token.address, side, inTxt, outTxt, at: Date.now() }));
      const sig = await w.signAndSend(built.swapTransaction, token.address); // deeplink sessions redirect away here
      sh.close(); sent(sig);
    } catch (e) {
      btn.disabled = false; btn.textContent = "Confirm & sign in wallet";
      toast(/reject|cancel|declin/i.test(e.message || "") ? "Cancelled in wallet" : (e.message || "Swap failed").slice(0, 140));
    }
  };
}

// One-tap trades from lists (Trenches, Portfolio, Smart money, Tracker). Still shows the confirm sheet and the user signs.
export async function quickSwap({ token, side = "buy", amountRaw, safety = null }) {
  const w = await loadWallet(); const s = w.status();
  if (!s.connected) { toast("Connect a wallet first"); return walletSheet(); }
  amountRaw = BigInt(amountRaw || 0); if (amountRaw <= 0n) { toast(side === "sell" ? "Nothing to sell" : "Set a quick-buy amount"); return; }
  const tok = { address: token.address, symbol: token.symbol || short(token.address), decimals: token.decimals ?? null };
  txPop(`Getting ${side} quote for ${esc(tok.symbol)}…`, "pend");
  let q, bal = null;
  try {
    [q, bal] = await Promise.all([
      api(`/api/trade/quote?side=${side}&mint=${tok.address}&amount=${amountRaw}&slippage=${settings.slippage}&user=${s.publicKey}`),
      api(`/api/trade/balances?owner=${s.publicKey}&mint=${tok.address}`).catch(() => null),
    ]);
  } catch (e) { txPop(/route|tradable/i.test(e.message) ? "No swap route for this token yet." : "Quote failed: " + esc(e.message), "bad", 5000); return; }
  txPop(null);
  if (tok.decimals == null) tok.decimals = bal && bal.token && bal.token.decimals != null ? bal.token.decimals : 6;
  const qq = q.quote; const dec = tok.decimals;
  const imp = Number(qq.priceImpactPct || 0) * 100; const risks = [];
  if (safety && (safety.level === "red" || safety.score < 50)) risks.push({ lvl: "red", txt: `High-risk token: safety score ${safety.score}/100${safety.fails && safety.fails.length ? ". " + safety.fails.join(" · ") : ""}` });
  else if (safety && safety.level === "yellow") risks.push({ lvl: "yellow", txt: `Caution: safety score ${safety.score}/100.` });
  else if (!safety && side === "buy") risks.push({ lvl: "yellow", txt: "No safety score loaded for this token. Open its page to check it first." });
  if (imp >= 15) risks.push({ lvl: "red", txt: `Very high price impact: ${imp.toFixed(1)}%.` }); else if (imp >= 5) risks.push({ lvl: "yellow", txt: `High price impact: ${imp.toFixed(1)}%.` });
  if (side === "buy" && bal && amountRaw + 10_000_000n > BigInt(bal.sol)) risks.push({ lvl: "red", txt: "Not enough SOL (keep ~0.01 SOL for fees and token account rent)." });
  const inTxt = side === "buy" ? `${fromRaw(qq.inAmount, 9, 4)} SOL` : `${fromRaw(qq.inAmount, dec, 4)} ${tok.symbol}`;
  const outTxt = side === "buy" ? `${fromRaw(qq.outAmount, dec, 4)} ${tok.symbol}` : `${fromRaw(qq.outAmount, 9, 6)} SOL`;
  confirmFlow({ side, token: tok, quote: q, risks, inTxt, outTxt, publicKey: s.publicKey, onSent: (sig) => watchTx(sig, inTxt, outTxt) });
}
function txPop(html, cls = "pend", hideMs = 0) {
  let el = document.getElementById("txpop");
  if (!html) { if (el) el.classList.remove("on"); return; }
  if (!el) { el = document.createElement("div"); el.id = "txpop"; document.body.appendChild(el); el.onclick = (e) => { if (!e.target.closest("a")) el.classList.remove("on"); }; }
  el.className = "txpop on " + cls; el.innerHTML = html;
  clearTimeout(window.__txp); if (hideMs) window.__txp = setTimeout(() => el.classList.remove("on"), hideMs);
}
async function watchTx(sig, inTxt, outTxt) {
  localStorage.removeItem(PEND_KEY); haptic("heavy");
  const link = `<a href="https://solscan.io/tx/${sig}" target="_blank" rel="noopener">Solscan ↗</a>`;
  txPop(`<b>Submitted</b><span>${esc(inTxt)} → ${esc(outTxt)}</span>${link}`, "pend");
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const r = await api("/api/rpc", { jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[sig], { searchTransactionHistory: false }] });
      const st = r.result && r.result.value && r.result.value[0];
      if (st && st.err) { txPop(`<b>Failed on-chain</b><span>Often slippage. Network fee was used.</span>${link}`, "bad", 12000); return; }
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { txPop(`<b>✅ Confirmed</b><span>${esc(inTxt)} → ${esc(outTxt)}</span>${link}`, "ok", 10000); window.dispatchEvent(new Event("solscope:swapped")); return; }
    } catch {}
  }
  txPop(`<b>Not confirmed yet</b>${link}`, "pend", 10000);
}

async function handlePhantomReturn(pr) {
  const pend = JSON.parse(localStorage.getItem(PEND_KEY) || "null");
  if (pr.error) { toast("Phantom: " + pr.error); return; }
  if (pr.kind === "connect") { toast("Phantom connected"); return; }
  if (pr.kind === "sign" && pr.signedTx) {
    showRes(`<div class="res pend">Sending signed transaction…</div>`);
    try { const r = await api("/api/trade/send", { tx: pr.signedTx }); onSent(r.signature, pend?.inTxt || "", pend?.outTxt || ""); }
    catch (e) { showRes(`<div class="res bad">Send failed: ${esc(e.message)}. If the quote expired, try again.</div>`); }
  }
}
function showRes(html) { const el = $("#tRes"); if (el) el.innerHTML = html; }
async function onSent(sig, inTxt, outTxt) {
  localStorage.removeItem(PEND_KEY); haptic("heavy");
  const link = `https://solscan.io/tx/${sig}`;
  const paint = (st, cls) => showRes(`<div class="res ${cls}"><b>${st}</b><span>${esc(inTxt)} → ${esc(outTxt)}</span><a href="${link}" target="_blank" rel="noopener" data-ext>View on Solscan ↗</a></div>`);
  paint("Submitted · waiting for confirmation…", "pend");
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const r = await api("/api/rpc", { jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[sig], { searchTransactionHistory: false }] });
      const st = r.result && r.result.value && r.result.value[0];
      if (st && st.err) { paint("Transaction failed on-chain (often slippage). No tokens swapped; network fee was used.", "bad"); refreshBal(); return; }
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { paint("✅ Swap confirmed", "ok"); refreshBal(); requote(true); return; }
    } catch {}
  }
  paint("Not confirmed yet. Check Solscan.", "pend");
}
