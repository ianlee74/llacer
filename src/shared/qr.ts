// A small QR code encoder for the passkey enrollment link (`llacer passkey add`, and the PC's
// "Add a device" dialog): byte mode, error correction L or M, versions 1 to 10 (up to 213 bytes
// at M, plenty for an origin plus `/enroll#<token>`). No dependencies, so the CLI and the web app
// share it. The layout follows ISO/IEC 18004; test/qr.test.ts decodes the result back.

export type QrEcc = "L" | "M";

/** Rows of modules, `true` for dark. Square, 21 + 4 × (version − 1) on a side, without the quiet zone. */
export type QrMatrix = boolean[][];

const MAX_VERSION = 10;
// Per version (index 0 unused): error correction codewords per block, and the number of blocks.
const EC_PER_BLOCK: Record<QrEcc, number[]> = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
};
const BLOCKS: Record<QrEcc, number[]> = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
};
const ALIGNMENT: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const FORMAT_ECC: Record<QrEcc, number> = { L: 1, M: 0 };

/** All codewords (data + error correction) a version holds, after the function patterns. */
function totalCodewords(ver: number): number {
  let modules = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    modules -= (25 * n - 10) * n - 55;
    if (ver >= 7) modules -= 36;
  }
  return Math.floor(modules / 8);
}

function dataCodewords(ver: number, ecc: QrEcc): number {
  return totalCodewords(ver) - EC_PER_BLOCK[ecc][ver] * BLOCKS[ecc][ver];
}

/** The most bytes a version holds at this level (by default the largest version here). */
export function qrCapacity(ecc: QrEcc = "M", ver = MAX_VERSION): number {
  return dataCodewords(ver, ecc) - (ver < 10 ? 2 : 3);
}

// --- Reed–Solomon over GF(256), polynomial 0x11D ---------------------------------------------

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The generator polynomial's coefficients (leading 1 left out), highest power first. */
function generator(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(g.length + 1).fill(0);
    g.forEach((c, j) => {
      next[j] ^= c;
      next[j + 1] ^= mul(c, EXP[i]);
    });
    g = next;
  }
  return g.slice(1);
}

function remainder(data: number[], gen: number[]): number[] {
  const r = new Array(gen.length).fill(0);
  for (const b of data) {
    const factor = b ^ r.shift()!;
    r.push(0);
    gen.forEach((c, i) => { r[i] ^= mul(c, factor); });
  }
  return r;
}

// --- Encoding --------------------------------------------------------------------------------

/** The codewords in placement order: data blocks interleaved, then their error correction. */
function codewords(bytes: Uint8Array, ver: number, ecc: QrEcc): number[] {
  const capacity = dataCodewords(ver, ecc);
  const bits: number[] = [];
  const put = (value: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(0b0100, 4); // byte mode
  put(bytes.length, ver < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity * 8 - bits.length)); // terminator
  put(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const nBlocks = BLOCKS[ecc][ver], ecLen = EC_PER_BLOCK[ecc][ver];
  const short = Math.floor(capacity / nBlocks), longCount = capacity % nBlocks;
  const gen = generator(ecLen);
  const blocks: number[][] = [], ec: number[][] = [];
  for (let b = 0, at = 0; b < nBlocks; b++) {
    const len = short + (b >= nBlocks - longCount ? 1 : 0); // the longer blocks come last
    blocks.push(data.slice(at, at + len));
    ec.push(remainder(blocks[b], gen));
    at += len;
  }
  const out: number[] = [];
  for (let i = 0; i <= short; i++) for (const blk of blocks) if (i < blk.length) out.push(blk[i]);
  for (let i = 0; i < ecLen; i++) for (const e of ec) out.push(e[i]);
  return out;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Builds the code for one mask. `grid[y][x]`, x the column. */
function build(cw: number[], ver: number, ecc: QrEcc, mask: number): QrMatrix {
  const size = ver * 4 + 17;
  const grid: QrMatrix = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => { grid[y][x] = dark; fixed[y][x] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); } // timing
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) { // finders and their separators
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  }
  const al = ALIGNMENT[ver], last = al.length - 1;
  for (let i = 0; i <= last; i++) for (let j = 0; j <= last; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue; // under a finder
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }

  // Format information: the level and mask, BCH(15,5), twice.
  const fdata = (FORMAT_ECC[ecc] << 3) | mask;
  let rem = fdata;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const format = ((fdata << 10) | rem) ^ 0x5412;
  const fbit = (i: number) => ((format >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, fbit(i));
  set(8, 7, fbit(6));
  set(8, 8, fbit(7));
  set(7, 8, fbit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, fbit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, fbit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, fbit(i));
  set(8, size - 8, true); // the dark module

  // Version information (7 and up), BCH(18,6), twice.
  if (ver >= 7) {
    let r = ver;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const bits = (ver << 12) | r;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // The data, in two-column zigzags from the bottom right, skipping the vertical timing column.
  let bit = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++) {
      const y = upward ? size - 1 - v : v;
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue;
        const dark = bit < cw.length * 8 && ((cw[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1; // remainder bits are 0
        bit++;
        grid[y][x] = dark !== MASKS[mask](x, y);
      }
    }
  }
  return grid;
}

/** The standard's penalty score; the encoder keeps the mask with the lowest. */
function penalty(grid: QrMatrix): number {
  const size = grid.length;
  let score = 0, dark = 0;
  const lines = (get: (i: number, j: number) => boolean) => {
    for (let i = 0; i < size; i++) {
      let run = 1;
      for (let j = 1; j <= size; j++) {
        if (j < size && get(i, j) === get(i, j - 1)) { run++; continue; }
        if (run >= 5) score += run - 2;
        run = 1;
      }
      // Finder look-alikes: dark-light-dark×3-light-dark with four light modules on one side.
      for (let j = 0, window = 0; j < size; j++) {
        window = ((window << 1) | (get(i, j) ? 1 : 0)) & 0x7ff;
        if (j >= 10 && (window === 0b10111010000 || window === 0b00001011101)) score += 40;
      }
    }
  };
  lines((i, j) => grid[i][j]);
  lines((i, j) => grid[j][i]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (grid[y][x]) dark++;
    if (x + 1 < size && y + 1 < size) {
      const c = grid[y][x];
      if (grid[y][x + 1] === c && grid[y + 1][x] === c && grid[y + 1][x + 1] === c) score += 3;
    }
  }
  const total = size * size;
  score += Math.max(0, Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

/**
 * Encodes text (as UTF-8) in the smallest version that holds it. `mask` picks a mask pattern
 * (0–7) instead of the lowest-penalty one, for tests against other encoders.
 */
export function encodeQr(text: string, opts: { ecc?: QrEcc; mask?: number } = {}): QrMatrix {
  const ecc = opts.ecc ?? "M";
  const bytes = new TextEncoder().encode(text);
  let ver = 1;
  while (ver <= MAX_VERSION && bytes.length > qrCapacity(ecc, ver)) ver++;
  if (ver > MAX_VERSION) throw new Error(`Too long for a QR code here (${bytes.length} bytes; at most ${qrCapacity(ecc)}).`);
  const cw = codewords(bytes, ver, ecc);
  if (opts.mask !== undefined) return build(cw, ver, ecc, opts.mask);
  let best: QrMatrix | null = null, bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const grid = build(cw, ver, ecc, m);
    const s = penalty(grid);
    if (s < bestScore) { best = grid; bestScore = s; }
  }
  return best!;
}

// --- Drawing ---------------------------------------------------------------------------------

const QUIET = 4;

/**
 * The code for a terminal: two rows of modules per line with half blocks, black on white
 * whatever the terminal's colors (ANSI 256-color), with the standard four-module quiet zone.
 */
export function qrToTerminal(grid: QrMatrix, quiet = QUIET): string {
  const size = grid.length + quiet * 2;
  const dark = (x: number, y: number) => grid[y - quiet]?.[x - quiet] === true;
  const lines: string[] = [];
  for (let y = 0; y < size; y += 2) {
    let line = "\x1b[38;5;16;48;5;231m";
    for (let x = 0; x < size; x++) {
      const top = dark(x, y), bottom = y + 1 < size && dark(x, y + 1);
      line += top ? (bottom ? "█" : "▀") : bottom ? "▄" : " ";
    }
    lines.push(line + "\x1b[0m");
  }
  return lines.join("\n");
}

/** An SVG path of the dark modules, one unit each, offset by the quiet zone (the view box is `size + 2 × quiet`). */
export function qrToSvgPath(grid: QrMatrix, quiet = QUIET): string {
  let d = "";
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let w = 1;
      while (row[x + w]) w++;
      d += `M${x + quiet} ${y + quiet}h${w}v1h-${w}z`;
      x += w - 1;
    }
  });
  return d;
}
