// Photos sent with a message (a nutrition label, a plate of food). The browser shrinks each one to
// at most 1568 px on its long side (what Claude reads) and re-encodes it as JPEG before it leaves
// the device, which also drops its EXIF data, location included. Only the time it was taken (the
// file's time) goes along, as a header.
import { CSRF_HEADER, type PhotoUploaded } from "../../src/shared/api.ts";
import { NotSignedIn, Unreachable } from "./api.ts";

const LONG_EDGE = 1568;
const QUALITY = 0.85;
/** Photos with one message (the server's limit too). */
export const MAX_PHOTOS = 4;

/** A photo picked for the next message: uploading, ready (with its id), or failed. */
export interface Attachment {
  key: string;
  /** A local preview (object URL) until it's sent. */
  preview: string;
  id?: string;
  error?: string;
}

/** Shrinks and re-encodes an image file as JPEG. */
export async function shrink(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions).catch(() => null);
  if (!bitmap) throw new Error("That file isn't a photo this browser can read.");
  const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Can't prepare the photo in this browser.");
  g.fillStyle = "#fff"; // a transparent PNG gets a white background, not black
  g.fillRect(0, 0, w, h);
  g.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Can't prepare the photo."))), "image/jpeg", QUALITY));
}

/** Shrinks a picked photo and uploads it; the id goes with the message. */
export async function uploadPhoto(file: File): Promise<PhotoUploaded> {
  const body = await shrink(file);
  let res: Response;
  try {
    res = await fetch("/api/uploads", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "image/jpeg",
        [CSRF_HEADER]: "1",
        ...(file.lastModified ? { "x-photo-taken": new Date(file.lastModified).toISOString() } : {}),
      },
      body,
    });
  } catch {
    throw new Unreachable("Can't reach llacer.");
  }
  if (res.status === 401) throw new NotSignedIn();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `llacer answered ${res.status}`);
  return data as PhotoUploaded;
}

/** An uploaded photo, while the server keeps it (7 days). */
export const uploadUrl = (id: string) => `/api/uploads/${encodeURIComponent(id)}`;
/** A kept photo in the vault (media/…): an entry's meal photo or a food's label. */
export const keptPhotoUrl = (path: string) => `/api/health/photo?path=${encodeURIComponent(path)}`;

/** Image files among dropped or pasted items. */
export function imageFiles(list: FileList | DataTransferItemList | null | undefined): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (const x of Array.from(list as ArrayLike<File | DataTransferItem>)) {
    const f = x instanceof File ? x : x.kind === "file" ? x.getAsFile() : null;
    if (f && f.type.startsWith("image/")) out.push(f);
  }
  return out;
}
