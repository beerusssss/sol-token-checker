// GMGN-style pages: token tabs (trades / holders / traders), Trenches, Portfolio, settings.
import { esc, usd, price, pc, age, ago, short, avatar, toast, api, haptic, num, pct, amt, $ } from "/util.js";
import { quickSwap, settings, saveSettings, walletSheet, loadWallet, sheet } from "/trade-ui.js";
import { mountOrders } from "/pro.js";
import { gtTrades } from "/gt.js";

const SOL_RAW = (s) => { const [i, f = ""] = String(s || "0").split("."); return BigInt((i || "0") + (f + "000000000").slice(0, 9)); };
const TAG_LABEL = { dev: "DEV", creator: "DEV", sniper: "Sniper", bundler: "Bundler", smart_degen: "Smart", renowned: "KOL", kol: "KOL", rat_trader: "Insider", insider: "Insider", fresh_wallet: "Fresh", dex_bot: "Bot", whale: "Whale", top_holder: "Top", transfer_in: "Transfer in", bluechip_owner: "Bluechip", diamond_hands: "Diamond", paper_hands: "Paper" };
const TAG_CLS = { dev: "t-dev", creator: "t-dev", sniper: "t-bad", bundler: "t-bad", rat_trader: "t-bad", insider: "t-bad", smart_degen: "t-good", renowned: "t-kol", kol: "t-kol", whale: "t-whale", fresh_wallet: "t-warn", dex_bot: "t-warn" };
const tagChips = (tags, max = 3) => (tags || []).filter((t) => TAG_LABEL[t] && t !== "transfer_in").slice(0, max).map((t) => `<i class="tag ${TAG_CLS[t] || ""}">${TAG_LABEL[t]}</i>`).join("");
const solscanAcc = (a) => `https://solscan.io/account/${a}`;
const me = () => { try { return window.SolWallet && window.SolWallet.status().publicKey; } catch { return null; } };
async function myAddr() { try { const w = await loadWallet(); const s = w.status(); return s.connected ? s.publicKey : null; } catch { return null; } }

// ---------- settings sheet (global quick-buy amount, presets, slippage, priority) ----------
export function settingsSheet() {
  const sh = sheet(`<h3>Trade settings</h3>
    <div class="setf"><label>⚡ Quick-buy amount (Trenches, Smart money, copy buys)</label><div class="inrow"><input id="sQb" inputmode="decimal" value="${esc(settings.quickBuy)}"><span>SOL</span></div></div>
    <div class="setf"><label>Buy presets on token pages</label><div class="inrow3">${[0, 1, 2].map((i) => `<input data-pr="${i}" inputmode="decimal" value="${esc((settings.buyPresets || [])[i] || "")}">`).join("")}</div></div>
    <div class="setf"><label>Slippage</label><div class="pills" id="sSl">${["auto", "1", "2", "3", "5"].map((v) => `<button data-v="${v}" class="${settings.slippage === v ? "on" : ""}">${v === "auto" ? "Auto" : v + "%"}</button>`).join("")}</div></div>
    <div class="setf"><label>Priority fee</label><div class="pills" id="sPr">${[["normal", "Normal"], ["fast", "Fast"], ["turbo", "Turbo"]].map(([v, l]) => `<button data-v="${v}" class="${settings.priority === v ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <p class="tnote" style="text-align:left">Saved on this device only. Every trade still opens a confirm step and is signed in your own wallet. Platform fee (Phí nền tảng) 0.5% on swaps.</p>
    <button class="btn pri big" id="sSave">Save</button><button class="btn" data-close>Cancel</button>`);
  const pill = (id) => sh.el.querySelectorAll(`#${id} button`).forEach((b) => b.onclick = () => { sh.el.querySelectorAll(`#${id} button`).forEach((x) => x.classList.toggle("on", x === b)); haptic(); });
  pill("sSl"); pill("sPr");
  $("#sSave", sh.el).onclick = () => {
    const ok = (v) => /^\d*\.?\d+$/.test(v) && Number(v) > 0 && Number(v) <= 1000;
    const qb = $("#sQb", sh.el).value.replace(",", ".").trim(); if (!ok(qb)) { toast("Quick-buy must be a SOL amount"); return; }
    const pr = [...sh.el.querySelectorAll("[data-pr]")].map((i) => i.value.replace(",", ".").trim()).filter(ok);
    settings.quickBuy = qb; settings.buyPresets = pr.length ? pr : ["0.1", "0.5", "1"];
    settings.slippage = sh.el.querySelector("#sSl .on")?.dataset.v || settings.slippage;
    settings.priority = sh.el.querySelector("#sPr .on")?.dataset.v || settings.priority;
    saveSettings(); sh.close(); toast("Settings saved");
  };
}

// ---------- token page tabs ----------
export function tokenTabsHtml() {
  return `<section class="card ttabs" id="ttabs">
    <div class="segs" id="tSegs">${[["trades", "Trades"], ["holders", "Holders"], ["traders", "Top traders"], ["orders", "Orders"], ["safety", "Safety"], ["info", "Info"]].map(([k, l], i) => `<button data-k="${k}" class="${i === 0 ? "on" : ""}">${l}</button>`).join("")}</div>
    <div id="tBody"></div></section>`;
}
export function mountTokenTabs({ t, safetyHtml, infoHtml }) {
  const root = $("#ttabs"); if (!root) return;
  const pair = t.mainPair && t.mainPair.address;
  let cur = "trades", timer = null;
  const body = () => $("#tBody");
  const show = async (k) => {
    cur = k; clearTimeout(timer);
    root.querySelectorAll("[data-k]").forEach((b) => b.classList.toggle("on", b.dataset.k === k));
    if (k === "safety") { body().innerHTML = safetyHtml; return; }
    if (k === "info") { body().innerHTML = infoHtml; return; }
    body().innerHTML = `<div class="skel" style="height:220px"></div>`;
    if (k === "trades") return loadTrades(true);
    if (k === "holders") return loadHolders();
    if (k === "traders") return loadTraders();
    if (k === "orders") return mountOrders(body(), { mint: t.address, meta: { [t.address]: { symbol: t.symbol, icon: t.icon } } });
  };
  const onOrd = () => { if (!document.body.contains(root)) return window.removeEventListener("solscope:orders", onOrd); show("orders"); setTimeout(() => cur === "orders" && show("orders"), 8000); };
  window.addEventListener("solscope:orders", onOrd);
  async function loadTrades(first) {
    if (cur !== "trades" || !document.body.contains(root)) return;
    if (!pair) { body().innerHTML = `<div class="empty">No pool yet, so no trade feed.</div>`; return; }
    try {
      const d = await api(`/api/trades?addr=${t.address}&pair=${pair}`); if (cur !== "trades") return;
      if (d.error && !d.items.length) { try { d.items = await gtTrades(t.address, pair); if (d.items.length) d.error = null; } catch {} if (cur !== "trades") return; }
      const mine = me();
      if (!d.items.length) body().innerHTML = `<div class="empty">${d.error ? "Trade feed busy, retrying…" : "No recent trades."}</div>`;
      else body().innerHTML = `<div class="thead"><span>Age</span><span>Type</span><span>USD</span><span>${esc(t.symbol || "Amount")}</span><span>Maker</span></div>` +
        d.items.slice(0, 60).map((x) => `<a class="trow ${x.side}" data-ext href="https://solscan.io/tx/${esc(x.tx)}">
          <span class="mute">${ago(x.t)}</span><span class="sd">${x.side === "buy" ? "Buy" : "Sell"}</span><span>${usd(x.usd, x.usd < 10 ? 2 : 0)}</span>
          <span>${num(x.tok)}${x.sol ? `<small>${x.sol < 0.01 ? x.sol.toFixed(4) : x.sol.toFixed(2)} SOL</small>` : ""}</span>
          <span class="mk ${mine && x.maker === mine ? "me" : ""}">${mine && x.maker === mine ? "You" : esc(short(x.maker))}</span></a>`).join("") +
        `<div class="src">Live from GeckoTerminal · refreshes every 6s · tap a row for Solscan</div>`;
    } catch (e) { if (first) body().innerHTML = `<div class="empty">Trades unavailable: ${esc(e.message)}</div>`; }
    timer = setTimeout(() => { if (document.visibilityState === "visible") loadTrades(false); else timer = setTimeout(() => loadTrades(false), 6000); }, 6000);
  }
  async function loadHolders() {
    try {
      const d = await api(`/api/holders?addr=${t.address}`); if (cur !== "holders") return;
      if (!d.items.length) { body().innerHTML = `<div class="empty">Holders unavailable (${esc(d.error || "no data")}). Try again in a minute.</div>`; return; }
      const tc = d.tagCount || {};
      const sum = ["sniper", "bundler", "rat_trader", "smart_degen", "renowned", "dev", "fresh_wallet", "whale"].filter((k) => tc[k]).map((k) => `<span class="tag ${TAG_CLS[k] || ""}">${TAG_LABEL[k]} ${tc[k]}</span>`).join("");
      const top10 = d.items.slice(0, 10).reduce((s, h) => s + (h.pct || 0), 0);
      body().innerHTML = `<div class="hsum"><span>Top 10 hold <b>${pct(top10)}</b></span>${t.holders ? `<span>Holders <b>${t.holders.toLocaleString("en-US")}</b></span>` : ""}</div>${sum ? `<div class="tags">${sum}</div>` : ""}
        ${d.note ? `<div class="src">${esc(d.note)}</div>` : ""}
        ${d.items.map((h, i) => `<a class="hrow" data-ext href="${solscanAcc(h.addr)}"><span class="rk">${i + 1}</span>
          <span class="who"><b>${esc(h.name || h.exchange || short(h.addr))}</b><span class="tags">${tagChips(h.tags)}${h.sus ? `<i class="tag t-bad">Suspicious</i>` : ""}</span></span>
          <span class="hp"><b>${pct(h.pct, 2)}</b><small>${h.usd ? usd(h.usd, 0) : ""}</small></span>
          <i class="hbar" style="width:${Math.min(100, ((h.pct || 0) / Math.max(1e-9, d.items[0].pct || 0)) * 100).toFixed(1)}%"></i></a>`).join("")}
        <div class="src">Top ${d.items.length} holders · ${d.source === "gmgn" ? "GMGN" : "Solana RPC"}</div>`;
    } catch (e) { body().innerHTML = `<div class="empty">Holders unavailable: ${esc(e.message)}</div>`; }
  }
  async function loadTraders() {
    try {
      const d = await api(`/api/traders?addr=${t.address}`); if (cur !== "traders") return;
      if (!d.items.length) { body().innerHTML = `<div class="empty">Top traders unavailable (${esc(d.error || "no data")}). Try again in a minute.</div>`; return; }
      body().innerHTML = `<div class="thead tt"><span>#</span><span>Trader</span><span>Bought / Sold</span><span>PnL</span></div>` + d.items.map((h, i) => `<a class="hrow tr" data-ext href="${solscanAcc(h.addr)}"><span class="rk">${i + 1}</span>
          <span class="who"><b>${esc(h.name || short(h.addr))}</b><span class="tags">${tagChips(h.tags)}</span></span>
          <span class="bsx"><small class="up">${usd(h.bought, 0)}</small><small class="dn">${usd(h.sold, 0)}</small></span>
          <span class="hp"><b class="${(h.profit || 0) >= 0 ? "up" : "dn"}">${(h.profit || 0) >= 0 ? "+" : ""}${usd(h.profit, 0)}</b><small>${h.pnl != null && isFinite(h.pnl) ? (h.pnl >= 0 ? "+" : "") + num(h.pnl * 100, 0) + "%" : ""}</small></span></a>`).join("") +
        `<div class="src">Ranked by total profit · GMGN</div>`;
    } catch (e) { body().innerHTML = `<div class="empty">Top traders unavailable: ${esc(e.message)}</div>`; }
  }
  root.querySelectorAll("[data-k]").forEach((b) => b.onclick = () => { haptic(); show(b.dataset.k); });
  show("trades");
  return { show };
}

// ---------- Trenches ----------
const TR = { col: localStorage.getItem("solscope.tr.col") || "new", hideRisk: localStorage.getItem("solscope.tr.hr") === "1", pumpOnly: localStorage.getItem("solscope.tr.pump") === "1", data: null, at: 0 };
const lp = (x) => { const l = String(x || "").toLowerCase(); if (/pump/.test(l)) return "pump.fun"; if (/bonk|letsbonk/.test(l)) return "bonk"; if (/meteora|dbc|virtual/.test(l)) return "meteora"; if (/bags/.test(l)) return "bags"; if (/moon/.test(l)) return "moonshot"; if (/boop/.test(l)) return "boop"; return l ? l.replace(/_/g, " ").slice(0, 10) : ""; };
function trCard(x) {
  const s = x.safety; const lvl = s ? s.level : "na";
  const prog = x.progress != null && TR.col !== "migrated" ? `<div class="prog"><i style="width:${Math.min(100, x.progress * 100)}%"></i><span>${(x.progress * 100).toFixed(x.progress > 0.99 ? 1 : 0)}%</span></div>` : "";
  const soc = x.socials || {};
  return `<div class="tcard" data-a="${esc(x.address)}">
    <a class="tc-top" href="#/t/${esc(x.address)}">${avatar(x.icon, x.symbol)}
      <div class="tc-nm"><div><b>${esc(x.symbol || "?")}</b><span class="mute">${esc((x.name || "").slice(0, 18))}</span></div>
        <div class="tc-sub"><span class="age">${age(x.created)}</span>${lp(x.launchpad) ? `<span class="lp">${esc(lp(x.launchpad))}</span>` : ""}
          ${soc.twitter ? `<span class="si">𝕏</span>` : ""}${soc.telegram ? `<span class="si">TG</span>` : ""}${soc.website ? `<span class="si">🌐</span>` : ""}
          ${x.smart ? `<span class="si g">🧠${x.smart}</span>` : ""}${x.kol ? `<span class="si k">⭐${x.kol}</span>` : ""}</div></div>
      <span class="sc ${lvl}">${s ? s.score : "–"}</span></a>
    <div class="tc-k"><span>MC <b>${usd(x.mcap, 0)}</b></span><span>V <b>${usd(x.vol24, 0)}</b></span><span>👥 <b>${num(x.holders, 0)}</b></span>
      <span class="${(x.dev || 0) > 0.03 ? "dn" : ""}">Dev <b>${pct(x.dev)}</b></span><span class="${(x.top10 || 0) > 0.25 ? "dn" : ""}">T10 <b>${pct(x.top10, 0)}</b></span></div>
    <div class="tc-b">${prog || `<span class="mute sm">${x.completed ? "Migrated " + ago(x.completed) + " ago" : ""}</span>`}<button class="qb" data-qb="${esc(x.address)}">⚡ ${esc(settings.quickBuy)}</button></div>
  </div>`;
}
export function renderTrenches(view) {
  const cols = [["new", "🌱 New"], ["almost", "🔥 Almost bonded"], ["migrated", "🚀 Migrated"]];
  view.innerHTML = `<div class="segs big" id="trSeg">${cols.map(([k, l]) => `<button data-c="${k}" class="${TR.col === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="bar"><button class="chip ${TR.pumpOnly ? "on" : ""}" id="trPump">pump.fun only</button><button class="chip ${TR.hideRisk ? "on" : ""}" id="trRisk">Hide high-risk</button>
      <button class="chip on" id="trQb">⚡ Quick buy ${esc(settings.quickBuy)} SOL</button></div>
    <div class="meta"><span id="trCnt"></span><span id="trUpd"></span></div>
    <div id="trList">${'<div class="skel" style="height:118px"></div>'.repeat(5)}</div>
    <p class="note">Data: GMGN trenches · Score = automated safety check · Quick buy opens a confirm step, you sign in your wallet · Not financial advice</p>`;
  view.querySelectorAll("[data-c]").forEach((b) => b.onclick = () => { TR.col = b.dataset.c; localStorage.setItem("solscope.tr.col", TR.col); view.querySelectorAll("[data-c]").forEach((x) => x.classList.toggle("on", x === b)); haptic(); paintTr(); });
  $("#trPump").onclick = (e) => { TR.pumpOnly = !TR.pumpOnly; localStorage.setItem("solscope.tr.pump", TR.pumpOnly ? "1" : "0"); e.currentTarget.classList.toggle("on", TR.pumpOnly); paintTr(); };
  $("#trRisk").onclick = (e) => { TR.hideRisk = !TR.hideRisk; localStorage.setItem("solscope.tr.hr", TR.hideRisk ? "1" : "0"); e.currentTarget.classList.toggle("on", TR.hideRisk); paintTr(); };
  $("#trQb").onclick = () => settingsSheet();
  $("#trList").onclick = (e) => {
    const b = e.target.closest("[data-qb]"); if (!b) return; e.preventDefault();
    const x = [...(TR.data?.new || []), ...(TR.data?.almost || []), ...(TR.data?.migrated || [])].find((i) => i.address === b.dataset.qb); if (!x) return;
    haptic("medium"); quickSwap({ token: { address: x.address, symbol: x.symbol, decimals: x.decimals }, side: "buy", amountRaw: SOL_RAW(settings.quickBuy), safety: x.safety });
  };
  const onSet = () => { const q = $("#trQb"); if (!q) return window.removeEventListener("solscope:settings", onSet); q.textContent = `⚡ Quick buy ${settings.quickBuy} SOL`; paintTr(); };
  window.addEventListener("solscope:settings", onSet);
  const list = $("#trList");
  async function load() {
    if (!document.body.contains(list)) return;
    try { if (!TR.data || Date.now() - TR.at > 8000) { const d = await api("/api/trenches"); if (!d.error || !TR.data) { TR.data = d; TR.at = Date.now(); } } paintTr(); }
    catch (e) { if (!TR.data) list.innerHTML = `<div class="empty">Trenches unavailable: ${esc(e.message)}</div>`; }
    setTimeout(() => { if (document.visibilityState === "visible") load(); else setTimeout(load, 15000); }, 15000);
  }
  load();
}
function paintTr() {
  const list = $("#trList"); if (!list || !TR.data) return;
  let items = (TR.data[TR.col] || []).slice();
  if (TR.pumpOnly) items = items.filter((x) => lp(x.launchpad) === "pump.fun");
  if (TR.hideRisk) items = items.filter((x) => !x.safety || x.safety.level !== "red");
  if (TR.col === "new") items.sort((a, b) => (b.created || 0) - (a.created || 0));
  else if (TR.col === "almost") items.sort((a, b) => (b.progress || 0) - (a.progress || 0));
  else items.sort((a, b) => (b.completed || 0) - (a.completed || 0));
  $("#trCnt").textContent = `${items.length} tokens`;
  $("#trUpd").textContent = TR.data.error ? "Source busy, showing last data" : "Live · " + new Date(TR.data.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  list.innerHTML = items.length ? items.map(trCard).join("") : `<div class="empty">${TR.data.error ? "GMGN is busy, retrying…" : "Nothing here right now."}</div>`;
}

// ---------- Portfolio ----------
export async function renderPortfolio(view) {
  view.innerHTML = `<div class="pfh card" id="pfHead"><div class="skel" style="height:70px"></div></div><div id="pfBody"></div>`;
  const w = await loadWallet().catch(() => null);
  const paintConnect = () => { $("#pfHead").innerHTML = `<h3>Portfolio</h3><p class="mute">Connect your own wallet to see your tokens, value, PnL and recent swaps. Non-custodial: SolScope only reads your public address.</p><button class="btn pri big" id="pfCon">Connect wallet</button>`; $("#pfBody").innerHTML = ""; $("#pfCon").onclick = () => walletSheet(); };
  if (!w) { $("#pfHead").innerHTML = `<div class="empty">Wallet module failed to load.</div>`; return; }
  let seq = 0;
  async function load() {
    const s = w.status(); if (!document.body.contains($("#pfHead") || document.createElement("i"))) return;
    if (!s.connected) return paintConnect();
    const my = ++seq;
    $("#pfHead").innerHTML = `<div class="skel" style="height:70px"></div>`;
    let d; try { d = await api(`/api/portfolio?owner=${s.publicKey}`); } catch (e) { d = { error: e.message }; }
    if (my !== seq || !$("#pfHead")) return;
    const solUsd = d.solPrice ? (d.sol / 1e9) * d.solPrice : null;
    $("#pfHead").innerHTML = `<div class="pft"><div><div class="mute sm">Total value</div><div class="pfv">${d.total != null ? usd(d.total) : "–"}</div></div>
        <button class="wbtn on" id="pfW"><i class="dot"></i>${esc(short(s.publicKey))}</button></div>
      <div class="pfs"><span>◎ <b>${d.sol != null ? (d.sol / 1e9).toFixed(4) : "–"}</b> SOL${solUsd ? ` <small>${usd(solUsd)}</small>` : ""}</span><span>${d.tokens ? d.tokens.length + " tokens" : ""}</span><button class="chip" id="pfR">↻ Refresh</button></div>`;
    $("#pfW").onclick = () => walletSheet(); $("#pfR").onclick = () => { haptic(); load(); };
    if (d.error) { $("#pfBody").innerHTML = `<div class="empty">${esc(d.error)}</div>`; return; }
    const toks = d.tokens || [];
    const pnlTxt = (x) => x.pnl == null ? `<small class="mute">PnL n/a</small>` : `<small class="${x.pnl >= 0 ? "up" : "dn"}">${x.pnl >= 0 ? "+" : ""}${usd(x.pnl)} (${x.pnlPct >= 0 ? "+" : ""}${(x.pnlPct * 100).toFixed(0)}%)</small>`;
    $("#pfBody").innerHTML = `<section class="card"><h3>Holdings</h3>${toks.length ? toks.map((x) => `<div class="pfrow">
        <a class="pfl" href="#/t/${esc(x.mint)}">${avatar(x.icon, x.symbol)}<div><b>${esc(x.symbol || short(x.mint))}</b><small class="mute">${amt(x.amount)} · ${x.price ? price(x.price) : "no price"}</small></div></a>
        <div class="pfm"><b>${x.value != null ? usd(x.value) : "–"}</b>${pnlTxt(x)}</div>
        <div class="pfa"><button class="chip" data-sell="${esc(x.mint)}" data-p="50">50%</button><button class="chip dn" data-sell="${esc(x.mint)}" data-p="100">100%</button></div></div>`).join("") : `<div class="empty">No tokens in this wallet.</div>`}
      <div class="src">${esc(d.note || "")}</div></section>
      <section class="card"><h3>Open limit orders</h3><div id="pfOrd"></div></section>
      <section class="card"><h3>Recent swaps</h3>${(d.recent || []).length ? d.recent.map((a) => `<a class="trow2" data-ext href="https://solscan.io/tx/${esc(a.tx)}"><span class="sd ${a.side}">${a.side === "buy" ? "Buy" : "Sell"}</span><span><b>${esc(a.symbol || short(a.token))}</b><small class="mute">${num(a.tok)}</small></span><span>${usd(a.usd)}</span><span class="mute">${ago(a.t)}</span></a>`).join("") : `<div class="empty">${d.activityError ? "Swap history busy, try refresh." : "No swaps found."}</div>`}</section>`;
    mountOrders($("#pfOrd"), { meta: Object.fromEntries(toks.map((x) => [x.mint, { symbol: x.symbol, icon: x.icon }])) });
    $("#pfBody").onclick = (e) => {
      const b = e.target.closest("[data-sell]"); if (!b) return; const x = toks.find((t) => t.mint === b.dataset.sell); if (!x) return;
      const raw = BigInt(x.raw); const amt = b.dataset.p === "100" ? raw : raw / 2n; haptic("medium");
      quickSwap({ token: { address: x.mint, symbol: x.symbol, decimals: x.decimals }, side: "sell", amountRaw: amt });
    };
  }
  w.onChange(() => { if ($("#pfHead")) load(); });
  const onSw = () => { if (!$("#pfHead")) return window.removeEventListener("solscope:swapped", onSw); setTimeout(load, 2500); };
  window.addEventListener("solscope:swapped", onSw);
  load();
}
