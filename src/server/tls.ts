// The HTTPS certificate: read from disk, and read again when an ACME client renews it.
import { X509Certificate } from "node:crypto";
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { createSecureContext, type SecureContextOptions } from "node:tls";

export interface TlsFiles { cert: string; key: string }

/** Reads the certificate and key, and checks they load (a bad pair throws here, not per connection). */
export function readTls(files: TlsFiles): SecureContextOptions & { cert: Buffer; key: Buffer } {
  const pair = { cert: readFileSync(files.cert), key: readFileSync(files.key) };
  createSecureContext(pair);
  return pair;
}

/** Problems worth a warning: the certificate doesn't name the host, or has expired. */
export function certProblems(cert: Buffer, hostname: string, now = new Date()): string[] {
  const x = new X509Certificate(cert);
  const out: string[] = [];
  if (!x.checkHost(hostname)) out.push(`the certificate isn't for ${hostname} (it's for ${x.subjectAltName ?? x.subject})`);
  if (new Date(x.validTo) < now) out.push(`the certificate expired on ${x.validTo}`);
  else if (new Date(x.validFrom) > now) out.push(`the certificate isn't valid until ${x.validFrom}`);
  return out;
}

/**
 * Watches both files and calls `onChange` with the new pair once they load together. ACME
 * clients write the two files one after the other, so a pair that doesn't load yet (a new
 * certificate with the old key) is retried on the next change instead of being applied.
 */
export function watchTls(files: TlsFiles, onChange: (pair: ReturnType<typeof readTls>) => void, onError: (err: Error) => void, intervalMs = 5_000): () => void {
  let timer: NodeJS.Timeout | null = null;
  const changed = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        onChange(readTls(files));
      } catch (err) {
        onError(err as Error);
      }
    }, Math.min(intervalMs, 1_000));
    timer.unref();
  };
  // Polling (not fs.watch): renewals often replace the file or a symlink, which fs.watch can miss.
  watchFile(files.cert, { interval: intervalMs, persistent: false }, changed);
  watchFile(files.key, { interval: intervalMs, persistent: false }, changed);
  return () => {
    unwatchFile(files.cert, changed);
    unwatchFile(files.key, changed);
    if (timer) clearTimeout(timer);
  };
}
