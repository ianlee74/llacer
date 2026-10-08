// A test-only QR decoder for clean module grids (no image processing, no error correction):
// it reads the format and version information, unmasks, de-interleaves the blocks, checks every
// block's Reed–Solomon syndromes are zero, and parses byte-mode segments. It shares no code with
// src/shared/qr.ts, so a round trip through both checks the encoder against the standard.

// Per version 1–10: [EC codewords per block, blocks] for L and M (ISO/IEC 18004 table 9).
const TABLE: Record<"L" | "M", [number, number][]> = {
  L: [[7, 1], [10, 1], [15, 1], [20, 1], [26, 1], [18, 2], [20, 2], [24, 2], [30, 2], [18, 4]],
  M: [[10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5]],
};
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

export interface Decoded { text: string; version: number; ecc: "L" | "M" | "Q" | "H"; mask: number }

function bch(value: number, poly: number, polyBits: number, dataBits: number): number {
  let v = value << (polyBits - 1);
  for (let i = dataBits + polyBits - 2; i >= polyBits - 1; i--) if ((v >>> i) & 1) v ^= poly << (i - (polyBits - 1));
  return (value << (polyBits - 1)) | v;
}

export function decodeQr(grid: boolean[][]): Decoded {
  const size = grid.length;
  if (grid.some((r) => r.length !== size) || (size - 17) % 4) throw new Error("not a QR size");
  const version = (size - 17) / 4;
  if (version < 1 || version > 10) throw new Error(`version ${version} not supported by this decoder`);
  const m = (row: number, col: number) => grid[row][col];

  // Format information, copy 1 (around the top-left finder), most significant bit first.
  const fpos: [number, number][] = [];
  for (let c = 0; c <= 5; c++) fpos.push([8, c]);
  fpos.push([8, 7], [8, 8], [7, 8]);
  for (let r = 5; r >= 0; r--) fpos.push([r, 8]);
  // Copy 2: below the top-right finder and right of the bottom-left one.
  const fpos2: [number, number][] = [];
  for (let r = size - 1; r >= size - 7; r--) fpos2.push([r, 8]);
  for (let c = size - 8; c < size; c++) fpos2.push([8, c]);
  const read = (pos: [number, number][]) => pos.reduce((a, [r, c]) => (a << 1) | (m(r, c) ? 1 : 0), 0);
  const f1 = read(fpos), f2 = read(fpos2);
  if (f1 !== f2) throw new Error("format copies differ");
  const fdata = f1 ^ 0x5412;
  if ((bch(fdata >>> 10, 0b10100110111, 11, 5) ^ fdata) !== 0) throw new Error("format BCH check failed");
  const ecc = (["M", "L", "H", "Q"] as const)[fdata >>> 13];
  const mask = (fdata >>> 10) & 7;
  if (!m(size - 8, 8)) throw new Error("no dark module");

  // Which modules are function patterns.
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) if (r >= 0 && c >= 0 && r < size && c < size) fn[r][c] = true;
  };
  mark(0, 0, 9, 9); mark(0, size - 8, 9, 8); mark(size - 8, 0, 8, 9);
  mark(6, 0, 1, size); mark(0, 6, size, 1);
  const al = ALIGN[version - 1];
  const lastA = al.length - 1;
  al.forEach((r, i) => al.forEach((c, j) => {
    if (!((i === 0 && j === 0) || (i === 0 && j === lastA) || (i === lastA && j === 0))) mark(r - 2, c - 2, 5, 5);
  }));
  if (version >= 7) {
    mark(0, size - 11, 6, 3); mark(size - 11, 0, 3, 6);
    // Version information: bit i at (row floor(i/3), col size-11+i%3), and transposed.
    let v1 = 0, v2 = 0;
    for (let i = 17; i >= 0; i--) {
      v1 = (v1 << 1) | (m(Math.floor(i / 3), size - 11 + (i % 3)) ? 1 : 0);
      v2 = (v2 << 1) | (m(size - 11 + (i % 3), Math.floor(i / 3)) ? 1 : 0);
    }
    if (v1 !== v2 || v1 >>> 12 !== version || bch(version, 0b1111100100101, 13, 6) !== v1) throw new Error("version information wrong");
  }
  // Timing patterns.
  for (let i = 8; i < size - 8; i++) if (m(6, i) !== (i % 2 === 0) || m(i, 6) !== (i % 2 === 0)) throw new Error("timing pattern wrong");

  const masked = (r: number, c: number): boolean => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  // Read the bit stream: column pairs from the right, alternating up and down, skipping column 6.
  const bits: number[] = [];
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let k = 0; k < size; k++) {
      const r = up ? size - 1 - k : k;
      for (const c of [col, col - 1]) if (!fn[r][c]) bits.push(m(r, c) !== masked(r, c) ? 1 : 0);
    }
    up = !up;
  }
  const total = TOTAL[version - 1];
  const bytes: number[] = [];
  for (let i = 0; i < total; i++) bytes.push(bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));

  if (ecc !== "L" && ecc !== "M") throw new Error(`level ${ecc} not supported by this decoder`);
  const [ecLen, nBlocks] = TABLE[ecc][version - 1];
  const dataTotal = total - ecLen * nBlocks;
  const shortLen = Math.floor(dataTotal / nBlocks), longs = dataTotal % nBlocks;
  const blocks: number[][] = Array.from({ length: nBlocks }, () => []);
  let k = 0;
  for (let i = 0; i < shortLen + 1; i++) for (let b = 0; b < nBlocks; b++) {
    const len = shortLen + (b >= nBlocks - longs ? 1 : 0);
    if (i < len) blocks[b].push(bytes[k++]);
  }
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < nBlocks; b++) blocks[b].push(bytes[k++]);

  // GF(256) syndromes: the block, as a polynomial, must vanish at α^0 … α^(ecLen−1).
  const exp: number[] = [], log: number[] = [];
  for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  const gmul = (a: number, b: number) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
  for (const blk of blocks) {
    for (let j = 0; j < ecLen; j++) {
      let s = 0;
      for (const c of blk) s = gmul(s, exp[j]) ^ c;
      if (s !== 0) throw new Error("Reed–Solomon syndrome isn't zero");
    }
  }

  // Parse the data: byte-mode segments up to the terminator.
  const data = blocks.flatMap((b) => b.slice(0, b.length - ecLen));
  const dbits = data.flatMap((b) => Array.from({ length: 8 }, (_, i) => (b >>> (7 - i)) & 1));
  let at = 0;
  const take = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | (dbits[at++] ?? 0); return v; };
  const out: number[] = [];
  while (at + 4 <= dbits.length) {
    const mode = take(4);
    if (mode === 0) break;
    if (mode !== 0b0100) throw new Error(`mode ${mode.toString(2)} not supported by this decoder`);
    const n = take(version < 10 ? 8 : 16);
    for (let i = 0; i < n; i++) out.push(take(8));
  }
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(out)), version, ecc, mask };
}
