// Remote access settings: environment variables, else the app folder's config.json.
// Without a public origin, `brain serve` stays as it was: plain HTTP on 127.0.0.1 only.
import path from "node:path";
import { readAppConfig, type AppConfig } from "../core/app-config.ts";

export interface RemoteSettings {
  /** https://llacer.example.com (or with a port): where phones and laptops reach llacer. */
  origin: string;
  /** The origin's host name; also the passkeys' relying-party ID. */
  hostname: string;
  /** The HTTPS port (the origin's, else 443). */
  port: number;
  /** PEM files, reloaded when they change. */
  cert: string;
  key: string;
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

/**
 * The remote-access settings, or null when remote access isn't configured. Throws on a
 * half-done setup (an origin without a certificate, or the reverse) so `brain serve` says so at start.
 */
export function remoteSettings(env: NodeJS.ProcessEnv = process.env, config: AppConfig = readAppConfig()): RemoteSettings | null {
  const origin = setting(env, config, "LLACER_PUBLIC_ORIGIN");
  const cert = setting(env, config, "LLACER_TLS_CERT");
  const key = setting(env, config, "LLACER_TLS_KEY");
  if (!origin) {
    if (cert || key) throw new Error("LLACER_TLS_CERT and LLACER_TLS_KEY need LLACER_PUBLIC_ORIGIN (for example https://llacer.example.com).");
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
  if (!cert || !key) throw new Error("LLACER_PUBLIC_ORIGIN needs a certificate: set LLACER_TLS_CERT and LLACER_TLS_KEY (PEM files). See docs/remote-access.md.");
  return {
    origin: url.origin,
    hostname: url.hostname,
    port: Number(url.port) || 443,
    cert: path.resolve(cert),
    key: path.resolve(key),
    unlockMinutes: positive(env, config, "LLACER_REMOTE_UNLOCK_MINUTES", 5),
    sessionIdleHours: positive(env, config, "LLACER_SESSION_IDLE_HOURS", 7 * 24),
    sessionMaxDays: positive(env, config, "LLACER_SESSION_MAX_DAYS", 30),
  };
}

