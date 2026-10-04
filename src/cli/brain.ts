#!/usr/bin/env node
// brain — llacer command line: init, doctor, tag, index-photos, passphrase.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Vault, defaultVaultPath } from "../core/vault.ts";
import { Research, indexPhotos } from "../core/research.ts";
import { generateKeypair, openIdentity, protectIdentity } from "../core/crypto.ts";
import { atomicWrite } from "../core/util.ts";

const HELP = `brain — llacer second brain

Usage:
  brain init [--vault <path>]          Create the vault, private-tier keypair and passphrase
  brain doctor                         Check the vault (counts, broken links, role conflicts)
  brain tag add <slug> [--name N] [--parent P]... [--alias A]...
  brain tag list
  brain index-photos                   Build the photo metadata index (EXIF / Takeout)
  brain passphrase                     Change the private-tier passphrase
  brain mcp-config                     Print the MCP server config for Claude

Vault: --vault, else $LLACER_VAULT, else ${defaultVaultPath()}`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    vault: { type: "string" },
    name: { type: "string" },
    parent: { type: "string", multiple: true },
    alias: { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
  },
});
const root = values.vault ?? defaultVaultPath();
const [cmd, sub, arg] = positionals;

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

async function init() {
  const vault = new Vault(root);
  console.log(`Vault: ${vault.root}`);
  let recipient: string | undefined;
  if (existsSync(vault.identityPath)) {
    console.log("Private tier already set up (identity.age exists). Keeping it.");
  } else {
    console.log("\nSetting up the private tier. The passphrase protects your private-entry key.");
    console.log("It is never stored and cannot be recovered — if you lose it, private entries are unreadable.\n");
    const pass = await newPassphrase();
    const kp = await generateKeypair();
    await atomicWrite(vault.identityPath, await protectIdentity(kp.identity, pass));
    recipient = kp.recipient;
  }
  const v = await Vault.init(root, { recipient });
  await new Research(v).ensureFiles();
  console.log(`\nReady. ${v.allEntries(false).length} entries, ${v.allTopics().length} topics, ${Object.keys(v.tags.tags).length} tags.`);
  console.log("Next: register the MCP server (brain mcp-config) and open the vault folder in Obsidian if you like.");
}

async function doctor() {
  const v = await new Vault(root).open();
  const topics = new Set(v.allTopics().map((t) => t.meta.slug));
  const missing = new Map<string, number>();
  for (const e of v.allEntries(false)) for (const t of e.meta.topics) if (!topics.has(t)) missing.set(t, (missing.get(t) ?? 0) + 1);
  const research = await new Research(v).status();
  console.log(JSON.stringify({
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
  }, null, 2));
}

async function tag() {
  const v = await new Vault(root).open();
  if (sub === "list") return console.log(JSON.stringify(v.tags.tree(), null, 2));
  if (sub !== "add" || !arg) throw new Error("Usage: brain tag add <slug> [--name N] [--parent P] [--alias A]");
  const res = await v.upsertTag(arg, { name: values.name, parents: values.parent, aliases: values.alias });
  console.log(`${res.created ? "Created" : "Updated"} tag "${res.slug}".`);
  for (const w of res.warnings) console.log(`Note: ${w.message}`);
}

async function photos() {
  const v = await new Vault(root).open();
  const cfg = (await new Research(v).sources()).photos;
  console.log(`Indexing photo metadata in: ${[...cfg.roots, ...(cfg.takeout_roots ?? [])].join(", ")}`);
  const res = await indexPhotos(cfg, Infinity, (done, total) => process.stdout.write(`\r${done}/${total} new or changed files`));
  console.log(`\nDone. ${res.total} files known, ${res.indexed} indexed this run.`);
}

async function passphrase() {
  const v = await new Vault(root).open();
  const file = new Uint8Array(await readFile(v.identityPath));
  const identity = await openIdentity(file, await secret("Current passphrase: "));
  await atomicWrite(v.identityPath, await protectIdentity(identity, await newPassphrase()));
  console.log("Passphrase changed.");
}

function mcpConfig() {
  const server = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mcp", "server.ts");
  console.log(JSON.stringify({ mcpServers: { llacer: { command: "node", args: [server], env: { LLACER_VAULT: root } } } }, null, 2));
}

try {
  if (values.help || !cmd) console.log(HELP);
  else if (cmd === "init") await init();
  else if (cmd === "doctor") await doctor();
  else if (cmd === "tag") await tag();
  else if (cmd === "index-photos") await photos();
  else if (cmd === "passphrase") await passphrase();
  else if (cmd === "mcp-config") mcpConfig();
  else { console.log(HELP); process.exitCode = 1; }
} catch (err: any) {
  console.error(`brain: ${err.message}`);
  process.exitCode = 1;
}
