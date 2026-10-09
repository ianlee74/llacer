// One way to hear "stop" for every llacer process, so each closes the vault (and its index
// database) before exiting instead of dying mid-write:
//   - Ctrl+C (SIGINT), a service manager or Docker (SIGTERM)
//   - the console window closing (SIGHUP on Windows: about five seconds before Windows ends it)
//   - Ctrl+Break (SIGBREAK, Windows)
//   - "shutdown" over the IPC channel, how scripts/start.ts asks on Windows, where a signal
//     sent to another process can't be caught
//   - stdin closing, for the MCP server, whose client stops it that way

export const STOP_MESSAGE = "shutdown";

const SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP", ...(process.platform === "win32" ? ["SIGBREAK" as NodeJS.Signals] : [])];

/** Calls `stop` once, on the first stop request. */
export function onStop(stop: () => void | Promise<void>, opts: { stdin?: boolean } = {}): void {
  let stopping = false;
  const once = () => {
    if (stopping) return;
    stopping = true;
    void stop();
  };
  for (const s of SIGNALS) process.once(s, once);
  if (process.send) {
    process.on("message", (m) => m === STOP_MESSAGE && once());
    process.channel?.unref(); // listening for it mustn't keep the process alive
  }
  if (opts.stdin) {
    process.stdin.once("end", once);
    process.stdin.once("close", once);
  }
}

/** Resolves on the first stop request. */
export function stopRequested(): Promise<void> {
  return new Promise((resolve) => onStop(resolve));
}
