// SolScope front-end: vanilla JS, hash routing, Telegram Mini App aware.
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const tg = window.Telegram && window.Telegram.WebApp;
const inTg = !!(tg && tg.initData !== undefined && tg.platform && tg.platform !== "unknown");

// ---------- Telegram ----------
if (tg) {
  try {
    tg.ready(); tg.expand();
    const p = tg.themeParams || {};
    // keep the premium dark look, but adopt Telegram colors when the user runs a dark theme
    if (tg.colorScheme === "dark" && p.bg_color) {
      const r = document.documentElement.style;
      r.setProperty("--bg", p.bg_color);
      if (p.secondary_bg_color) { r.setProperty("--bg2", p.secondary_bg_color); }
      if (p.text_color) r.setProperty("--text", p.text_color);
      if (p.hint_color) r.setProperty("--mute", p.hint_color);
      if (p.button_color) r.setProperty("--accent", p.button_color);
    }
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#07090d";
    tg.setHeaderColor && tg.setHeaderColor(bg); tg.setBackgroundColor && tg.setBackgroundColor(bg);
    tg.BackButton && tg.BackButton.onClick(() => (history.length > 1 ? history.back() : (location.hash = "#/")));
  } catch (e) { /* not in telegram */ }
}
const haptic = (t = "light") => { try { tg && tg.HapticFeedback && tg.HapticFeedback.impactOccurred(t); } catch {} };

import { tradeCardHtml, mountTrade, loadWallet } from "/trade-ui.js";
// ---------- utils ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function usd(n, d = 2) {
  if (n === null || n === undefined || isNaN(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(d);
}
function price(p) {
  if (!p && p !== 0) return "–";
  if (p >= 1) return "$" + p.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (p >= 0.0001) return "$" + p.toPrecision(4);
  const s = p.toExponential(3); const [m, e] = s.split("e-"); const z = Number(e) - 1;
  return `$0.0<sub>${z}</sub>${m.replace(".", "").slice(0, 4)}`;
}
function pc(v, label) {
  if (v === null || v === undefined || isNaN(v)) return `<span class="pc na">${label ? `<small>${label}</small>` : ""}–</span>`;
  const c = v > 0 ? "up" : v < 0 ? "dn" : "na";
  const t = Math.abs(v) >= 1000 ? (v / 1000).toFixed(1) + "K" : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1);
  return `<span class="pc ${c}">${label ? `<small>${label}</small>` : ""}${v > 0 ? "+" : ""}${t}%</span>`;
}
function age(ms) {
  if (!ms) return "–";
  const s = (Date.now() - ms) / 1000;
  if (s < 3600) return Math.max(1, Math.floor(s / 60)) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  if (s < 86400 * 60) return Math.floor(s / 86400) + "d";
  return Math.floor(s / 86400 / 30) + "mo";
}
const short = (a) => a ? a.slice(0, 4) + "…" + a.slice(-4) : "";
function avatar(icon, sym) {
  const l = esc((sym || "?").slice(0, 2).toUpperCase());
  return icon ? `<div class="av"><img loading="lazy" src="${esc(icon)}" alt="" onerror="this.parentNode.textContent='${l}'"></div>` : `<div class="av">${l}</div>`;
}
let toastT;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 1600); }
async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); }
  haptic("medium"); toast("Address copied");
}
function openLink(url) {
  if (!url) return;
  if (tg && inTg) { if (/^https:\/\/t\.me\//.test(url) && tg.openTelegramLink) tg.openTelegramLink(url); else tg.openLink(url); }
  else window.open(url, "_blank", "noopener");
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-ext]"); if (a) { e.preventDefault(); openLink(a.href); }
  const c = e.target.closest("[data-copy]"); if (c) { e.preventDefault(); copy(c.dataset.copy); }
});
async function api(path) {
  const r = await fetch(path); const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText); return d;
}

// ---------- watchlist ----------
const WL_KEY = "solscope.watchlist.v1";
const wl = { get() { try { return JSON.parse(localStorage.getItem(WL_KEY)) || []; } catch { return []; } },
  has(a) { return this.get().some((x) => x.address === a); },
  toggle(t) { let l = this.get(); if (l.some((x) => x.address === t.address)) l = l.filter((x) => x.address !== t.address); else l.unshift({ address: t.address, symbol: t.symbol, name: t.name, icon: t.icon }); localStorage.setItem(WL_KEY, JSON.stringify(l.slice(0, 60))); return this.has(t.address); } };

// ---------- home ----------
const state = { tab: localStorage.getItem("solscope.tab") || "trending", sort: "default", tf: "h24", minLiq: 0, maxAge: 0, hideFlagged: false, data: {} };
const SORTS = [["default", "Default"], ["vol24", "Volume 24h"], ["liq", "Liquidity"], ["mcap", "Market cap"], ["m5", "Change 5m"], ["h1", "Change 1h"], ["h24", "Change 24h"], ["created", "Newest"], ["txns", "Txns 24h"]];
function rowHtml(i) {
  const flags = i.q && i.q.flags ? (i.q.flags.length ? `<span class="flag">⚠ ${i.q.flags.length}</span>` : `<span class="flag ok">✓</span>`) : "";
  return `<a class="row" href="#/t/${esc(i.address)}">
    ${avatar(i.icon, i.symbol)}
    <div class="nm"><div class="s"><span class="t">${esc(i.symbol)}</span><span class="age">${age(i.created)}</span>${flags}</div>
      <div class="n">${esc(i.name || "")} · ${short(i.address)}</div></div>
    <div class="rt"><div class="p">${price(i.price)}</div><div class="ch">${pc(i.m5, "5m")}${pc(i.h1, "1h")}${pc(i.h24, "24h")}</div></div>
    <div class="k"><span>Vol <b>${usd(i.vol24, 0)}</b></span><span>Liq <b>${usd(i.liq, 0)}</b></span><span>MC <b>${usd(i.mcap, 0)}</b></span><span>Txns <b>${((i.buys24 || 0) + (i.sells24 || 0)).toLocaleString("en-US")}</b></span></div>
  </a>`;
}
function filtered(items) {
  let l = items.slice();
  if (state.minLiq) l = l.filter((i) => (i.liq || 0) >= state.minLiq);
  if (state.maxAge) l = l.filter((i) => i.created && Date.now() - i.created <= state.maxAge * 3600e3);
  if (state.hideFlagged) l = l.filter((i) => !(i.q && i.q.flags && i.q.flags.length));
  const k = state.sort;
  if (k === "txns") l.sort((a, b) => ((b.buys24 || 0) + (b.sells24 || 0)) - ((a.buys24 || 0) + (a.sells24 || 0)));
  else if (k !== "default") l.sort((a, b) => (b[k] ?? -Infinity) - (a[k] ?? -Infinity));
  return l;
}
function renderHome() {
  tg && tg.BackButton && tg.BackButton.hide();
  const chip = (on, attr, label) => `<button class="chip ${on ? "on" : ""}" ${attr}>${label}</button>`;
  view.innerHTML = `
    <div class="tabs">${[["trending", "🔥 Trending"], ["new", "✨ New pairs"], ["watch", "★ Watchlist"]].map(([k, l]) => `<button data-tab="${k}" class="${state.tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="bar">
      <select class="chip on" id="sortSel">${SORTS.map(([k, l]) => `<option value="${k}" ${state.sort === k ? "selected" : ""}>Sort: ${l}</option>`).join("")}</select>
      ${[[0, "Any liq"], [10000, "Liq ≥ $10K"], [50000, "≥ $50K"], [250000, "≥ $250K"]].map(([v, l]) => chip(state.minLiq === v, `data-liq="${v}"`, l)).join("")}
    </div>
    <div class="bar">
      ${[[0, "Any age"], [1, "< 1h"], [6, "< 6h"], [24, "< 24h"], [168, "< 7d"]].map(([v, l]) => chip(state.maxAge === v, `data-age="${v}"`, l)).join("")}
      ${chip(state.hideFlagged, `data-hf`, "Hide ⚠ flagged")}
    </div>
    <div class="meta"><span id="cnt"></span><span id="upd"></span></div>
    <div class="list" id="list">${'<div class="skel"></div>'.repeat(7)}</div>
    <p class="note">Data: DexScreener, GMGN, RugCheck · Not financial advice · <a href="/privacy" style="text-decoration:underline">Privacy</a></p>`;
  view.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => { state.tab = b.dataset.tab; localStorage.setItem("solscope.tab", state.tab); haptic(); renderHome(); });
  view.querySelectorAll("[data-liq]").forEach((b) => b.onclick = () => { state.minLiq = +b.dataset.liq; haptic(); renderHome(); });
  view.querySelectorAll("[data-age]").forEach((b) => b.onclick = () => { state.maxAge = +b.dataset.age; haptic(); renderHome(); });
  view.querySelector("[data-hf]").onclick = () => { state.hideFlagged = !state.hideFlagged; haptic(); renderHome(); };
  $("#sortSel").onchange = (e) => { state.sort = e.target.value; renderHome(); };
  loadList();
}
async function loadList() {
  const tab = state.tab; const list = $("#list");
  try {
    let d;
    if (tab === "watch") {
      const w = wl.get();
      if (!w.length) { list.innerHTML = `<div class="empty">No tokens yet.<br>Tap ☆ on any token page to watch it.</div>`; $("#cnt").textContent = ""; return; }
      d = await api("/api/tokens?ids=" + w.map((x) => x.address).join(","));
      const order = new Map(w.map((x, i) => [x.address, i])); d.items.sort((a, b) => order.get(a.address) - order.get(b.address));
    } else {
      d = state.data[tab] && Date.now() - state.data[tab].at < 30e3 ? state.data[tab].d : await api(tab === "new" ? "/api/new" : "/api/trending");
      state.data[tab] = { at: Date.now(), d };
    }
    if (state.tab !== tab || !document.body.contains(list)) return;
    const items = filtered(d.items || []);
    $("#cnt").textContent = `${items.length} pairs`;
    $("#upd").textContent = d.updated ? "Updated " + new Date(d.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    list.innerHTML = items.length ? items.map(rowHtml).join("") : `<div class="empty">No pairs match these filters.</div>`;
  } catch (e) { list.innerHTML = `<div class="empty">Could not load data (${esc(e.message)}).<br><button class="btn" onclick="location.reload()">Retry</button></div>`; }
}

// ---------- search ----------
async function renderSearch(q) {
  tg && tg.BackButton && tg.BackButton.show();
  $("#q").value = q;
  view.innerHTML = `<a class="back" href="#/">‹ Back</a><div class="meta"><span>Results for “${esc(q)}”</span></div><div class="list" id="list">${'<div class="skel"></div>'.repeat(5)}</div>`;
  try {
    const d = await api("/api/search?q=" + encodeURIComponent(q));
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) && d.items.length === 1) { location.replace("#/t/" + d.items[0].address); return; }
    $("#list").innerHTML = d.items.length ? d.items.map(rowHtml).join("") : (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) ? `<div class="empty">No DEX pair yet.<br><a class="btn pri" href="#/t/${esc(q)}">Open token anyway</a></div>` : `<div class="empty">No Solana pairs found.</div>`);
  } catch (e) { $("#list").innerHTML = `<div class="empty">Search failed: ${esc(e.message)}</div>`; }
}
$("#searchForm").onsubmit = (e) => { e.preventDefault(); const q = $("#q").value.trim(); if (q) { $("#q").blur(); location.hash = "#/s/" + encodeURIComponent(q); } };
$("#pasteBtn").onclick = async () => {
  try { const t = (await navigator.clipboard.readText()).trim(); if (t) { $("#q").value = t; $("#searchForm").requestSubmit(); } }
  catch { $("#q").focus(); toast("Long-press the box to paste"); }
};

// ---------- token ----------
const ICON = {
  star: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="2" d="M9 9h10v11H9zM5 15V4h10"/></svg>`,
  x: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M17.8 3h3.1l-6.8 7.7 8 10.3h-6.2l-4.9-6.3L5.4 21H2.3l7.3-8.3L2 3h6.4l4.4 5.8zm-1.1 16.2h1.7L7.3 4.7H5.5z"/></svg>`,
  tg: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M21.9 4.3 18.7 19c-.2 1-.9 1.3-1.8.8l-4.8-3.6-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.4 12.7 1.7 11.2c-1-.3-1-1 .2-1.5L20.5 2.6c.9-.3 1.6.2 1.4 1.7z"/></svg>`,
  web: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="2" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-9 9h18M12 3c2.5 2.7 3.5 5.7 3.5 9S14.5 18.3 12 21c-2.5-2.7-3.5-5.7-3.5-9S9.5 5.7 12 3z"/></svg>`,
};
const linkBtn = (url, label, ico) => `<a class="btn" data-ext href="${esc(url)}">${ico}${label}</a>`;
const fav = (d) => `<img src="https://www.google.com/s2/favicons?domain=${d}&sz=64" alt="">`;
function txBar(label, t) {
  if (!t) return "";
  const b = t.buys || 0, s = t.sells || 0, tot = b + s;
  return `<div class="rw"><span>${label} · ${tot.toLocaleString("en-US")} txns</span><span><b style="color:var(--green)">${b.toLocaleString("en-US")} buys</b> / <b style="color:var(--red)">${s.toLocaleString("en-US")} sells</b></span></div>
    <div class="meter"><i style="width:${tot ? (b / tot) * 100 : 50}%"></i></div>`;
}
function safetyHtml(s, src) {
  const n = (st) => s.checks.filter((c) => c.status === st).length;
  const title = { green: "Looks safe", yellow: "Caution", red: "High risk" }[s.level];
  const groups = [];
  for (const c of s.checks) { let g = groups.find((x) => x.name === c.group); if (!g) groups.push(g = { name: c.group, items: [] }); g.items.push(c); }
  const order = { fail: 0, warn: 1, info: 2, pass: 3 };
  const icon = { pass: "✓", warn: "!", fail: "✕", info: "?" };
  const srcList = [src.gmgnSecurity || src.gmgnInfo ? "GMGN" : null, src.rugcheck ? "RugCheck" : null, src.dexscreener ? "DexScreener" : null].filter(Boolean).join(" · ");
  return `<section class="card safe ${s.level}" id="safety">
    <h3>Safety check <span style="text-transform:none;letter-spacing:0">${esc(srcList)}</span></h3>
    <div class="sh"><div class="ring" style="--p:${s.score}"><b>${s.score}</b></div>
      <div><div class="tt">${title}</div><div class="ds">${esc(s.summary)}</div>
      <div class="cnt"><span class="dn">${n("fail")} red</span><span style="color:var(--yellow);background:rgba(255,194,75,.12)">${n("warn")} warn</span><span class="up">${n("pass")} ok</span></div></div></div>
    ${groups.map((g) => `<div class="grp">${esc(g.name)}</div>` + g.items.slice().sort((a, b) => order[a.status] - order[b.status]).map((c) => `
      <div class="ck ${c.status}"><div class="ic">${icon[c.status]}</div><div><div class="lb">${esc(c.label)}</div><div class="dt">${esc(c.detail)}</div></div></div>`).join("")).join("")}
    <div class="src">Same thresholds as the safe-mode trading bot: mint/freeze renounced, top 10 ≤ 25%, dev ≤ 3%, LP ≥ 90% burned/locked after migration, no serial creator, X link required (≤ 2 renames, ≤ 5 tokens per handle, ≥ 300 followers, no unrelated famous account). Automated check, not financial advice.</div>
  </section>`;
}
async function renderToken(addr) {
  tg && tg.BackButton && tg.BackButton.show();
  $("#q").value = "";
  window.scrollTo(0, 0);
  view.innerHTML = `<a class="back" href="#/">‹ Back</a><div class="skel" style="height:70px;margin:8px 0"></div><div class="skel" style="height:380px;margin-bottom:12px"></div><div class="skel" style="height:300px"></div>`;
  let d;
  try { d = await api("/api/token/" + encodeURIComponent(addr)); }
  catch (e) { view.innerHTML = `<a class="back" href="#/">‹ Back</a><div class="empty">Token not found or data unavailable.<br><small>${esc(e.message)}</small></div>`; return; }
  const t = d.token, s = d.safety;
  const ch = t.change || {}, vol = t.volume || {}, tx = t.txns || {};
  const pair = t.mainPair;
  const chart = pair ? `https://dexscreener.com/solana/${pair.address}?embed=1&loadChartSettings=0&trades=0&tabs=0&info=0&chartLeftToolbar=0&chartTheme=dark&theme=dark&chartStyle=1&chartType=usd&interval=15` : null;
  const isPump = /pump$/i.test(t.address) || /pump/i.test(t.launchpad || "");
  const sc = t.socials || {};
  view.innerHTML = `
    <a class="back" href="#/">‹ Back</a>
    <div class="th">${avatar(t.icon, t.symbol)}
      <div style="min-width:0"><h1>${esc(t.symbol || short(t.address))}</h1><div class="sub">${esc(t.name || "")}${pair ? ` · ${esc(pair.dex)} ${esc(t.symbol)}/${esc(pair.quote)}` : ""} · ${age(t.created)} old</div></div>
      <button class="star ${wl.has(t.address) ? "on" : ""}" id="starBtn" aria-label="Watch">${ICON.star}</button></div>
    <div class="price"><span class="v">${price(t.price)}</span>${pc(ch.h24)}</div>
    <div class="chg">${pc(ch.m5, "5m")}${pc(ch.h1, "1h")}${pc(ch.h6, "6h")}${pc(ch.h24, "24h")}</div>
    <a class="card" href="#safety" style="display:flex;align-items:center;gap:10px;padding:11px 14px" id="safeJump">
      <span class="pc ${s.level === "green" ? "up" : s.level === "red" ? "dn" : ""}" style="${s.level === "yellow" ? "color:var(--yellow);background:rgba(255,194,75,.12)" : ""};font-size:13px">${s.score}/100</span>
      <b style="flex:1">${esc(s.summary)}</b><span style="color:var(--mute)">View ›</span></a>
    ${tradeCardHtml()}
    ${chart ? `<section class="card chart"><iframe src="${chart}" title="Price chart" loading="lazy" allow="clipboard-write"></iframe></section>` : `<section class="card"><div class="empty">No DEX chart yet${isPump ? " (still on bonding curve)" : ""}.</div></section>`}
    <section class="card"><h3>Stats</h3>
      <div class="grid">
        <div class="st"><div class="l">Market cap</div><div class="v">${usd(t.mcap, 0)}</div></div>
        <div class="st"><div class="l">FDV</div><div class="v">${usd(t.fdv, 0)}</div></div>
        <div class="st"><div class="l">Liquidity</div><div class="v">${usd(t.liq, 0)}</div></div>
        <div class="st"><div class="l">Holders</div><div class="v">${t.holders ? t.holders.toLocaleString("en-US") : "–"}</div></div>
        <div class="st"><div class="l">Volume 24h</div><div class="v">${usd(vol.h24, 0)}</div></div>
        <div class="st"><div class="l">Volume 1h</div><div class="v">${usd(vol.h1, 0)}</div></div>
      </div>
      <div class="bs">${txBar("24h", tx.h24)}${txBar("1h", tx.h1)}${txBar("5m", tx.m5)}</div>
    </section>
    <section class="card"><h3>Contract</h3>
      <div class="addr"><span>${esc(t.address)}</span><button class="btn pri" data-copy="${esc(t.address)}">${ICON.copy}Copy</button></div>
      <div class="links">
        ${linkBtn(`https://dexscreener.com/solana/${t.address}`, "DexScreener", fav("dexscreener.com"))}
        ${linkBtn(`https://gmgn.ai/sol/token/${t.address}`, "GMGN", fav("gmgn.ai"))}
        ${linkBtn(`https://solscan.io/token/${t.address}`, "Solscan", fav("solscan.io"))}
        ${linkBtn(`https://pump.fun/coin/${t.address}`, "pump.fun", fav("pump.fun"))}
      </div>
    </section>
    <section class="card"><h3>Socials</h3>
      <div class="soc">
        <a class="btn ${sc.twitter ? "" : "off"}" data-ext href="${esc(sc.twitter || "#")}">${ICON.x}X</a>
        <a class="btn ${sc.telegram ? "" : "off"}" data-ext href="${esc(sc.telegram || "#")}">${ICON.tg}Telegram</a>
        <a class="btn ${sc.website ? "" : "off"}" data-ext href="${esc(sc.website || "#")}">${ICON.web}Website</a>
      </div>
    </section>
    ${safetyHtml(s, d.sources)}
    ${t.pairs && t.pairs.length ? `<section class="card pairs"><h3>Pairs</h3>${t.pairs.map((p) => `<a class="pr" data-ext href="${esc(p.url)}"><b>${esc(p.dex)} · ${esc(t.symbol)}/${esc(p.quote)}</b><span>Liq ${usd(p.liq, 0)} · Vol ${usd(p.vol24, 0)}</span></a>`).join("")}</section>` : ""}
    <p class="note">Updated ${new Date(d.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · Not financial advice</p>`;
  mountTrade(t, s).catch((e) => console.error(e));
  $("#starBtn").onclick = (e) => { const on = wl.toggle(t); e.currentTarget.classList.toggle("on", on); haptic("medium"); toast(on ? "Added to watchlist" : "Removed from watchlist"); };
  $("#safeJump").onclick = (e) => { e.preventDefault(); $("#safety").scrollIntoView({ behavior: "smooth", block: "start" }); };
}

// ---------- fee setup (owner tool: creates FEE_WALLET's wSOL token account so the 0.5% fee can be collected) ----------
async function renderFeeSetup() {
  tg && tg.BackButton && tg.BackButton.show();
  view.innerHTML = `<a class="back" href="#/">‹ Back</a><section class="card"><h3>Platform fee setup</h3><div id="fs">Loading…</div></section>`;
  const paint = async (recheck) => {
    const f = await fetch("/api/trade/fee-status", { method: recheck ? "POST" : "GET" }).then((r) => r.json());
    const el = $("#fs");
    if (!f.wallet) { el.innerHTML = `<p>FEE_WALLET is not set on the server yet. Swaps work with no fee.</p>`; return; }
    el.innerHTML = `<div class="qbox"><div class="qrow"><span>Fee</span><b>${f.bps / 100}% (Phí nền tảng)</b></div><div class="qrow"><span>Fee wallet</span><b>${esc(f.wallet)}</b></div><div class="qrow"><span>wSOL fee account</span><b>${esc(f.account)}</b></div><div class="qrow"><span>Status</span><b style="color:${f.enabled ? "var(--green)" : "var(--yellow)"}">${f.enabled ? "Active" : "Not active: " + esc(f.reason)}</b></div></div>
      ${f.enabled ? "" : `<p class="tnote" style="text-align:left">One-time step: create the wrapped-SOL token account for the fee wallet (≈ 0.00204 SOL refundable rent + network fee). Any wallet can pay for it; the account always belongs to the fee wallet.</p><button class="btn pri big" id="fsGo">Connect wallet & create fee account</button>`}
      <button class="btn big" id="fsRe">Re-check</button><div id="fsRes"></div>`;
    $("#fsRe").onclick = () => paint(true);
    const go = $("#fsGo"); if (go) go.onclick = async () => {
      const w = await loadWallet();
      if (!w.status().connected) { const names = w.list().filter((x) => x.installed); if (!names.length) { toast("Open this page in your wallet's browser (Phantom/Solflare)"); return; } await w.connect(names[0].name); }
      const { tx } = await w.buildCreateWsolAtaTx(f.wallet);
      const sig = await w.signAndSend(tx, null);
      $("#fsRes").innerHTML = `<div class="res pend"><b>Submitted</b><a href="https://solscan.io/tx/${sig}" target="_blank" rel="noopener">View on Solscan ↗</a></div>`;
      setTimeout(() => paint(true), 15000);
    };
  };
  paint(true).catch((e) => ($("#fs").textContent = e.message));
}

// ---------- router ----------
function route() {
  const h = location.hash.slice(1) || "/";
  let m;
  if ((m = h.match(/^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})/))) return renderToken(m[1]);
  if ((m = h.match(/^\/s\/(.+)/))) return renderSearch(decodeURIComponent(m[1]));
  if (h.startsWith("/fee-setup")) return renderFeeSetup();
  $("#q").value = "";
  renderHome();
}
window.addEventListener("hashchange", route);
// deep link from Telegram: t.me/bot/app?startapp=<address>
try { const sp = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param; if (sp && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(sp) && !location.hash) location.hash = "#/t/" + sp; } catch {}
// returning from a Phantom deeplink (?phantom=connect|sign&t=<token>)
(async () => {
  const sp = new URLSearchParams(location.search);
  if (sp.get("phantom")) { try { const w = await loadWallet(); window.__phantomResult = w.phantomDeeplink.handleRedirect(); } catch (e) { console.error(e); } }
  route();
})();
setInterval(() => { if (!location.hash || location.hash === "#/") { if (document.visibilityState === "visible" && state.tab !== "watch") { delete state.data[state.tab]; loadList(); } } }, 60e3);

if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
