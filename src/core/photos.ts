// Food photos: a nutrition label or a plate, sent from the web app or dropped in the vault's
// inbox, read by Claude, and kept (public, like meals) when an entry or a food uses one.
//
//   <app data>/uploads/<id>.jpg + <id>.json     sent from the web app; gone after 7 days unless kept
//   <vault>/inbox/<name>.jpg                    dropped by hand (any MCP client can view them)
//   <vault>/media/YYYY/MM/<date>-<name>.jpg     kept: linked by entries' `photos` and foods' label sources
//
// The web app shrinks a photo and re-encodes it before uploading, which drops its EXIF data (GPS
// included). Photos from the inbox are kept as they are.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { appDataDir } from "./app-config.ts";
import { localIso } from "./time.ts";
import { atomicWrite, isGuideFile, slugify, toPosix } from "./util.ts";

export const MEDIA_DIR = "media";
export const INBOX_DIR = "inbox";
/** What Claude reads in one image: 5 MB (the API's limit). */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
/** An upload nothing kept is deleted after this long. */
export const STAGED_DAYS = 7;
export const PHOTO_ID = /^p_[0-9a-f]{12}$/;

export type PhotoType = "image/jpeg" | "image/png" | "image/webp";
const EXT: Record<PhotoType, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
const TYPE_OF_EXT: Record<string, PhotoType> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

export class PhotoError extends Error {}

/** What the bytes are, from their first bytes (not from what the sender says). */
export function sniffPhoto(b: Uint8Array): PhotoType | undefined {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "image/webp";
  return undefined;
}

export interface StagedPhoto {
  id: string;
  type: PhotoType;
  /** When it was uploaded (ISO). */
  created: string;
  /** When it was taken, as the browser reported it (the file's time). */
  taken?: string;
  bytes: number;
  /** Where it was kept, by vault folder: using the same upload again reuses that copy. */
  kept?: Record<string, string>;
}

/** Photos sent from the web app, waiting to be read and maybe kept. Shared by every vault on this computer. */
export class PhotoStage {
  /** `dir`: default the app data folder's uploads/ (looked up when used, so LLACER_DATA can change). */
  private fixedDir?: string;
  constructor(dir?: string) {
    this.fixedDir = dir;
  }
  get dir(): string {
    return this.fixedDir ?? path.join(appDataDir(), "uploads");
  }

  async add(data: Uint8Array, opts: { taken?: string } = {}): Promise<StagedPhoto> {
    if (!data.length) throw new PhotoError("The photo is empty.");
    if (data.length > MAX_PHOTO_BYTES) throw new PhotoError("The photo is over 5 MB. Send a smaller one.");
    const type = sniffPhoto(data);
    if (!type) throw new PhotoError("That isn't a JPEG, PNG or WebP photo.");
    await mkdir(this.dir, { recursive: true });
    void this.prune().catch(() => {});
    const id = `p_${randomBytes(6).toString("hex")}`;
    const taken = opts.taken && !Number.isNaN(Date.parse(opts.taken)) ? new Date(opts.taken).toISOString() : undefined;
    const meta: StagedPhoto = { id, type, created: new Date().toISOString(), taken, bytes: data.length };
    await writeFile(path.join(this.dir, id + EXT[type]), data);
    await writeFile(path.join(this.dir, `${id}.json`), JSON.stringify(meta));
    return meta;
  }

  async info(id: string): Promise<StagedPhoto | undefined> {
    if (!PHOTO_ID.test(id)) return undefined;
    try {
      const meta = JSON.parse(await readFile(path.join(this.dir, `${id}.json`), "utf8")) as StagedPhoto;
      return existsSync(this.file(meta)) ? meta : undefined;
    } catch {
      return undefined;
    }
  }

  async read(id: string): Promise<{ meta: StagedPhoto; data: Buffer } | undefined> {
    const meta = await this.info(id);
    return meta ? { meta, data: await readFile(this.file(meta)) } : undefined;
  }

  /** Notes that a vault kept this upload at `rel`. */
  async markKept(id: string, root: string, rel: string): Promise<void> {
    const meta = await this.info(id);
    if (!meta) return;
    meta.kept = { ...meta.kept, [path.resolve(root)]: rel };
    await writeFile(path.join(this.dir, `${id}.json`), JSON.stringify(meta));
  }

  private file(meta: StagedPhoto): string {
    return path.join(this.dir, meta.id + EXT[meta.type]);
  }

  /** Deletes uploads older than STAGED_DAYS (kept ones were copied into a vault). */
  async prune(now = Date.now()): Promise<number> {
    const cutoff = now - STAGED_DAYS * 86_400_000;
    let n = 0;
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      if (!/^p_[0-9a-f]{12}\./.test(name)) continue;
      const file = path.join(this.dir, name);
      const s = await stat(file).catch(() => null);
      if (s && s.mtimeMs < cutoff) {
        await rm(file, { force: true });
        if (!name.endsWith(".json")) n++;
      }
    }
    return n;
  }
}

/** A vault-relative photo path that's safe to read: under media/ or inbox/, an image, no way out. */
export function vaultPhotoPath(root: string, rel: string): string | undefined {
  const posix = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!/^(media|inbox)\//.test(posix) || posix.split("/").some((p) => p === ".." || p === "." || p === "")) return undefined;
  if (!TYPE_OF_EXT[path.extname(posix).toLowerCase()]) return undefined;
  const abs = path.resolve(root, posix);
  return abs.startsWith(path.resolve(root) + path.sep) ? abs : undefined;
}

export function photoTypeOf(file: string): PhotoType | undefined {
  return TYPE_OF_EXT[path.extname(file).toLowerCase()];
}

export interface InboxPhoto {
  path: string;
  bytes: number;
  modified: string;
  /** Why Claude can't view it (too big, or a format it can't read). */
  problem?: string;
}

/**
 * A vault's photos: the hand-drop inbox and the kept ones in media/. `stage` is where the web
 * app's uploads wait (one per computer).
 */
export class Photos {
  private owner: { root: string };
  readonly stage: PhotoStage;
  constructor(owner: { root: string }, stage = new PhotoStage()) {
    this.owner = owner;
    this.stage = stage;
  }
  private get root(): string {
    return this.owner.root;
  }

  /** Photos dropped in the vault's inbox/ folder, newest first. Other files there are listed with the reason they can't be used. */
  async inbox(): Promise<InboxPhoto[]> {
    const dir = path.join(this.root, INBOX_DIR);
    const out: InboxPhoto[] = [];
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (name.startsWith(".") || isGuideFile(name)) continue;
      const s = await stat(path.join(dir, name)).catch(() => null);
      if (!s?.isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      const problem = !TYPE_OF_EXT[ext]
        ? /^\.(heic|heif)$/.test(ext) ? "HEIC photos can't be read: export it as JPEG." : ext === ".csv" ? "Not a photo: a workout export? Import it with workout_import." : "Not a JPEG, PNG or WebP photo."
        : s.size > MAX_PHOTO_BYTES ? "Over 5 MB: export a smaller copy." : undefined;
      out.push({ path: `${INBOX_DIR}/${name}`, bytes: s.size, modified: new Date(s.mtimeMs).toISOString(), problem });
    }
    return out.sort((a, b) => b.modified.localeCompare(a.modified));
  }

  /** A photo's bytes: an upload's id (p_…), or a path under inbox/ or media/. */
  async read(ref: string): Promise<{ data: Buffer; type: PhotoType; ref: string; taken?: string }> {
    if (PHOTO_ID.test(ref)) {
      const staged = await this.stage.read(ref);
      if (!staged) throw new PhotoError(`Photo ${ref} isn't here: uploads are kept for ${STAGED_DAYS} days, and only on the computer they were sent to.`);
      return { data: staged.data, type: staged.meta.type, ref, taken: staged.meta.taken };
    }
    const abs = vaultPhotoPath(this.root, ref);
    if (!abs) throw new PhotoError(`"${ref}" isn't a photo: give an upload's id (p_…) or a path under inbox/ or media/.`);
    const s = await stat(abs).catch(() => null);
    if (!s?.isFile()) throw new PhotoError(`No photo at ${ref}.`);
    if (s.size > MAX_PHOTO_BYTES) throw new PhotoError(`${ref} is over 5 MB: export a smaller copy.`);
    const data = await readFile(abs);
    const type = sniffPhoto(data);
    if (!type) throw new PhotoError(`${ref} isn't a JPEG, PNG or WebP photo.`);
    return { data, type, ref: toPosix(path.relative(this.root, abs)), taken: s.mtime.toISOString() };
  }

  /**
   * Keeps a photo in media/YYYY/MM/ and returns its vault path. An upload is copied, an inbox
   * photo moved; a photo already in media/ stays where it is. `date` (YYYY-MM-DD) and `name`
   * make the file name: 2026-10-13-lunch.jpg.
   */
  async keep(ref: string, opts: { date: string; name: string }): Promise<string> {
    const posix = ref.replace(/\\/g, "/");
    if (posix.startsWith(`${MEDIA_DIR}/`)) {
      if (!vaultPhotoPath(this.root, posix) || !existsSync(path.join(this.root, posix))) throw new PhotoError(`No photo at ${ref}.`);
      return posix;
    }
    if (PHOTO_ID.test(ref)) {
      const already = (await this.stage.info(ref))?.kept?.[path.resolve(this.root)];
      if (already && existsSync(path.join(this.root, already))) return already;
    }
    const photo = await this.read(ref);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? opts.date : localIso().slice(0, 10);
    const ext = EXT[photo.type];
    const base = `${MEDIA_DIR}/${date.slice(0, 4)}/${date.slice(5, 7)}/${date}-${slugify(opts.name, 50)}`;
    let rel = base + ext;
    for (let i = 2; existsSync(path.join(this.root, rel)); i++) rel = `${base}-${i}${ext}`;
    if (posix.startsWith(`${INBOX_DIR}/`)) {
      await mkdir(path.dirname(path.join(this.root, rel)), { recursive: true });
      await rename(path.join(this.root, photo.ref), path.join(this.root, rel));
    } else {
      await atomicWrite(path.join(this.root, rel), photo.data);
      await this.stage.markKept(ref, this.root, rel);
    }
    return rel;
  }
}
