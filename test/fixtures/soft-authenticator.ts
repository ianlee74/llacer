// A passkey in software, for the tests: it answers WebAuthn registration and sign-in options
// the way a browser and platform authenticator would (attestation "none", EC P-256, ES256).
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

function cbor(v: Cbor): Buffer {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

const UP = 0x01, UV = 0x04, AT = 0x40;

export class SoftAuthenticator {
  readonly id = randomBytes(16);
  private key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  private counter = 0;
  /** The authenticator's PRF (hmac-secret) key; null: it doesn't support PRF. */
  private prfKey: Buffer | null = randomBytes(32);
  origin: string;
  constructor(origin: string) {
    this.origin = origin;
  }

  private authData(rpId: string, flags: number, extra: Buffer = Buffer.alloc(0)): Buffer {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(++this.counter);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), count, extra]);
  }

  /** The browser's answer to registration options (navigator.credentials.create). */
  register(options: any, opts: { origin?: string } = {}): any {
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: opts.origin ?? this.origin, crossOrigin: false }));
    const jwk = this.key.publicKey.export({ format: "jwk" });
    const cose = cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.id.length);
    const authData = this.authData(options.rp.id, UP | UV | AT, Buffer.concat([Buffer.alloc(16), idLen, this.id, cose]));
    const attestation = cbor(new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: b64url(this.id), rawId: b64url(this.id), type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
      response: { clientDataJSON: b64url(clientData), attestationObject: b64url(attestation), transports: ["internal"] },
    };
  }

  /** Like an authenticator without the PRF extension. */
  withoutPrf(): this {
    this.prfKey = null;
    return this;
  }

  /**
   * The PRF extension's result for sign-in options that ask for it (evalByCredential with
   * base64url salts, as llacer sends them): base64url, or undefined without PRF support.
   */
  prf(options: any): string | undefined {
    const salt = options.extensions?.prf?.evalByCredential?.[b64url(this.id)]?.first ?? options.extensions?.prf?.eval?.first;
    if (!this.prfKey || !salt) return undefined;
    return b64url(createHmac("sha256", this.prfKey).update(Buffer.from(salt, "base64url")).digest());
  }

  /** The browser's answer to sign-in options (navigator.credentials.get). `uv: false`: no fingerprint or PIN. */
  assert(options: any, opts: { origin?: string; uv?: boolean; rpId?: string } = {}): any {
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: opts.origin ?? this.origin, crossOrigin: false }));
    const authData = this.authData(opts.rpId ?? options.rpId, UP | (opts.uv === false ? 0 : UV));
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.key.privateKey);
    return {
      id: b64url(this.id), rawId: b64url(this.id), type: "public-key", clientExtensionResults: {}, authenticatorAttachment: "platform",
      response: { clientDataJSON: b64url(clientData), authenticatorData: b64url(authData), signature: b64url(signature) },
    };
  }
}
