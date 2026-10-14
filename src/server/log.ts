// What `llacer serve` and the worker print: plain lines for a terminal, or (LLACER_LOG_FORMAT=json,
// the container image's default) one JSON object per line on stdout for a log collector. Either
// way it's only what the server already said: start-up, certificates, the audit events and job
// ids. Never request paths, vault content or passphrases.

export type LogFormat = "text" | "json";
export type LogLevel = "info" | "warn" | "error";
/** A log line, with structured fields for the JSON format (the text format prints only `msg`). */
export type Log = (msg: string, fields?: Record<string, unknown> & { level?: LogLevel }) => void;

export function logFormat(env: NodeJS.ProcessEnv = process.env): LogFormat {
  const raw = env.LLACER_LOG_FORMAT?.trim().toLowerCase() || "text";
  if (raw !== "text" && raw !== "json") throw new Error(`LLACER_LOG_FORMAT must be text or json (got "${raw}").`);
  return raw;
}

/** A logger for one part of llacer (`source`: "server", "worker", "audit"…). */
export function logger(source: string, format: LogFormat = "text", write: (line: string) => void = (line) => process.stdout.write(line + "\n")): Log {
  if (format === "text") return (msg) => write(msg);
  return (msg, fields = {}) => {
    const { level = "info", ...rest } = fields;
    write(JSON.stringify({ time: new Date().toISOString(), level, source, msg, ...rest }));
  };
}
