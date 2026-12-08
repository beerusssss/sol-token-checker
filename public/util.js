// Shared UI helpers.
const tg = window.Telegram && window.Telegram.WebApp;
const inTg = !!(tg && tg.initData !== undefined && tg.platform && tg.platform !== "unknown");
const $ = (s, el = document) => el.querySelector(s);
export const haptic = (t = "light") => { try { tg && tg.HapticFeedback && tg.HapticFeedback.impactOccurred(t); } catch {} };
// ---------- utils ----------
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export function usd(n, d = 2) {
  if (n === null || n === undefined || isNaN(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(d);
}
export function price(p) {
  if (!p && p !== 0) return "–";
  if (p >= 1) return "$" + p.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (p >= 0.0001) return "$" + p.toPrecision(4);
  const s = p.toExponential(3); const [m, e] = s.split("e-"); const z = Number(e) - 1;
  return `$0.0<sub>${z}</sub>${m.replace(".", "").slice(0, 4)}`;
}
export function pc(v, label) {
  if (v === null || v === undefined || isNaN(v)) return `<span class="pc na">${label ? `<small>${label}</small>` : ""}–</span>`;
  const c = v > 0 ? "up" : v < 0 ? "dn" : "na";
  const t = Math.abs(v) >= 1000 ? (v / 1000).toFixed(1) + "K" : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1);
  return `<span class="pc ${c}">${label ? `<small>${label}</small>` : ""}${v > 0 ? "+" : ""}${t}%</span>`;
}
export function age(ms) {
  if (!ms) return "–";
  const s = (Date.now() - ms) / 1000;
  if (s < 3600) return Math.max(1, Math.floor(s / 60)) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  if (s < 86400 * 60) return Math.floor(s / 86400) + "d";
  return Math.floor(s / 86400 / 30) + "mo";
}
export const short = (a) => a ? a.slice(0, 4) + "…" + a.slice(-4) : "";
export function avatar(icon, sym) {
  const l = esc((sym || "?").slice(0, 2).toUpperCase());
  return icon ? `<div class="av"><img loading="lazy" src="${esc(icon)}" alt="" onerror="this.parentNode.textContent='${l}'"></div>` : `<div class="av">${l}</div>`;
}
let toastT;
export function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 1600); }
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); }
  haptic("medium"); toast("Address copied");
}
export function openLink(url) {
  if (!url) return;
  if (tg && inTg) { if (/^https:\/\/t\.me\//.test(url) && tg.openTelegramLink) tg.openTelegramLink(url); else tg.openLink(url); }
  else window.open(url, "_blank", "noopener");
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-ext]"); if (a) { e.preventDefault(); openLink(a.href); }
  const c = e.target.closest("[data-copy]"); if (c) { e.preventDefault(); copy(c.dataset.copy); }
});
export async function api(path, body) {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText); return d;
}

export function num(n, d = 1) {
  if (n === null || n === undefined || isNaN(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + "B"; if (a >= 1e6) return (n / 1e6).toFixed(2) + "M"; if (a >= 1e3) return (n / 1e3).toFixed(d) + "K";
  return a >= 100 ? n.toFixed(0) : n.toFixed(d).replace(/\.0$/, "");
}
export const pct = (x, d = 1) => (x === null || x === undefined || isNaN(x) ? "–" : (x * 100).toFixed(d).replace(/\.0$/, "") + "%");
export function ago(ms) {
  if (!ms) return "–"; const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return Math.floor(s) + "s"; if (s < 3600) return Math.floor(s / 60) + "m"; if (s < 86400) return Math.floor(s / 3600) + "h"; return Math.floor(s / 86400) + "d";
}
export { tg, inTg, $ };
export function amt(n) { // token amounts incl. tiny balances
  if (n === null || n === undefined || isNaN(n)) return "–";
  if (n >= 1000) return num(n); if (n >= 1) return n.toFixed(2).replace(/\.?0+$/, "");
  if (n === 0) return "0"; return n.toPrecision(3);
}
