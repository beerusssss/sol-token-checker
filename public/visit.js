// Anonymous visit beacon: one "session" per browser tab session, plus a "page" on in-app route changes.
// Sends only the route shape, referrer and Telegram/PWA hints. No cookies, no stored ids.
(() => {
  const KEY = "solscope.visit.v1";
  const tg = window.Telegram && window.Telegram.WebApp;
  const inTg = !!(tg && tg.initData !== undefined && tg.platform && tg.platform !== "unknown") || /telegram/i.test(navigator.userAgent);
  const standalone = !!(window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  const route = () => (location.pathname || "/") + (location.hash || "");
  function send(kind) {
    const body = JSON.stringify({ kind, route: route(), ref: document.referrer || "", tg: inTg, standalone });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon("/api/visit", new Blob([body], { type: "application/json" }))) return;
    } catch {}
    try { fetch("/api/visit", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {}); } catch {}
  }
  let seen = false;
  try { seen = sessionStorage.getItem(KEY) === "1"; } catch {}
  if (!seen) { send("session"); try { sessionStorage.setItem(KEY, "1"); } catch {} }
  let last = route();
  window.addEventListener("hashchange", () => { const r = route(); if (r !== last) { last = r; send("page"); } });
})();
