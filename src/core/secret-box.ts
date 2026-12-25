// Seals small secrets (a sign-in's tokens) for storage in the app folder.
//   Windows: DPAPI, for the signed-in Windows user, through ps/protect.ps1. There's no fallback: when
//   it fails, nothing is stored.
//   macOS and Linux: not encrypted. The file they're in has mode 0600, and Settings says so.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./ps/protect.ps1", import.meta.url));
const TIMEOUT_MS = 30_000;

export interface SecretBox {
  /** False: what it "seals" can be read by whoever can read the file. */
  readonly encrypted: boolean;
  seal(text: string): Promise<string>;
  /** Throws when it was sealed by another user or on another computer. */
  open(sealed: string): Promise<string>;
}

/** Runs protect.ps1: base64 in over stdin, base64 out over stdout. */
function dpapi(mode: "seal" | "open", data: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const failed = (why: string) => reject(new Error(`Windows couldn't ${mode === "seal" ? "encrypt" : "decrypt"} the sign-in (${why}).`));
    const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Mode", mode], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: TIMEOUT_MS });
    let out = "", err = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.stderr.on("data", (d) => { err = (err + d).slice(0, 200); });
    proc.stdin.on("error", () => {}); // it died first: "close" says so
    proc.on("error", (e: NodeJS.ErrnoException) => failed(e.code ?? "PowerShell didn't start"));
    proc.on("close", (code) => (code === 0 && out.trim() ? resolve(out.trim()) : failed(/^\w+$/.test(err.trim()) ? err.trim() : `PowerShell ended with ${code}`)));
    proc.stdin.end(data);
  });
}

const WINDOWS: SecretBox = {
  encrypted: true,
  seal: async (text) => `dpapi:${await dpapi("seal", Buffer.from(text).toString("base64"))}`,
  open: async (sealed) => {
    if (!sealed.startsWith("dpapi:")) throw new Error("This sign-in wasn't encrypted on Windows.");
    return Buffer.from(await dpapi("open", sealed.slice(6)), "base64").toString("utf8");
  },
};

const PLAIN: SecretBox = {
  encrypted: false,
  seal: async (text) => `plain:${text}`,
  open: async (sealed) => {
    if (!sealed.startsWith("plain:")) throw new Error("This sign-in was encrypted on another computer.");
    return sealed.slice(6);
  },
};

export const secretBox = (platform: NodeJS.Platform = process.platform): SecretBox => (platform === "win32" ? WINDOWS : PLAIN);
