// Notifications on this device: the journal nudge pushed by llacer (src/server/push.ts), even
// with the app closed. Off until turned on here, per device.
import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";

// Not in the desktop app's window: Electron has no push service, and the desktop shows the
// nudge itself.
export const canPush = typeof window !== "undefined" && window.isSecureContext && !/\bElectron\//.test(navigator.userAgent)
  && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const bytesToB64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** Whether the subscription was made with llacer's current key (it makes a new one if push.json is lost). */
const madeWith = (sub: PushSubscription, key: string) => !sub.options.applicationServerKey || bytesToB64(sub.options.applicationServerKey) === key;
const b64ToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!canPush) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/** Whether notifications are on here, and a switch for them (looked up once signed in: `ready`). */
export function usePush(onError: (message: string) => void, ready: boolean) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    void (async () => {
      const reg = await registration();
      if (!reg || !live) return;
      setAvailable(true);
      const sub = await reg.pushManager.getSubscription();
      if (!sub || Notification.permission !== "granted") return;
      // One made with an old key can't be sent to: off until turned on again.
      const { public_key } = await api.pushKey();
      if (!live) return;
      if (!madeWith(sub, public_key)) { await sub.unsubscribe().catch(() => {}); return; }
      setOn(true);
      // Tell llacer again, in case it lost it (a passkey re-added).
      await api.pushSubscribe(sub.toJSON()).catch(() => setOn(false));
    })().catch(() => {});
    return () => { live = false; };
  }, [ready]);

  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const reg = await registration();
      if (!reg) throw new Error("Notifications need the installed app or a secure connection.");
      const existing = await reg.pushManager.getSubscription();
      if (on && existing) {
        await api.pushUnsubscribe(existing.endpoint).catch(() => {});
        await existing.unsubscribe();
        setOn(false);
        return;
      }
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for llacer. Allow them in the browser's site settings.");
      const { public_key } = await api.pushKey();
      let sub = existing;
      // A subscription made with another key (llacer made a new one) can't be used.
      if (sub && !madeWith(sub, public_key)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(public_key) });
      await api.pushSubscribe(sub.toJSON());
      setOn(true);
      await api.pushTest(sub.endpoint);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, on, onError]);

  return { available, on, busy, toggle };
}

/** Closes a pushed journal nudge that's no longer current (journaled since, on any device). */
export async function closeStaleNudges(active: boolean): Promise<void> {
  if (active) return;
  const reg = await registration();
  for (const n of (await reg?.getNotifications({ tag: "journal" })) ?? []) n.close();
}

/** What Android's share sheet sent to llacer (the service worker kept it), taken once. */
export async function takeShared(): Promise<{ text: string; photos: File[] } | null> {
  if (!("caches" in window)) return null;
  const cache = await caches.open("llacer-share");
  const text = await (await cache.match("/share/text"))?.text();
  if (text === undefined) return null;
  const count = Number(await (await cache.match("/share/count"))?.text() ?? 0);
  const photos: File[] = [];
  for (let i = 0; i < count; i++) {
    const res = await cache.match(`/share/photo/${i}`);
    if (res) photos.push(new File([await res.blob()], decodeURIComponent(res.headers.get("x-name") ?? `photo-${i}.jpg`), { type: res.headers.get("content-type") ?? "image/jpeg" }));
  }
  await caches.delete("llacer-share");
  return { text, photos };
}
