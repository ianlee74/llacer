#!/usr/bin/env node
// Draws the Android app's icons from llacer's logo (web/public/favicon.svg) into app/src/main/res:
//   mipmap-*/ic_launcher_foreground.png  the adaptive icon's foreground: the logo filling the
//                                        launcher's circle (or squircle), on the dark background
//                                        in mipmap-anydpi-v26/ic_launcher.xml
//   mipmap-*/ic_launcher.png             the same as a round icon, for Android 7 (no adaptive icons)
//   drawable-xxxhdpi/splash.png          the logo alone, shown while Chrome starts
// The PNGs are committed; run this again after changing the logo. Needs ImageMagick (`magick`).
//
//   node android/scripts/icons.ts
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ANDROID = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RES = path.join(ANDROID, "app", "src", "main", "res");
const LOGO = path.join(ANDROID, "..", "web", "public", "favicon.svg");
const BACKGROUND = "#0D0F22"; // res/values/colors.xml, the web manifest's background
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

// The logo's drawing (its 200×200 viewBox), without the outer <svg> and <title>.
const art = readFileSync(LOGO, "utf8").replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/<title>[\s\S]*?<\/title>/, "");
// The smallest circle around the drawing: the loop, its loose thread and the arrowhead all fit
// within 87 units of (112, 88). Scaled to `radius`, the logo touches the edge of a circle that size.
const CENTER = [112, 88], REACH = 87;

/** An SVG `size` units square with the logo centered and `radius` units from center to its farthest point. */
function svg(size: number, radius: number, px: number, background?: "circle"): string {
  const s = radius / REACH;
  const c = size / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${px}" height="${px}">`
    + (background ? `<circle cx="${c}" cy="${c}" r="${c}" fill="${BACKGROUND}"/>` : "")
    + `<g transform="translate(${c} ${c}) scale(${s}) translate(${-CENTER[0]} ${-CENTER[1]})">${art}</g></svg>`;
}

const tmp = mkdtempSync(path.join(tmpdir(), "llacer-icons-"));
function draw(file: string, source: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const from = path.join(tmp, "icon.svg");
  writeFileSync(from, source);
  const r = spawnSync("magick", ["-background", "none", from, "-strip", "-define", "png:color-type=6", "-depth", "8", file], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`magick failed drawing ${file} (is ImageMagick installed?)`);
  console.log(path.relative(ANDROID, file));
}

try {
  for (const [name, scale] of Object.entries(DENSITIES)) {
    // Adaptive: 108dp, of which launchers show at least the middle 72dp circle (66dp is safe).
    draw(path.join(RES, `mipmap-${name}`, "ic_launcher_foreground.png"), svg(108, 34, 108 * scale));
    // Legacy: a 48dp round icon.
    draw(path.join(RES, `mipmap-${name}`, "ic_launcher.png"), svg(48, 20, 48 * scale, "circle"));
  }
  // Splash: 144dp, shown at that size in the middle of the screen.
  draw(path.join(RES, "drawable-xxxhdpi", "splash.png"), svg(144, 70, 144 * 4));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
