// Remote access settings: environment variables, else the app folder's config.json.
// Without a public origin, `llacer serve` stays as it was: plain HTTP on 127.0.0.1 only.
// With one, HTTPS reaches llacer one of two ways: its own certificate files, or (in a container,
// LLACER_BEHIND_PROXY) a reverse proxy in front of it that ends TLS and forwards plain HTTP.
import path from "node:path";
import { readAppConfig, type AppConfig } from "../core/app-config.ts";

export interface RemoteSettings {
  /** https://llacer.example.com (or with a port): where phones and laptops reach llacer. */
  origin: string;
  /** The origin's host name; also the passkeys' relying-party ID. */
  hostname: string;
  /** The HTTPS port (the origin's, else 443). */
  port: number;
  /** PEM files, reloaded when they change. Empty behind a proxy, which holds the certificate. */
  cert: string;
  key: string;
  /**
   * LLACER_BEHIND_PROXY: TLS ends at a reverse proxy, which reaches llacer over plain HTTP on
   * `host` (LLACER_LISTEN_HOST, default every interface) at the server's port. Null otherwise.
   */
  proxy: { host: string } | null;
  /** How long a remote unlock lasts (never longer than the vault's own unlock window). */
  unlockMinutes: number;
  /** A remote sign-in ends after this long unused, and after `sessionMaxDays` regardless. */
  sessionIdleHours: number;
  sessionMaxDays: number;
}

const ENV: Record<string, keyof AppConfig> = {
  LLACER_PUBLIC_ORIGIN: "public_origin",
  LLACER_TLS_CERT: "tls_cert",
  LLACER_TLS_KEY: "tls_key",
  LLACER_REMOTE_UNLOCK_MINUTES: "remote_unlock_minutes",
  LLACER_SESSION_IDLE_HOURS: "session_idle_hours",
  LLACER_SESSION_MAX_DAYS: "session_max_days",
  LLACER_BEHIND_PROXY: "behind_proxy",
  LLACER_LISTEN_HOST: "listen_host",
};

function setting(env: NodeJS.ProcessEnv, config: AppConfig, name: string): string | undefined {
  const v = env[name]?.trim() || config[ENV[name]];
  return v === undefined || v === "" ? undefined : String(v);
}

function positive(env: NodeJS.ProcessEnv, config: AppConfig, name: string, fallback: number): number {
  const raw = setting(env, config, name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number (got "${raw}").`);
  return n;
}

function flag(env: NodeJS.ProcessEnv, config: AppConfig, name: string): boolean {
  const raw = setting(env, config, name)?.toLowerCase();
  if (raw === undefined || ["0", "false", "no", "off"].includes(raw)) return false;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  throw new Error(`${name} must be true or false (got "${raw}").`);
}

/**
 * The remote-access settings, or null when remote access isn't configured. Throws on a
 * half-done setup (an origin without a certificate, or the reverse) so `llacer serve` says so at start.
 */
export function remoteSettings(env: NodeJS.ProcessEnv = process.env, config: AppConfig = readAppConfig()): RemoteSettings | null {
  const origin = setting(env, config, "LLACER_PUBLIC_ORIGIN");
  const cert = setting(env, config, "LLACER_TLS_CERT");
  const key = setting(env, config, "LLACER_TLS_KEY");
  const behindProxy = flag(env, config, "LLACER_BEHIND_PROXY");
  const listenHost = setting(env, config, "LLACER_LISTEN_HOST");
  if (!origin) {
    if (cert || key) throw new Error("LLACER_TLS_CERT and LLACER_TLS_KEY need LLACER_PUBLIC_ORIGIN (for example https://llacer.example.com).");
    if (behindProxy) throw new Error("LLACER_BEHIND_PROXY needs LLACER_PUBLIC_ORIGIN: the https:// address the proxy serves, like https://llacer.example.com.");
    if (listenHost) throw new Error("LLACER_LISTEN_HOST is for LLACER_BEHIND_PROXY. Without it, llacer listens on 127.0.0.1 only.");
    return null;
  }
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`LLACER_PUBLIC_ORIGIN isn't a URL: "${origin}".`);
  }
  if (url.protocol !== "https:") throw new Error("LLACER_PUBLIC_ORIGIN must start with https:// (passkeys, voice and the app need HTTPS).");
  if (url.pathname !== "/" || url.search || url.hash || url.username) throw new Error("LLACER_PUBLIC_ORIGIN is just the scheme, host name and optional port, like https://llacer.example.com.");
  if (/^[\d.]+$|^\[/.test(url.hostname)) throw new Error("LLACER_PUBLIC_ORIGIN needs a host name, not an IP address: passkeys are bound to a name.");
  if (["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("LLACER_PUBLIC_ORIGIN is for other devices; localhost already works without it.");
  if (behindProxy) {
    if (cert || key) throw new Error("LLACER_BEHIND_PROXY means TLS ends at the proxy, which holds the certificate: leave LLACER_TLS_CERT and LLACER_TLS_KEY unset.");
  } else {
    if (listenHost) throw new Error("LLACER_LISTEN_HOST is for LLACER_BEHIND_PROXY. With certificate files, HTTPS listens on every interface.");
    if (!cert || !key) throw new Error("LLACER_PUBLIC_ORIGIN needs a certificate: set LLACER_TLS_CERT and LLACER_TLS_KEY (PEM files), or LLACER_BEHIND_PROXY=true when a reverse proxy ends TLS. See docs/remote-access.md and docs/container.md.");
  }
  return {
    origin: url.origin,
    hostname: url.hostname,
    port: Number(url.port) || 443,
    cert: cert ? path.resolve(cert) : "",
    key: key ? path.resolve(key) : "",
    proxy: behindProxy ? { host: listenHost ?? "0.0.0.0" } : null,
    unlockMinutes: positive(env, config, "LLACER_REMOTE_UNLOCK_MINUTES", 5),
    sessionIdleHours: positive(env, config, "LLACER_SESSION_IDLE_HOURS", 7 * 24),
    sessionMaxDays: positive(env, config, "LLACER_SESSION_MAX_DAYS", 30),
  };
}


/**
 * Map tiles for Explore's Places lens. Off unless set: every tile a browser fetches tells the
 * tile server that device's address and which part of the map it's looking at. Without it
 * the lens draws the places' coordinates on a plain grid, with nothing fetched from elsewhere.
 */
export function mapTiles(env: NodeJS.ProcessEnv = process.env, config: AppConfig = readAppConfig()): { url: string; attribution: string; max_zoom: number } | null {
  const url = env.LLACER_MAP_TILES?.trim() || config.map_tiles?.trim();
  if (!url || ["0", "false", "no", "off"].includes(url.toLowerCase())) return null;
  if (!/^https:\/\/[^/{}\s]+\/\S*$/.test(url) || !["{z}", "{x}", "{y}"].every((p) => url.includes(p))) {
    throw new Error(`LLACER_MAP_TILES must be an https:// tile address with {z}, {x} and {y}, like https://tile.openstreetmap.org/{z}/{x}/{y}.png (got "${url}").`);
  }
  const attribution = env.LLACER_MAP_TILES_ATTRIBUTION?.trim() || config.map_tiles_attribution?.trim() || `Map tiles: ${new URL(url.replace(/[{}]/g, "")).hostname}`;
  return { url, attribution, max_zoom: 19 };
}

/**
 * Where other computers' llacer reach the vaults this one serves (links: src/server/links.ts),
 * besides the public origin: LLACER_LINK_LISTEN, else `link_listen`. "4824" listens on every
 * interface; "192.168.1.20:4824" on one. Plain HTTP: each link request is sealed with its own key.
 * Null (the default) when unset or "off".
 */
export function linkListen(env: NodeJS.ProcessEnv = process.env, config: AppConfig = readAppConfig()): { host: string; port: number } | null {
  const raw = (env.LLACER_LINK_LISTEN?.trim() || String(config.link_listen ?? "").trim());
  if (!raw || ["0", "false", "no", "off"].includes(raw.toLowerCase())) return null;
  const m = /^(?:(\[[0-9a-f:]+\]|[\w.-]+):)?(\d{1,5})$/i.exec(raw);
  const port = m ? Number(m[2]) : NaN;
  if (!m || port < 1 || port > 65535) throw new Error(`LLACER_LINK_LISTEN must be a port ("4824") or host:port ("192.168.1.20:4824") (got "${raw}").`);
  return { host: m[1]?.replace(/^\[|\]$/g, "") ?? "0.0.0.0", port };
}
