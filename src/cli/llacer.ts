#!/usr/bin/env node
// llacer command line: setup, init, vaults, link, doctor, tag, index-photos, passphrase,
// serve, worker, passkey, service.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LocalVault, isVault, vaultConfigPath } from "../core/vault.ts";
import { VaultSet, addVault, addRemoteVault, removeVault, setDefaultVault, updateVault } from "../core/vaults.ts";
import * as keyring from "../core/keyring.ts";
import type { MemberVault } from "../core/union.ts";
import { LinkClient, formatCode, helloVault, type HelloAnswer } from "../core/link.ts";
import { Research, indexPhotos } from "../core/research.ts";
import { generateKeypair, openIdentity, protectIdentity, recoveryPhrase } from "../core/crypto.ts";
import { PasskeyUnlock } from "../core/passkey-unlock.ts";
import { atomicWrite } from "../core/util.ts";
import { stopRequested } from "../core/shutdown.ts";
import { appConfigPath, readAppConfig, readRegistry, remoteIndexPath, samePath } from "../core/app-config.ts";
import { LlacerServer, browserToken, serverInfoPath, type ServerInfo } from "../server/server.ts";
import { ClaudeCodeEngine, claudeSettings } from "../agent/claude-code.ts";
import { ApiEngine, apiSettings } from "../agent/api.ts";
import { foodWebSetting } from "../agent/prompts.ts";
import { EngineRouter } from "../agent/router.ts";
import { Worker, type WorkerOptions } from "../agent/worker.ts";
import { linkListen, mapTiles, remoteSettings } from "../server/settings.ts";
import { createLink, linkAddresses, listLinks, removeLinks } from "../server/links.ts";
import { JournalNudge, journalNudgeHours, windowsToasts } from "../server/nudges.ts";
import { logFormat, logger, type LogFormat } from "../server/log.ts";
import { ENROLL_MINUTES, createEnrollment, listPasskeys, removePasskeys } from "../server/auth.ts";
import { installService, removeService, serviceStatus } from "./service.ts";
import { encodeQr, qrToTerminal } from "../shared/qr.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVER = path.join(REPO, "src", "mcp", "server.ts");

const HELP = `llacer second brain

Usage:
  llacer setup [--vault <path>] [--yes] Guided first run: vault, passphrase, Claude registration
  llacer init [<path>] [--name N]       Create a vault (private-tier keypair and passphrase) and
                                        register it
  llacer vaults list                    The registered vaults (personal, work, demo...)
  llacer vaults add <path> [--name N] [--color C]
                                        Register an existing vault
  llacer vaults connect <code> [--name N] [--color C]
                                        Use a vault another computer's llacer serves (the
                                        connection code from "llacer link add" there)
  llacer vaults passphrase <id> [--forget]
                                        Remember a vault's passphrase (checked, then kept
                                        encrypted under the default vault's key), so unlocking
                                        the default vault unlocks it too; --forget drops it
  llacer vaults remove <id>             Unregister a vault (its files stay where they are)
  llacer vaults enable|disable <id>     Include it in (or leave it out of) reads by default
  llacer vaults default <id>            Where new entries, to-dos and topics go
  llacer vaults rename <id> --name N
  llacer link add [--vault ID] [--name N]
                                        A connection code for another computer's llacer to use
                                        one of this computer's vaults (default: the default vault)
  llacer link list | remove <id|name>   The connection codes made here; removing one cuts it off
  llacer doctor [--vault ID]            Check every vault, or one (counts, broken links, role
                                        conflicts, entries copied into two vaults)
  llacer tag add <slug> [--name N] [--parent P]... [--alias A]...
  llacer tag list
  llacer index-photos                   Build the photo metadata index (EXIF / Takeout)
  llacer passphrase                     Change the private-tier passphrase
  llacer mcp-config [--vault <path>]    Print the MCP server config for Claude (every vault, or
                                        only the --vault folder)
  llacer serve [--port N] [--no-worker] [--no-open] [--new-token] [--claude <path>] [--model M]
                                        The web app and its API on 127.0.0.1:4823, with a Claude Code
                                        worker unless --no-worker. --new-token signs every browser out
  llacer worker [--claude <path>] [--model M]
                                        Run chat turns for a running "llacer serve --no-worker"
  llacer passkey add [--name N] [--no-qr]
                                        A one-time link (10 minutes) to add a passkey on a phone or
                                        laptop, with a QR code to scan unless --no-qr
  llacer passkey list | remove <name>   The passkeys that can sign in remotely, and those that
                                        unlock private data (set up in the web app's Unlock dialog)
  llacer service install|remove|status  Run "llacer serve" at Windows sign-in (a scheduled task, as you)

Vault: --vault <id> picks a registered vault for doctor, tag, index-photos, passphrase and link add
(default: the default vault); serve reads every enabled vault. --vault <path>, else $LLACER_VAULT, uses that one folder instead.
(now: ${describeVaults()})

API fallback: set ANTHROPIC_API_KEY to let chat use API credits when Claude Code isn't available
(it asks first, once per conversation). Claude Code turns: LLACER_CLAUDE_MODEL
(claude-sonnet-5-5), LLACER_CLAUDE_EFFORT (medium). API model and effort: LLACER_API_MODEL (claude-sonnet-5-5),
LLACER_API_EFFORT (medium).

Remote access (HTTPS + passkeys): LLACER_PUBLIC_ORIGIN, LLACER_TLS_CERT, LLACER_TLS_KEY; see
docs/remote-access.md. Other computers' llacer on the local network: LLACER_LINK_LISTEN (a port). In a container behind a TLS-ending proxy: LLACER_BEHIND_PROXY; see
docs/container.md. All settings: docs/configuration.md`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vault: { type: "string" },
    color: { type: "string" },
    yes: { type: "boolean", short: "y" },
    name: { type: "string" },
    parent: { type: "string", multiple: true },
    alias: { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
    port: { type: "string" },
    "no-worker": { type: "boolean" },
    "no-open": { type: "boolean" },
    "new-token": { type: "boolean" },
    forget: { type: "boolean" },
    "no-qr": { type: "boolean" },
    claude: { type: "string" },
    model: { type: "string" },
  },
});
const [cmd, sub, arg] = positionals;

/** --vault names a registered vault (its id) or a folder (one temporary vault, outside the registry). */
const { vaultId, vaultPath } = ((v) => {
  if (!v) return { vaultId: undefined, vaultPath: undefined };
  const isId = !/[\/]/.test(v) && readRegistry().vaults.some((d) => d.id === v);
  return isId ? { vaultId: v, vaultPath: undefined } : { vaultId: undefined, vaultPath: v };
})(values.vault);

function describeVaults(): string {
  try {
    const b = VaultSet.resolve({ vaultArg: vaultPath });
    return b.defs.map((d) => `${d.id}${d.id === b.defaultId ? " (default)" : ""}${d.enabled ? "" : " (disabled)"}: ${d.url ?? d.path}`).join("; ");
  } catch (err: any) {
    return err.message;
  }
}

/** The folder of the vault a command works on: --vault (an id or a folder), else the default vault. */
function vaultRoot(): string {
  const vaults = VaultSet.resolve({ vaultArg: vaultPath });
  const def = vaultId ? vaults.def(vaultId) : vaults.default().def;
  if (def.url || !def.path) throw new Error(`"${def.id}" is a vault on another computer (${def.url}). Run this there, or pick another with --vault.`);
  return def.path;
}

/** Reads a line without echoing it (for passphrases). */
async function secret(prompt: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error("A passphrase prompt needs an interactive terminal.");
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (c === "\u0003") { stdin.setRawMode(false); reject(new Error("Cancelled")); return; }
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function newPassphrase(): Promise<string> {
  for (;;) {
    const a = await secret("New passphrase (12+ characters): ");
    if (a.length < 12) { console.log("Too short. Use at least 12 characters (a few random words works well)."); continue; }
    const b = await secret("Repeat passphrase: ");
    if (a === b) return a;
    console.log("Passphrases did not match.");
  }
}

/** Asks a question on the terminal; with --yes or without a terminal, takes the default. */
async function ask(question: string, fallback: string): Promise<string> {
  if (values.yes || !process.stdin.isTTY) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(`${question} [${fallback}]: `)).trim();
    return a || fallback;
  } finally {
    rl.close();
  }
}

async function confirm(question: string, fallback = true): Promise<boolean> {
  const a = await ask(`${question} (y/n)`, fallback ? "y" : "n");
  return /^y/i.test(a);
}

const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);

/** Runs a command line through the shell (so `claude.cmd` resolves on Windows). */
function run(cmd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync([cmd, ...args.map(quote)].join(" "), { shell: true, encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

async function setup() {
  console.log("llacer setup\n");
  console.log("1. Vault: the folder of markdown files that holds your second brain.");
  console.log("   Pick a folder you back up. A synced folder (OneDrive, Dropbox, iCloud Drive) works well.\n");
  const answer = await ask("Vault folder", values.vault ?? vaultRoot());
  const vaultPath = path.resolve(answer.replace(/^~(?=$|[\\/])/, os.homedir()));
  await init(vaultPath);
  const id = readRegistry().vaults.find((b) => b.path && samePath(b.path, vaultPath))!.id;
  await setDefaultVault(id);
  console.log(`Saved as this computer's default vault, "${id}" (${appConfigPath()}).\n`);

  console.log("2. Claude Code");
  // No --vault: the server reads the registered vaults, so a vault added later needs no new registration.
  const add = ["mcp", "add", "-s", "user", "llacer", "--", "node", SERVER];
  if (!run("claude", ["--version"]).ok) {
    console.log("   Claude Code isn't installed (or not on PATH). After installing it, run:");
    console.log(`   claude ${add.map(quote).join(" ")}\n`);
  } else if (await confirm("   Register the llacer MCP server with Claude Code (user scope)?")) {
    const existing = run("claude", ["mcp", "get", "llacer"]);
    if (existing.ok) {
      const pinned = /--vault/.test(existing.out);
      const question = pinned
        ? "   An llacer server is already registered, pinned to one vault (--vault). Replace it so it serves every vault?"
        : "   An llacer server is already registered. Replace it?";
      if (await confirm(question)) run("claude", ["mcp", "remove", "-s", "user", "llacer"]);
      else console.log("   Kept the existing registration.");
    }
    if (!run("claude", ["mcp", "get", "llacer"]).ok) {
      const r = run("claude", add);
      console.log(r.ok ? "   Registered." : `   Registration failed:\n   ${r.out}`);
    }
    console.log();
  }

  console.log("3. Skills: in a Claude Code session, run");
  console.log(`   /plugin marketplace add ${quote(REPO)}`);
  console.log("   /plugin install llacer@llacer-local\n");

  console.log("4. Claude Desktop (optional): add this to claude_desktop_config.json");
  console.log("   (Settings → Developer → Edit Config):");
  console.log(JSON.stringify({ mcpServers: { llacer: { command: "node", args: [SERVER] } } }, null, 2).replace(/^/gm, "   "));
  console.log("\nDone. See docs/setup.md for optional research sources and remote access.");
}

async function init(target = sub ?? values.vault ?? vaultRoot()) {
  const vault = new LocalVault(target);
  console.log(`Vault: ${vault.root}`);
  let recipient: string | undefined;
  let made: { identity: string; pass: string } | undefined;
  if (existsSync(vault.identityPath)) {
    console.log("Private tier already set up (identity.age exists). Keeping it.");
  } else {
    console.log("\nSetting up the private tier. A passphrase protects your private-entry key.");
    console.log("It is never stored and cannot be recovered — if you lose it, private entries are unreadable.");
    console.log("Day to day you can unlock with a passkey and a PIN instead (the web app's Unlock dialog);");
    console.log("the passphrase is then for recovery, and for setting up a new passkey.\n");
    const generate = await confirm("Generate a strong recovery passphrase for you? (Recommended; save it in your password manager)");
    const pass = generate ? recoveryPhrase() : await newPassphrase();
    if (generate) {
      console.log(`\n  Recovery passphrase:  ${pass}\n`);
      console.log("Save it now (a password manager, or on paper somewhere safe). It isn't shown again.");
      if (process.stdin.isTTY && !values.yes) await ask("Press Enter once it's saved", "");
    }
    const kp = await generateKeypair();
    await atomicWrite(vault.identityPath, await protectIdentity(kp.identity, pass));
    recipient = kp.recipient;
    made = { identity: kp.identity, pass };
  }
  const v = await LocalVault.init(target, { recipient });
  await new Research(v).ensureFiles();
  const id = await register(v.root);
  if (made && id) {
    // The passkeys that unlock with a PIN open it too, and so does the default vault's passphrase.
    const passkeys = new PasskeyUnlock();
    await passkeys.cover(id, made.identity);
    if (passkeys.any()) console.log("Your passkeys (with their PIN) unlock it too.");
    const reg = readRegistry();
    const def = reg.default_vault !== id ? reg.vaults.find((b) => b.id === reg.default_vault && b.path) : undefined;
    const defRecipient = def ? (() => { try { return JSON.parse(readFileSync(vaultConfigPath(def.path!), "utf8")).recipient as string | undefined; } catch { return undefined; } })() : undefined;
    if (defRecipient) {
      await keyring.remember(id, made.pass, defRecipient);
      console.log(`Its passphrase is remembered under "${def!.id}"'s key: unlocking that vault unlocks this one too.`);
    }
  }
  console.log(`\nReady. ${v.allEntries(false).length} entries, ${v.allTopics().length} topics, ${Object.keys(v.tags.tags).length} tags.`);
  if (cmd === "init") console.log("Next: llacer setup (registers llacer with Claude), or llacer mcp-config. Open the vault folder in Obsidian if you like.");
}

/** Registers a freshly initialized vault (unless it is registered already). */
async function register(root: string): Promise<string> {
  const reg = readRegistry();
  const known = reg.vaults.find((b) => b.path && samePath(b.path, root));
  if (known) {
    console.log(`Vault: "${known.id}".`);
    return known.id;
  }
  const def = await addVault({ path: root, name: values.name, color: values.color });
  if (readRegistry().default_vault === def.id) console.log(`Registered as the vault "${def.id}" (the default).`);
  else console.log(`Registered as the vault "${def.id}". Make it the default with: llacer vaults default ${def.id}`);
  return def.id;
}

async function vaultsCmd() {
  if (!sub || sub === "list") {
    const reg = readRegistry();
    for (const b of reg.vaults) {
      const where = b.url
        ? `${b.url}${existsSync(remoteIndexPath(b.id)) ? "" : "  (not fetched yet)"}${keyring.remembered(b.id) ? "  (passphrase remembered)" : ""}`
        : `${b.path}${isVault(b.path!) ? "" : "  (no vault here)"}${keyring.remembered(b.id) ? "  (passphrase remembered)" : ""}`;
      console.log(`${b.id === reg.default_vault ? "*" : " "} ${b.id.padEnd(16)} ${b.name.padEnd(16)} ${b.enabled ? "enabled " : "disabled"} ${where}`);
    }
    if (!readAppConfig().vaults?.length) console.log("\n(Not saved yet: this is the single vault from an older llacer. Any change saves it.)");
    return;
  }
  if (sub === "add" && arg) {
    const full = path.resolve(arg);
    if (!isVault(full)) throw new Error(`No llacer vault at ${full}. Create one with: llacer init ${quote(full)} --name <name>`);
    const def = await addVault({ path: full, name: values.name, color: values.color });
    return console.log(`Registered "${def.id}" (${def.name}).`);
  }
  if (sub === "connect" && arg) {
    const def = await addRemoteVault({ code: arg, name: values.name, color: values.color });
    console.log(`Connected "${def.id}" (${def.name}) on ${def.url}. Its catalogue is kept here; texts come from that computer, and changes go to it.`);
    if (process.stdin.isTTY) {
      const pass = await secret("Its passphrase, to remember here (Enter to skip): ");
      if (pass) await rememberPassphrase(def.id, pass);
    }
    return;
  }
  if (sub === "passphrase" && arg) {
    if (values.forget) return console.log((await keyring.forget(arg)) ? `Forgot the passphrase of "${arg}".` : `No passphrase was remembered for "${arg}".`);
    return rememberPassphrase(arg, await secret(`Passphrase of "${arg}": `));
  }
  if (sub === "remove" && arg) {
    const was = readRegistry().vaults.find((b) => b.id === arg);
    await removeVault(arg);
    return console.log(was?.url ? `Disconnected "${arg}". Its server keeps it; its catalogue here is gone.` : `Unregistered "${arg}". Its files are untouched.`);
  }
  if ((sub === "enable" || sub === "disable") && arg) {
    await updateVault(arg, { enabled: sub === "enable" });
    return console.log(`"${arg}" ${sub}d.`);
  }
  if (sub === "default" && arg) {
    await setDefaultVault(arg);
    return console.log(`"${arg}" is now the default vault.`);
  }
  if (sub === "rename" && arg && values.name) {
    await updateVault(arg, { name: values.name, color: values.color });
    return console.log(`"${arg}" renamed to ${values.name}.`);
  }
  throw new Error("Usage: llacer vaults list | add <path> [--name N] [--color C] | connect <code> [--name N] | passphrase <id> [--forget] | remove <id> | enable <id> | disable <id> | default <id> | rename <id> --name N");
}

/**
 * Remembers a vault's passphrase (keyring.ts), encrypted to the default vault's key, after checking
 * it: a vault on another computer is unlocked on its server over the link (and locked again at
 * once unless it was unlocked already); a folder vault's identity file is opened with it.
 */
async function rememberPassphrase(id: string, passphrase: string) {
  const reg = readRegistry();
  const def = reg.vaults.find((b) => b.id === id);
  if (!def) throw new Error(`No vault "${id}".`);
  if (id === reg.default_vault) throw new Error("That's the default vault: its passphrase is the one you type; the others are remembered under its key.");
  const home = reg.vaults.find((b) => b.id === reg.default_vault)!;
  const recipient = JSON.parse(await readFile(vaultConfigPath(home.path!), "utf8").catch(() => "{}")).recipient;
  if (!recipient) throw new Error(`The default vault "${home.id}" has no private tier, so there is no key to keep other passphrases under. Run llacer init for it first.`);
  if (def.url) {
    const client = new LinkClient(def.url, def.token!);
    const hello = await client.call<HelloAnswer>("hello", {}, { timeoutMs: 15_000 });
    await client.call("unlock", { passphrase, minutes: 1 }, { timeoutMs: 30_000 }).catch((err) => { throw new Error(err.status === 403 ? `That isn't the passphrase of "${def.name}".` : err.message); });
    if (helloVault(hello).private_tier !== "unlocked") await client.call("lock").catch(() => {});
  } else {
    const file = await readFile(path.join(def.path!, ".llacer", "identity.age")).catch(() => { throw new Error(`"${def.name}" has no private tier.`); });
    await openIdentity(new Uint8Array(file), passphrase).catch(() => { throw new Error(`That isn't the passphrase of "${def.name}".`); });
  }
  await keyring.remember(id, passphrase, recipient);
  console.log(`Remembered the passphrase of "${id}": unlocking "${home.id}" unlocks it too.`);
}

/** Connection codes for other computers' llacer (served by this computer's `llacer serve`). */
async function linkCmd() {
  if (sub === "add") {
    const vaults = VaultSet.resolve({ vaultArg: vaultPath });
    const vault = vaultId ?? vaults.defaultId;
    const def = vaults.def(vault);
    if (def.url) throw new Error(`"${vault}" is itself a vault on another computer (${def.url}). Make the code there.`);
    const remote = remoteSettings();
    const lan = linkListen();
    const info = await readFile(serverInfoPath(), "utf8").then((t) => JSON.parse(t) as ServerInfo, () => null);
    const localPort = Number(info ? new URL(info.url).port : 0) || Number(values.port) || 4823;
    const addresses = linkAddresses({ publicOrigin: remote?.origin, linkPort: lan?.port, linkHost: lan?.host, localPort });
    const { link, token } = await createLink({ name: values.name ?? "", vault });
    console.log(`A connection code for "${def.name}" (link ${link.id}, "${link.name}"). On the other computer run`);
    console.log(`llacer vaults connect <code>, or paste the code into Manage vaults → Connect.\n`);
    for (const a of addresses) console.log(`  ${a.label}:\n    ${formatCode(a.url, token)}\n`);
    if (!remote && !lan) console.log("Only another llacer on this computer can use it: set LLACER_LINK_LISTEN (a port, like 4824) or remote access for other computers, then restart llacer serve.");
    console.log("Keep it like a password: it reads and changes this vault. `llacer link remove " + link.id + "` cuts it off.");
    return;
  }
  if (!sub || sub === "list") {
    const links = await listLinks();
    if (!links.length) return console.log("No connection codes yet: llacer link add [--vault ID] [--name N].");
    for (const l of links) console.log(`${l.id}  ${l.name.padEnd(24)} vault ${l.vault.padEnd(12)} made ${l.created.slice(0, 10)}${l.last_used ? `, last used ${l.last_used.slice(0, 16).replace("T", " ")}` : ", never used"}`);
    return;
  }
  if (sub === "remove" && arg) {
    const gone = await removeLinks(arg);
    if (!gone.length) throw new Error(`No link "${arg}". See llacer link list.`);
    return console.log(`Removed ${gone.map((l) => `"${l.name}" (${l.id})`).join(", ")}: it can't connect any more.`);
  }
  throw new Error("Usage: llacer link add [--vault ID] [--name N] | list | remove <id|name>");
}

/**
 * Checks one vault (--vault), or every registered vault and how they fit together:
 * entries copied into two vaults (the same id), and a Claude registration pinned to one vault.
 */
async function doctor() {
  const vaults = VaultSet.resolve({ vaultArg: vaultPath });
  if (values.vault || vaults.defs.length === 1) {
    const v = await new LocalVault(vaultRoot()).open();
    console.log(JSON.stringify(await vaultReport(v), null, 2));
    v.close();
    return;
  }
  const reports: Record<string, unknown> = {};
  const owners = new Map<string, string[]>(); // entry id → vaults
  const slugs = new Map<string, string[]>(); // topic slug → vaults
  for (const d of vaults.defs) {
    let v: MemberVault;
    if (d.url) {
      // On another computer: is its server there, and how current is its catalogue here?
      const r = vaults.remote(d.id);
      r.vault.load();
      const ok = await r.vault.sync().then(() => true, () => false);
      reports[d.id] = {
        name: d.name, enabled: d.enabled, server: d.url,
        reachable: ok, ...(ok ? {} : { problem: r.vault.status.error }),
        catalogue_as_of: r.vault.status.as_of ?? "never",
        catalogue: r.vault.ready ? { entries: r.vault.allEntries(false).length, topics: r.vault.allTopics().length, todos: (await r.vault.todos.all()).length } : undefined,
        passphrase_remembered: keyring.remembered(d.id),
      };
      if (!r.vault.ready) continue;
      v = r.vault;
    } else if (!isVault(d.path!)) {
      reports[d.id] = { vault: d.path, problem: "No llacer vault in this folder (moved, or a drive that isn't there). Fix the path or run: llacer vaults remove " + d.id };
      continue;
    } else {
      await vaults.open([vaults.get(d.id)]);
      const vault = vaults.vault(d.id);
      reports[d.id] = { name: d.name, enabled: d.enabled, default: d.id === vaults.defaultId || undefined, passphrase_remembered: keyring.remembered(d.id) || undefined, ...(await vaultReport(vault)) };
      v = vault;
    }
    for (const e of v.allEntries(false)) owners.set(e.meta.id, [...(owners.get(e.meta.id) ?? []), d.id]);
    for (const t of v.allTopics()) slugs.set(t.meta.slug, [...(slugs.get(t.meta.slug) ?? []), d.id]);
  }
  const copied = [...owners].filter(([, b]) => b.length > 1).map(([id, b]) => ({ id, vaults: b }));
  const shared = [...slugs].filter(([, b]) => b.length > 1).map(([slug, b]) => ({ slug, vaults: b }));
  const claude = run("claude", ["mcp", "get", "llacer"]);
  console.log(JSON.stringify({
    vaults: reports,
    default_vault: vaults.defaultId,
    shared_topics: shared.length ? { count: shared.length, sample: shared.slice(0, 20), note: "Read together, each is one topic; that's how vaults link up." } : undefined,
    entries_in_two_vaults: copied.length ? { count: copied.length, sample: copied.slice(0, 20), advice: "The same entry (same id) is in more than one vault, e.g. a copied vault. Changes by id need `vault`; remove one copy." } : undefined,
    claude_registration: claude.ok && /--vault/.test(claude.out)
      ? "Claude Code's llacer server is pinned to one vault (--vault), so it sees one vault. Run `llacer setup` and replace the registration."
      : undefined,
  }, null, 2));
  vaults.close();
}

async function vaultReport(v: LocalVault) {
  const topics = new Set(v.allTopics().map((t) => t.meta.slug));
  const missing = new Map<string, number>();
  for (const e of v.allEntries(false)) for (const t of e.meta.topics) if (!topics.has(t)) missing.set(t, (missing.get(t) ?? 0) + 1);
  const research = await new Research(v).status();
  return {
    vault: v.root,
    entries: v.allEntries(false).length,
    topics: topics.size,
    tags: Object.keys(v.tags.tags).length,
    private_tier: v.config.recipient ? "configured" : "not set up",
    private_entries: (await v.listPrivateStubs()).length,
    linked_topics_without_notes: Object.fromEntries(missing),
    role_conflicts: v.roleConflicts(),
    pending_review: research.pending_review,
    research_lock: research.lock,
  };
}

async function tag() {
  const v = await new LocalVault(vaultRoot()).open();
  if (sub === "list") return console.log(JSON.stringify(v.tags.tree(), null, 2));
  if (sub !== "add" || !arg) throw new Error("Usage: llacer tag add <slug> [--name N] [--parent P] [--alias A]");
  const res = await v.upsertTag(arg, { name: values.name, parents: values.parent, aliases: values.alias });
  console.log(`${res.created ? "Created" : "Updated"} tag "${res.slug}".`);
  for (const w of res.warnings) console.log(`Note: ${w.message}`);
}

async function photos() {
  const v = await new LocalVault(vaultRoot()).open();
  const cfg = (await new Research(v).sources()).photos;
  console.log(`Indexing photo metadata in: ${[...cfg.roots, ...(cfg.takeout_roots ?? [])].join(", ")}`);
  const res = await indexPhotos(cfg, Infinity, (done, total) => process.stdout.write(`\r${done}/${total} new or changed files`));
  console.log(`\nDone. ${res.total} files known, ${res.indexed} indexed this run.`);
}

async function passphrase() {
  const v = await new LocalVault(vaultRoot()).open();
  const file = new Uint8Array(await readFile(v.identityPath));
  const identity = await openIdentity(file, await secret("Current passphrase: "));
  await atomicWrite(v.identityPath, await protectIdentity(identity, await newPassphrase()));
  console.log("Passphrase changed.");
}

/** The MCP server config for Claude: every registered vault, or (with --vault) just that folder. */
function mcpConfig() {
  const pin = vaultPath ? ["--vault", path.resolve(vaultPath)] : [];
  console.log(JSON.stringify({ mcpServers: { llacer: { command: "node", args: [SERVER, ...pin] } } }, null, 2));
}

/**
 * A worker running chat turns with Claude Code (the user's subscription), falling back to the
 * Claude API when ANTHROPIC_API_KEY is set, Claude Code isn't available and the user says yes.
 */
function startWorker(info: ServerInfo, format: LogFormat, locate?: WorkerOptions["locate"]): Worker {
  let worker: Worker | undefined = undefined;
  const out = logger("worker", format);
  const log = (msg: string) => out(format === "json" ? msg : `[worker] ${msg}`);
  const onClose = (conversation: string) => worker?.conversationClosed(conversation);
  const claudeCode = new ClaudeCodeEngine({ claude: values.claude, model: values.model, onClose, log });
  const api = process.env.ANTHROPIC_API_KEY?.trim() ? new ApiEngine({ onClose, log }) : undefined;
  if (api) log(`API fallback ready (${api.model}, effort ${api.effort}); used only after you approve it in a conversation.`);
  const engine = new EngineRouter({ claudeCode, api });
  worker = new Worker({ url: info.url, token: info.worker_token, engine, log, locate });
  void worker.run();
  return worker;
}

async function serve() {
  const format = logFormat(); // a bad LLACER_LOG_FORMAT stops here, before anything starts
  if (!values["no-worker"]) { apiSettings(); claudeSettings({ model: values.model }); foodWebSetting(); } // and so does a bad LLACER_API_EFFORT or LLACER_FOOD_WEB
  const remote = remoteSettings(); // and a half-done remote access setup
  const tiles = mapTiles(); // and a bad LLACER_MAP_TILES
  const nudgeHours = journalNudgeHours(); // and a bad LLACER_JOURNAL_NUDGE_HOURS
  const lan = linkListen(); // and a bad LLACER_LINK_LISTEN
  const log = logger("server", format);
  // Every enabled vault (and the default one) opens now; others open when a browser selects them.
  const vaults = VaultSet.resolve({ vaultArg: vaultPath });
  await vaults.open();
  const v = vaults.default().local; // the journal nudge watches the default vault
  // Toasts on the PC itself (Windows); a container has no desktop to show them on.
  const toasts = process.platform === "win32" && !remote?.proxy ? windowsToasts(() => `${server.browserOrigin}/?journal`, log) : null;
  const nudge = nudgeHours ? new JournalNudge(v, { hours: nudgeHours, notifier: toasts, log }) : null;
  const server = new LlacerServer(vaults, { browserToken: await browserToken(values["new-token"]), remote, log, mapTiles: tiles, nudge, linkListen: lan });
  await server.start(values.port ? Number(values.port) : Number(process.env.PORT) || 4823);
  nudge?.start();
  if (remote?.proxy) {
    // No browser on this machine (a container): the launch link only works from inside it.
    log(`llacer: ${remote.origin} through a TLS-ending proxy, which reaches llacer over HTTP on ${remote.proxy.host}:${server.proxyPort}. Signing in with a passkey. Remote unlocks last ${remote.unlockMinutes} minute${remote.unlockMinutes === 1 ? "" : "s"}.`,
      { origin: remote.origin, listen: `${remote.proxy.host}:${server.proxyPort}` });
  } else {
    log(`llacer: ${server.launchUrl}`);
    log("This browser link signs you in and stays signed in across restarts. Ctrl+C to stop.");
    if (remote) {
      log(`Remote: ${remote.origin} (HTTPS on port ${server.httpsPort}), signing in with a passkey. Remote unlocks last ${remote.unlockMinutes} minute${remote.unlockMinutes === 1 ? "" : "s"}.`,
        { origin: remote.origin, https_port: server.httpsPort });
    }
  }
  if (remote && !server.auth!.passkeyCount) log("No passkeys yet: run `llacer passkey add` to add one.");
  if (lan) log(`Links: other computers' llacer can reach this one's vaults on ${lan.host}:${server.linkPort} (codes from \`llacer link add\`).`, { link_listen: `${lan.host}:${server.linkPort}` });
  for (const [id, why] of vaults.problems) log(`llacer: vault "${id}" isn't available: ${why}`, { level: "warn" });
  const worker = values["no-worker"] ? null : startWorker({ url: server.origin, worker_token: server.workerToken, pid: process.pid }, format);
  if (!values["no-open"] && !remote?.proxy) {
    const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", '""', server.launchUrl]] : [process.platform === "darwin" ? "open" : "xdg-open", [server.launchUrl]];
    spawn(cmd as string, args as string[], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true })
      .on("error", () => log("Couldn't open a browser here; open the link above yourself."))
      .unref();
  }
  await stopRequested(); // Ctrl+C, the window closing, a service stop, or scripts/start.ts asking
  worker?.stop();
  await nudge?.stop();
  await server.stop();
  vaults.close();
}

async function worker() {
  apiSettings();
  foodWebSetting();
  const read = async () => JSON.parse(await readFile(serverInfoPath(), "utf8")) as ServerInfo;
  let info: ServerInfo;
  try {
    info = await read();
  } catch {
    throw new Error(`No running server found (${serverInfoPath()}). Start it with "llacer serve --no-worker" first.`);
  }
  // The server restarted: its new address and token are in the same file.
  const locate = async () => {
    const next = await read().catch(() => null);
    return next ? { url: next.url, token: next.worker_token } : null;
  };
  const w = startWorker(info, logFormat(), locate);
  await stopRequested();
  w.stop();
}

async function passkey() {
  if (sub === "add") {
    const remote = remoteSettings();
    if (!remote) throw new Error("Remote access isn't set up: set LLACER_PUBLIC_ORIGIN, LLACER_TLS_CERT and LLACER_TLS_KEY first (docs/remote-access.md).");
    const { token } = await createEnrollment({ name: values.name });
    const link = `${remote.origin}/enroll#${token}`;
    // The QR code needs a terminal (it's drawn with colors); piped output gets the link alone.
    const qr = !values["no-qr"] && process.stdout.isTTY;
    console.log(`${qr ? "Scan this code with" : "Open this link on"} the phone or laptop that should get the passkey${qr ? ", or open the link below on it" : ""} (with the VPN on, if you're away):\n`);
    if (qr) console.log(qrToTerminal(encodeQr(link)) + "\n");
    console.log(`  ${link}\n`);
    console.log(`It works once, for ${ENROLL_MINUTES} minutes, while \`llacer serve\` is running. Running this again replaces it.`);
    return;
  }
  if (sub === "list") {
    const all = listPasskeys();
    const unlocking = new PasskeyUnlock().list();
    if (!all.length && !unlocking.length) return console.log("No passkeys. Add one with `llacer passkey add`.");
    if (all.length) console.log("Sign in from other devices:");
    for (const p of all) console.log(`  ${p.name}  (added ${p.created.slice(0, 10)}, last used ${p.last_used?.slice(0, 10) ?? "never"}, id ${p.id.slice(0, 10)}…)${unlocking.some((u) => u.id === p.id) ? `  also unlocks${unlocking.find((u) => u.id === p.id)!.pin ? " (with a llacer PIN)" : ""}` : ""}`);
    const own = unlocking.filter((u) => !all.some((p) => p.id === u.id));
    if (own.length) console.log("Unlock private data:");
    for (const p of own) console.log(`  ${p.name}  (${p.rp_id === "localhost" ? "this PC" : p.rp_id}, ${p.pin ? "with a llacer PIN" : "no PIN"}, added ${p.created.slice(0, 10)}, last used ${p.last_used?.slice(0, 10) ?? "never"}, id ${p.id.slice(0, 10)}…)`);
    return;
  }
  if (sub === "remove" && arg) {
    const gone = await removePasskeys(arg);
    const unlocking = await new PasskeyUnlock().remove(arg);
    if (!gone.length && !unlocking.length) throw new Error(`No passkey named "${arg}". See \`llacer passkey list\`.`);
    if (gone.length) console.log(`Removed ${gone.map((p) => `"${p.name}"`).join(", ")}. Browsers signed in with it are signed out.`);
    const only = unlocking.filter((u) => !gone.some((p) => p.id === u.id));
    if (only.length) console.log(`${only.map((p) => `"${p.name}"`).join(", ")} no longer ${only.length === 1 ? "unlocks" : "unlock"} private data.`);
    return;
  }
  throw new Error("Usage: llacer passkey add [--name N] [--no-qr] | list | remove <name or id>");
}

async function service() {
  if (sub === "install") {
    // Every registered vault, unless --vault pins one folder.
    const args = ["--no-open", ...(vaultPath ? ["--vault", path.resolve(vaultPath)] : [])];
    if (values.claude) args.push("--claude", values.claude);
    if (values.model) args.push("--model", values.model);
    if (values.port) args.push("--port", values.port);
    return installService({ node: process.execPath, script: fileURLToPath(import.meta.url), args, cwd: REPO });
  }
  if (sub === "remove") return removeService();
  if (sub === "status") return serviceStatus(serverInfoPath());
  throw new Error("Usage: llacer service install | remove | status");
}

try {
  if (values.help || !cmd) console.log(HELP);
  else if (cmd === "setup") await setup();
  else if (cmd === "init") await init();
  else if (cmd === "vaults") await vaultsCmd();
  else if (cmd === "link") await linkCmd();
  else if (cmd === "doctor") await doctor();
  else if (cmd === "tag") await tag();
  else if (cmd === "index-photos") await photos();
  else if (cmd === "passphrase") await passphrase();
  else if (cmd === "mcp-config") mcpConfig();
  else if (cmd === "serve") await serve();
  else if (cmd === "worker") await worker();
  else if (cmd === "passkey") await passkey();
  else if (cmd === "service") await service();
  else { console.log(HELP); process.exitCode = 1; }
} catch (err: any) {
  console.error(`vault: ${err.message}`);
  process.exitCode = 1;
}
