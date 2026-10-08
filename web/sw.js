// llacer's service worker (built into dist/sw.js by vite.config.ts, which fills in the shell's
// files and a version). It caches the app shell only: index.html, the built scripts and styles,
// fonts and icons. API responses are never cached, so with no connection the app opens and
// says it can't reach llacer, and nothing from the vault is ever stored on the device.
const VERSION = "__LLACER_VERSION__";
const SHELL = __LLACER_SHELL__;
const CACHE = `llacer-shell-${VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("llacer-shell-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    // Network first, so a new build or a sign-in redirect shows; the cached shell when offline.
    event.respondWith(fetch(req).catch(() => caches.match("/", { cacheName: CACHE }).then((hit) => hit ?? Response.error())));
    return;
  }
  const shell = SHELL.includes(url.pathname);
  const asset = url.pathname.startsWith("/assets/") && !url.search; // hashed build files (fonts load lazily)
  if (!shell && !asset) return; // the API and everything else: straight to the network, never cached
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && asset) await cache.put(req, res.clone());
      return res;
    }),
  );
});
