import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { LocalVault } from "./vault.ts";
import { localIso } from "./time.ts";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./ps/location.ps1", import.meta.url));

export interface DeviceReading {
  idle_seconds?: number;
  permission?: string;
  status?: string;
  lat?: number;
  lon?: number;
  accuracy_m?: number;
  error?: string;
}

/** Reads Windows Location + keyboard/mouse idle time (Windows only). */
export async function readDevice(): Promise<DeviceReading> {
  if (process.platform !== "win32") return { error: "Device location is only implemented on Windows." };
  try {
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], { timeout: 20_000, windowsHide: true });
    return JSON.parse(stdout.trim());
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Best guess of where the user is right now, in priority order:
 *  1. device location — only when the user is actually at the PC (recent input)
 *  2. otherwise "ask": they are probably remote (phone via Remote Control)
 *  3. the default role ("home") resolved for today, as a fallback suggestion
 */
export async function currentLocation(vault: LocalVault, reading?: DeviceReading) {
  const r = reading ?? (await readDevice());
  const now = localIso();
  const threshold = vault.config.idle_threshold_seconds ?? 600;
  const atPc = r.idle_seconds !== undefined && r.idle_seconds <= threshold;
  const role = vault.config.default_location_role ?? "home";
  const fallback = vault.resolvePlace(role, now).place;
  const base = { idle_seconds: r.idle_seconds, at_pc: atPc, default: fallback ? { place: fallback.slug, as: role } : undefined };

  if (!atPc) {
    return {
      ...base,
      how: "ask" as const,
      advice: `The PC has had no keyboard/mouse input for ${r.idle_seconds ?? "?"}s, so the user is probably journaling remotely (e.g. from their phone). Do NOT use the PC's location. Ask where they are (a role like "home"/"mom's", a place, a city, or a map link). Photo GPS from today can confirm it later.`,
    };
  }
  if (r.lat === undefined || r.lon === undefined) {
    return {
      ...base,
      how: "default" as const,
      written_at: fallback ? { place: fallback.slug, as: role, how: "default" } : undefined,
      advice: `Device location unavailable (${r.error ?? r.permission ?? r.status}). Using the default "${role}". Confirm with the user if the entry suggests travel.`,
    };
  }
  const coords = { lat: r.lat, lon: r.lon };
  const accuracyKm = (r.accuracy_m ?? 1000) / 1000;
  const precise = accuracyKm <= 0.5;
  const snap = vault.nearestPlace(coords, precise ? Math.max(0.15, accuracyKm) : Math.min(accuracyKm, 10));
  if (snap && precise) {
    return { ...base, how: "device" as const, coords, accuracy_m: r.accuracy_m, written_at: { place: snap.slug, how: "device" }, matched: snap };
  }
  return {
    ...base,
    how: "device" as const,
    coords,
    accuracy_m: r.accuracy_m,
    nearby_known_place: snap,
    written_at: snap ? { place: snap.slug, how: "assumed" } : { coords, how: "device" },
    advice: precise
      ? "No known place at these coordinates. Ask the user what this place is (then upsert_place with these coords), or reverse_geocode for the city."
      : `Device location is coarse (±${Math.round(accuracyKm)} km). ${snap ? `Nearest known place: ${snap.title}. Confirm with the user.` : "Use reverse_geocode for the city or ask the user."}`,
  };
}
