// llacer's service worker (built into dist/sw.js by vite.config.ts, which fills in the shell's
// files and a version). It caches the app shell only: index.html, the built scripts and styles,
// fonts and icons. API responses are never cached, so with no connection the app opens and
// says it can't reach llacer, and nothing from the vault is ever stored on the device.
const VERSION = "__LLACER_VERSION__";
const SHELL = __LLACER_SHELL__;
/** What only a wide window loads (lazyViews.ts): kept when one asks, so a phone doesn't fetch it. */
const DESKTOP = __LLACER_DESKTOP__;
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

self.addEventListener("message", (event) => {
  if (event.data?.type !== "keep-desktop") return;
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(DESKTOP.map(async (f) => {
    if (!(await cache.match(f))) await cache.add(f).catch(() => {}); // asked again on the next start
  }))));
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method === "POST" && url.origin === self.location.origin && url.pathname === "/share") return event.respondWith(receiveShare(req));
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

// ── notifications (Web Push: src/server/push.ts) ────────────────────────────
// A pushed journal nudge, or a test. Tapping it opens llacer there (the check-in for a nudge),
// in an open llacer window if there is one.
self.addEventListener("push", (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { /* shown with the defaults below */ }
  event.waitUntil(self.registration.showNotification(m.title || "llacer", {
    body: m.body || "",
    tag: m.tag || "llacer",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: m.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const client = open.find((c) => new URL(c.url).origin === self.location.origin);
    if (client) {
      // navigate() works only in a window this worker controls; otherwise a new one.
      try {
        await client.focus();
        if (await client.navigate(target.href)) return;
      } catch { /* below */ }
    }
    return self.clients.openWindow(target.href);
  })());
});

// ── Share to llacer (the manifest's share_target) ───────────────────────────
// Android's share sheet posts the text, link and photos here. They wait in a cache of their own,
// only until the app (opened at /?share) picks them up and deletes them.
const SHARE_CACHE = "llacer-share";
async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE_CACHE);
  const text = [form.get("title"), form.get("text"), form.get("url")].filter((s) => typeof s === "string" && s.trim()).join("\n");
  await cache.put("/share/text", new Response(text));
  const files = form.getAll("photos").filter((f) => f instanceof File && f.type.startsWith("image/")).slice(0, 8);
  await cache.put("/share/count", new Response(String(files.length)));
  await Promise.all(files.map((f, i) => cache.put(`/share/photo/${i}`, new Response(f, { headers: { "content-type": f.type, "x-name": encodeURIComponent(f.name || `photo-${i}.jpg`) } }))));
  return Response.redirect("/?share", 303);
}
