// `llacer service install|remove|status`: a Windows scheduled task that runs `llacer serve` at
// sign-in, as the signed-in user (Claude Code's login is theirs; never SYSTEM). The task runs a
// small PowerShell script in a hidden window, which writes the server's output to log files in
// <app folder>\service and restarts it after a crash.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "../core/app-config.ts";

export const TASK_NAME = "llacer";

export interface ServiceCommand {
  node: string;
  script: string;
  /** Arguments after `serve`. */
  args: string[];
  /** Working folder for the server (the repository). */
  cwd: string;
}

export const serviceDir = () => path.join(appDataDir(), "service");

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A PowerShell single-quoted literal. */
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** One Windows command-line argument (for Start-Process -ArgumentList). */
const winArg = (s: string) => (/[\s"]/.test(s) || !s ? `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"` : s);

/** The script the task runs: start the server, keep its output, restart it after a crash (up to 10 times). */
export function runnerScript(cmd: ServiceCommand, dir = serviceDir()): string {
  const argLine = [cmd.script, "serve", ...cmd.args].map(winArg).join(" ");
  return [
    "# llacer: started at sign-in by the scheduled task from `llacer service install`. Safe to delete with `llacer service remove`.",
    "$ErrorActionPreference = 'Stop'",
    `$dir = ${ps(dir)}`,
    "for ($i = 0; $i -lt 10; $i++) {",
    "  foreach ($f in 'serve.log', 'serve.err.log') { $p = Join-Path $dir $f; if (Test-Path $p) { Move-Item -Force $p \"$p.1\" } }",
    `  $p = Start-Process -FilePath ${ps(cmd.node)} -ArgumentList ${ps(argLine)} -WorkingDirectory ${ps(cmd.cwd)} -NoNewWindow -Wait -PassThru \``,
    "    -RedirectStandardOutput (Join-Path $dir 'serve.log') -RedirectStandardError (Join-Path $dir 'serve.err.log')",
    "  if ($p.ExitCode -eq 0) { exit 0 }",
    "  Start-Sleep -Seconds 30",
    "}",
    "exit 1",
    "",
  ].join("\r\n");
}

/** The task definition: at this user's sign-in, as this user, with no time limit and on battery too. */
export function taskXml(opts: { user: string; script: string; cwd: string }): string {
  const user = xml(opts.user);
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>llacer: runs llacer serve at sign-in (llacer service install).</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${user}</UserId>
      <Delay>PT15S</Delay>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${xml(opts.script)}"</Arguments>
      <WorkingDirectory>${xml(opts.cwd)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function schtasks(args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("schtasks", args, { encoding: "utf8", windowsHide: true });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function windowsOnly(): void {
  if (process.platform !== "win32") {
    throw new Error("`llacer service` sets up a Windows scheduled task. On macOS or Linux, run `llacer serve` from a launchd agent or a systemd user unit instead.");
  }
}

export async function installService(cmd: ServiceCommand, log = console.log): Promise<void> {
  windowsOnly();
  const dir = serviceDir();
  await mkdir(dir, { recursive: true });
  const script = path.join(dir, "run.ps1");
  await writeFile(script, "﻿" + runnerScript(cmd, dir), "utf8");
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME ?? "";
  const def = path.join(dir, "task.xml");
  // schtasks /XML wants UTF-16 with a byte-order mark.
  await writeFile(def, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml({ user, script, cwd: cmd.cwd }), "utf16le")]));
  const r = schtasks(["/Create", "/TN", TASK_NAME, "/XML", def, "/F"]);
  if (!r.ok) throw new Error(`schtasks couldn't create the task:\n${r.out}`);
  log(`Installed the "${TASK_NAME}" scheduled task: it runs \`llacer serve\` as ${user} each time you sign in.`);
  log(`Its output goes to ${path.join(dir, "serve.log")} (errors: serve.err.log).`);
  const run = schtasks(["/Run", "/TN", TASK_NAME]);
  log(run.ok ? "Started it now as well." : `It will start at your next sign-in (starting it now failed: ${run.out}).`);
  log("Settings come from your user environment variables or the app folder's config.json (docs/configuration.md).");
}

export async function removeService(log = console.log): Promise<void> {
  windowsOnly();
  schtasks(["/End", "/TN", TASK_NAME]);
  const r = schtasks(["/Delete", "/TN", TASK_NAME, "/F"]);
  if (!r.ok && !/cannot find|does not exist/i.test(r.out)) throw new Error(`schtasks couldn't remove the task:\n${r.out}`);
  await rm(path.join(serviceDir(), "run.ps1"), { force: true });
  await rm(path.join(serviceDir(), "task.xml"), { force: true });
  log(r.ok ? `Removed the "${TASK_NAME}" scheduled task (and stopped it if it was running).` : "There was no llacer task to remove.");
}

export function serviceStatus(serverInfo: string, log = console.log): void {
  windowsOnly();
  const r = schtasks(["/Query", "/TN", TASK_NAME, "/V", "/FO", "LIST"]);
  if (!r.ok) {
    log("Not installed. Run `llacer service install` to start llacer at sign-in.");
  } else {
    const wanted = /^(Status|Last Run Time|Last Result|Next Run Time|Run As User|Logon Mode|Scheduled Task State):/i;
    for (const line of r.out.split(/\r?\n/)) if (wanted.test(line.trim())) log(line.trim());
  }
  let running = "no server.json, so no server is running";
  if (existsSync(serverInfo)) {
    try {
      const info = JSON.parse(readFileSync(serverInfo, "utf8"));
      process.kill(info.pid, 0);
      running = `running (pid ${info.pid}, ${info.url})`;
    } catch {
      running = "server.json is left over from a server that's no longer running";
    }
  }
  log(`Server: ${running}.`);
  log(`Logs: ${path.join(serviceDir(), "serve.log")}`);
}
