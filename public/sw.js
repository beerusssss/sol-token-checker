// SolScope service worker: offline app shell + last-known lists.
const VERSION = "solscope-v6";
const SHELL = ["/", "/index.html", "/app.js", "/style.css", "/manifest.webmanifest", "/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png", "/privacy", "/offline.html", "/trade-ui.js", "/visit.js", "/util.js", "/pages.js", "/chart.js", "/pro.js", "/gt.js", "/vendor/lwc.js"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const req = e.request; const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) { // network first, fall back to last copy
    e.respondWith(fetch(req).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(req, cp)); } return r; })
      .catch(() => caches.match(req).then((r) => r || new Response(JSON.stringify({ error: "You are offline" }), { status: 503, headers: { "content-type": "application/json" } }))));
    return;
  }
  if (req.mode === "navigate") { // network first for pages
    e.respondWith(fetch(req).catch(() => caches.match(url.pathname === "/privacy" ? "/privacy" : "/index.html").then((r) => r || caches.match("/offline.html"))));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => { const net = fetch(req).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(req, cp)); } return r; }).catch(() => hit); return hit || net; }));
});
