#!/usr/bin/env node
// Builds the installable desktop app: stages what the app runs into desktop/build/app (the
// repository's layout, so every relative path in src/ still holds), installs the server's
// production dependencies there, and has electron-builder package it into desktop/dist.
//
//   npm --prefix desktop run dist             the installer (Windows: NSIS; Mac: .dmg) and the unpacked app
//   npm --prefix desktop run dist -- --dir    only the unpacked app (faster; for trying it out)
//                                            (on Linux, how pull requests are checked)
//   … -- --version 1.2.3                     build as that version (releases: from their tag)
//
// No asar archive: Node runs src/ as TypeScript, and PowerShell reads src/core/ps/*.ps1, both
// straight from the folder.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(DESKTOP, "..");
const STAGE = path.join(DESKTOP, "build", "app");
const WIN = process.platform === "win32";
const dirOnly = process.argv.includes("--dir");
/** The Mac signing secrets are all here (.github/workflows/release-mac.yml sets them). */
const signedMac = ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"].every((k) => !!process.env[k]);
const versionAt = process.argv.indexOf("--version");
const versionArg = versionAt >= 0 ? process.argv[versionAt + 1]?.replace(/^v/, "") : undefined;
if (versionArg !== undefined && !/^\d+\.\d+\.\d+$/.test(versionArg)) throw new Error(`--version wants X.Y.Z, not "${versionArg}"`);

function run(cmd: string, args: string[], cwd: string): void {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: WIN });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed in ${cwd}`);
}

// The web app, built fresh.
run("npm", ["--prefix", "web", "run", "build"], REPO);

console.log(`Staging ${path.relative(REPO, STAGE)}…`);
rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
const copy = (from: string, to = from) => cpSync(path.join(REPO, from), path.join(STAGE, to), { recursive: true });
copy("src");
copy("skills"); // the chat's guides (src/agent/prompts.ts)
copy(path.join("web", "dist"));
copy(path.join("web", "public"));
copy("LICENSE");
copy(path.join("desktop", "main.mjs"));
copy(path.join("desktop", "src"));
copy(path.join("desktop", "setup")); // the first run's window
copy(path.join("desktop", "icon.png")); // the windows, tray and notifications
copy("package-lock.json");
// The licences of what's bundled into web/dist. The server's packages keep their own in node_modules.
const notices = Object.entries<{ dev?: boolean; version: string; license?: string }>(JSON.parse(readFileSync(path.join(REPO, "web", "package-lock.json"), "utf8")).packages)
  .filter(([at, p]) => at && !p.dev && existsSync(path.join(REPO, "web", at))).map(([at, p]) => {
    const files = readdirSync(path.join(REPO, "web", at)).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f) && !/\.(js|ts)$/.test(f));
    return [`${at.replace(/^.*node_modules\//, "")} ${p.version}${p.license ? ` (${p.license})` : ""}`, ...files.map((f) => readFileSync(path.join(REPO, "web", at, f), "utf8").trim())].join("\n\n");
  });
writeFileSync(path.join(STAGE, "THIRD-PARTY-NOTICES.txt"), `llacer's web app includes these packages.\n\n${notices.join(`\n\n${"-".repeat(72)}\n\n`)}\n`);

const root = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8"));
const desktop = JSON.parse(readFileSync(path.join(DESKTOP, "package.json"), "utf8"));
writeFileSync(path.join(STAGE, "package.json"), JSON.stringify({
  name: "llacer",
  productName: "llacer",
  version: versionArg ?? desktop.version,
  description: "llacer: your second brain, in time order",
  author: root.author,
  license: root.license,
  type: "module",
  main: "desktop/main.mjs",
  dependencies: root.dependencies,
}, null, 2));
run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], STAGE);

const electronVersion = JSON.parse(readFileSync(path.join(DESKTOP, "node_modules", "electron", "package.json"), "utf8")).version;
const config = {
  appId: "net.llacer.desktop",
  productName: "llacer",
  electronVersion,
  asar: false,
  npmRebuild: false,
  directories: { app: STAGE, output: path.join(DESKTOP, "dist") },
  files: ["**/*"],
  win: { target: dirOnly ? "dir" : "nsis", icon: path.join(DESKTOP, "icon.png") },
  nsis: {
    oneClick: false,
    perMachine: false, // installs for this user only: no administrator, and llacer runs as you
    allowToChangeInstallationDirectory: true,
    artifactName: "llacer-Setup-${version}.${ext}", // no spaces: release assets keep this name
    createDesktopShortcut: true,
    shortcutName: "llacer",
  },
  // One app for Apple silicon and Intel. Signed and notarized when the workflow has the secrets
  // (docs/mac-signing.md); else signed ad hoc ("-"), which only runs after the user allows it.
  mac: {
    target: [{ target: dirOnly ? "dir" : "dmg", arch: ["universal"] }],
    category: "public.app-category.productivity",
    icon: path.join(DESKTOP, "icon-mac.png"),
    hardenedRuntime: signedMac,
    notarize: signedMac,
    ...(signedMac ? {} : { identity: "-" }),
    artifactName: "llacer-${version}-mac.${ext}",
    extendInfo: {
      NSDocumentsFolderUsageDescription: "llacer reads and writes your vault if you keep it in Documents.",
      NSDesktopFolderUsageDescription: "llacer reads and writes your vault if you keep it on the Desktop.",
      NSDownloadsFolderUsageDescription: "llacer reads the folders you add for research.",
    },
  },
  dmg: { title: "llacer ${version}" },
  linux: { target: dirOnly ? "dir" : "AppImage", category: "Office" },
};
const configPath = path.join(DESKTOP, "build", "electron-builder.json");
writeFileSync(configPath, JSON.stringify(config, null, 2));
if (!existsSync(path.join(DESKTOP, "node_modules", "electron-builder"))) run("npm", ["ci", "--no-audit", "--no-fund"], DESKTOP);
run("npx", ["electron-builder", "--config", configPath, "--publish", "never", ...(dirOnly ? ["--dir"] : [])], DESKTOP);
console.log(`Done: ${path.join(DESKTOP, "dist")}`);
