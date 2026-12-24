// A self-signed certificate made with node:crypto alone (no openssl), for the HTTPS tests.
// Just enough DER for an EC P-256 certificate with a subjectAltName.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts);
function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const chunk: number[] = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
const utcTime = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
const attr = (type: string, value: string) => tlv(0x31, seq(oid(type), tlv(0x0c, Buffer.from(value))));
/** CN = the host; O makes each certificate's name unique, so a client trusting several finds the right one. */
const name = (cn: string, serial: Buffer) => seq(attr("2.5.4.10", `llacer test ${serial.toString("hex")}`), attr("2.5.4.3", cn));

/** A certificate and key (PEM) for `hosts`, valid from yesterday for `days`. */
export function selfSigned(hosts: string[], opts: { days?: number; notBefore?: Date } = {}): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const from = opts.notBefore ?? new Date(Date.now() - 86_400_000);
  const to = new Date(from.getTime() + (opts.days ?? 30) * 86_400_000);
  const ecdsaSha256 = seq(oid("1.2.840.10045.4.3.2"));
  const serial = randomBytes(8);
  serial[0] &= 0x7f; // positive
  serial[0] |= 0x40; // and never a leading zero byte, which DER does not allow
  const san = seq(oid("2.5.29.17"), tlv(0x04, seq(...hosts.map((h) => tlv(0x82, Buffer.from(h))))));
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // v3
    tlv(0x02, serial),
    ecdsaSha256,
    name(hosts[0], serial),
    seq(utcTime(from), utcTime(to)),
    name(hosts[0], serial),
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(san)),
  );
  const signature = sign("sha256", tbs, privateKey);
  const der = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.from([0]), signature));
  const pem = `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/.{64}/g, "$&\n").replace(/\n?$/, "\n")}-----END CERTIFICATE-----\n`;
  return { cert: pem, key: privateKey.export({ type: "pkcs8", format: "pem" }) as string };
}
