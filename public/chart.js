import { gtKline } from "/gt.js";
// SolScope candlestick chart (TradingView lightweight-charts v4, Apache-2.0). Data from /api/kline.
const $ = (s, el = document) => el.querySelector(s);
const RES = ["1s", "1m", "5m", "15m", "1h", "4h", "1d"];
const RES_SEC = { "1s": 1, "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
const REFRESH = { "1s": 4000, "1m": 12000, "5m": 25000, "15m": 45000, "1h": 90000, "4h": 180000, "1d": 300000 };
const KEY = "solscope.chart.v1";
let lwcP = null;
function loadLwc() {
  if (window.LightweightCharts) return Promise.resolve(window.LightweightCharts);
  if (!lwcP) lwcP = new Promise((res, rej) => { const s = document.createElement("script"); s.src = "/vendor/lwc.js"; s.onload = () => res(window.LightweightCharts); s.onerror = () => { lwcP = null; rej(new Error("chart library failed to load")); }; document.head.appendChild(s); });
  return lwcP;
}
function fmtPrice(p) {
  if (p === null || p === undefined || !isFinite(p)) return "";
  const a = Math.abs(p);
  if (a >= 1e9) return (p / 1e9).toFixed(2) + "B"; if (a >= 1e6) return (p / 1e6).toFixed(2) + "M"; if (a >= 1e4) return (p / 1e3).toFixed(1) + "K";
  if (a >= 1) return p.toFixed(a >= 100 ? 2 : 4);
  if (a < 1e-15) return "0";
  const z = Math.floor(-Math.log10(a)); // leading zeros
  if (z < 4) return p.toFixed(z + 4);
  const sub = "₀₁₂₃₄₅₆₇₈₉"; const digits = Math.round(a * 10 ** (z + 3)).toString().slice(0, 4);
  return "0.0" + String(z).split("").map((d) => sub[d]).join("") + digits;
}
export function chartCardHtml() {
  const st = JSON.parse(localStorage.getItem(KEY) || "{}");
  const res = RES.includes(st.res) ? st.res : "15m"; const mode = st.mode === "mcap" ? "mcap" : "price";
  return `<section class="card kc" id="kc">
    <div class="kbar"><div class="kres">${RES.map((r) => `<button data-r="${r}" class="${r === res ? "on" : ""}">${r}</button>`).join("")}</div>
      <button class="kmode" id="kMode">${mode === "mcap" ? "MCap" : "Price"}</button></div>
    <div class="kwrap"><div id="kChart"></div><div class="kmsg" id="kMsg">Loading chart…</div><div class="kleg" id="kLeg"></div></div>
    <div class="ksrc" id="kSrc"></div>
  </section>`;
}
// token: { address, mcap, price, symbol }, pair: main pool address or null, getMarkers: async () => [{t(ms), side}]
export async function mountChart({ token, pair, getMarkers, fallbackHtml }) {
  const root = $("#kc"); if (!root) return;
  const st = JSON.parse(localStorage.getItem(KEY) || "{}");
  let res = RES.includes(st.res) ? st.res : "15m"; let mode = st.mode === "mcap" ? "mcap" : "price";
  const supply = token.mcap && token.price ? token.mcap / token.price : null;
  let L; try { L = await loadLwc(); } catch (e) { $("#kMsg").textContent = e.message; return; }
  const el = $("#kChart"); if (!el) return;
  const chart = L.createChart(el, {
    autoSize: true, height: 300,
    layout: { background: { type: "solid", color: "transparent" }, textColor: "#8b93a7", fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: "rgba(255,255,255,.04)" }, horzLines: { color: "rgba(255,255,255,.04)" } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.22 } },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4 },
    crosshair: { mode: 0 }, localization: { priceFormatter: fmtPrice },
    handleScale: { axisPressedMouseMove: true }, kineticScroll: { touch: true },
  });
  const candles = chart.addCandlestickSeries({ upColor: "#16c784", downColor: "#ea3943", borderVisible: false, wickUpColor: "#16c784", wickDownColor: "#ea3943", priceFormat: { type: "custom", formatter: fmtPrice, minMove: 1e-12 } });
  const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
  chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  let data = [], timer = null, seq = 0, markers = [], firstFit = true;
  const leg = $("#kLeg");
  const paintLeg = (c) => { if (!leg) return; if (!c) { leg.innerHTML = ""; return; } const ch = c.o ? ((c.c - c.o) / c.o) * 100 : 0; leg.innerHTML = `O <b>${fmtPrice(c.o)}</b> H <b>${fmtPrice(c.h)}</b> L <b>${fmtPrice(c.l)}</b> C <b class="${ch >= 0 ? "up" : "dn"}">${fmtPrice(c.c)}</b> <span class="${ch >= 0 ? "up" : "dn"}">${ch >= 0 ? "+" : ""}${ch.toFixed(2)}%</span>`; };
  chart.subscribeCrosshairMove((p) => { if (!p || !p.time) return paintLeg(data[data.length - 1] ? scaled(data[data.length - 1]) : null); const c = data.find((x) => x.t === p.time); paintLeg(c ? scaled(c) : null); });
  const k = () => (mode === "mcap" && supply ? supply : 1);
  const scaled = (c) => ({ t: c.t, o: c.o * k(), h: c.h * k(), l: c.l * k(), c: c.c * k(), v: c.v });
  function paint() {
    const m = k();
    candles.setData(data.map((c) => ({ time: c.t, open: c.o * m, high: c.h * m, low: c.l * m, close: c.c * m })));
    vol.setData(data.map((c) => ({ time: c.t, value: c.v || 0, color: c.c >= c.o ? "rgba(22,199,132,.35)" : "rgba(234,57,67,.35)" })));
    paintMarkers();
    paintLeg(data.length ? scaled(data[data.length - 1]) : null);
    if (firstFit && data.length) { firstFit = false; const n = data.length; chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 90), to: n + 3 }); }
  }
  function paintMarkers() {
    if (!data.length || !markers.length) { candles.setMarkers([]); return; }
    const step = RES_SEC[res]; const first = data[0].t, last = data[data.length - 1].t; const times = new Set(data.map((c) => c.t));
    const out = [];
    for (const mk of markers) {
      let t = Math.floor(mk.t / 1000 / step) * step; if (t < first || t > last + step) continue;
      if (!times.has(t)) { let best = data[0].t; for (const c of data) { if (Math.abs(c.t - t) < Math.abs(best - t)) best = c.t; } t = best; }
      out.push({ time: t, position: mk.side === "buy" ? "belowBar" : "aboveBar", color: mk.side === "buy" ? "#16c784" : "#ea3943", shape: mk.side === "buy" ? "arrowUp" : "arrowDown", text: mk.side === "buy" ? "B" : "S" });
    }
    out.sort((a, b) => a.time - b.time); candles.setMarkers(out);
    const src = $("#kSrc"); if (src && out.length && !/your trades/.test(src.textContent)) src.textContent = src.textContent.replace(" · Charts by", ` · ▲▼ your ${out.length} trade${out.length === 1 ? "" : "s"} · Charts by`);
  }
  async function load(reset) {
    const my = ++seq; clearTimeout(timer);
    if (!document.body.contains(root)) { chart.remove(); return; }
    if (reset) { firstFit = true; $("#kMsg").textContent = "Loading…"; $("#kMsg").style.display = ""; chart.applyOptions({ timeScale: { secondsVisible: res === "1s" } }); }
    try {
      let r = await fetch(`/api/kline?addr=${token.address}${pair ? "&pair=" + pair : ""}&res=${res}`).then((x) => x.json());
      if (my !== seq) return;
      if (!(r.candles || []).length && pair) { try { const g = await gtKline(token.address, pair, res); if (g.candles.length) r = g; } catch {} if (my !== seq) return; }
      data = (r.candles || []).filter((c) => c && c.o != null && c.t);
      $("#kSrc").textContent = r.source ? `${res} candles · ${r.source === "gmgn" ? "GMGN" : r.source === "geckoterminal" ? "GeckoTerminal" : "built from recent trades"} · Charts by TradingView` : "";
      if (!data.length) { $("#kMsg").innerHTML = `No ${res} candles (${r.error ? "source busy" : "no trades"}).${fallbackHtml ? "" : ""}`; $("#kMsg").style.display = ""; candles.setData([]); vol.setData([]); }
      else { $("#kMsg").style.display = "none"; paint(); }
    } catch (e) { if (my === seq) { $("#kMsg").textContent = "Chart unavailable: " + e.message; $("#kMsg").style.display = ""; } }
    if (document.body.contains(root)) timer = setTimeout(() => { if (document.visibilityState === "visible") load(false); else load(false); }, REFRESH[res]);
  }
  root.querySelectorAll("[data-r]").forEach((b) => b.onclick = () => {
    res = b.dataset.r; root.querySelectorAll("[data-r]").forEach((x) => x.classList.toggle("on", x === b));
    localStorage.setItem(KEY, JSON.stringify({ res, mode })); load(true);
  });
  $("#kMode").onclick = () => {
    if (!supply) return; mode = mode === "mcap" ? "price" : "mcap"; $("#kMode").textContent = mode === "mcap" ? "MCap" : "Price";
    localStorage.setItem(KEY, JSON.stringify({ res, mode })); paint();
  };
  if (!supply) $("#kMode").style.display = "none";
  load(true);
  if (getMarkers) getMarkers().then((m) => { markers = m || []; if (data.length) paintMarkers(); }).catch(() => {});
  return { refreshMarkers: async () => { if (getMarkers) { markers = (await getMarkers().catch(() => [])) || []; paintMarkers(); } } };
}
