import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeQr, qrCapacity, qrToSvgPath, qrToTerminal, type QrEcc } from "../src/shared/qr.ts";
import { decodeQr } from "./fixtures/qr-decode.ts";

const rows = (grid: boolean[][]) => grid.map((r) => r.map((b) => (b ? "1" : "0")).join(""));

test("QR: matches another encoder module for module (every mask, versions 4, 8 and 10, L and M)", () => {
  // Made with the Python `qrcode` package (byte mode, the same version and mask, no border).
  const vectors: { text: string; ecc: QrEcc; mask: number; version: number; rows: string[] }[] =
    JSON.parse(readFileSync(new URL("./fixtures/qr-vectors.json", import.meta.url), "utf8"));
  assert.ok(vectors.length >= 12);
  for (const v of vectors) {
    const grid = encodeQr(v.text, { ecc: v.ecc, mask: v.mask });
    assert.equal(grid.length, 17 + 4 * v.version, `version ${v.version}`);
    assert.deepEqual(rows(grid), v.rows, `${v.ecc}, mask ${v.mask}, version ${v.version}`);
  }
});

test("QR: an enrollment link decodes back to itself", () => {
  const link = "https://llacer.northwind.example/enroll#Zm9yIE1heWEgT3J0aXogb25seQ";
  const d = decodeQr(encodeQr(link));
  assert.equal(d.text, link);
  assert.equal(d.ecc, "M");
  assert.equal(d.version, 5);
});

test("QR: round trips at every length up to the largest version, the smallest version each time", () => {
  for (const ecc of ["L", "M"] as const) {
    let lastVersion = 1;
    for (let n = 0; n <= qrCapacity(ecc); n++) {
      const text = "https://pine-lake.example/enroll#" .concat("abcdefghijklmnopqrstuvwxyz0123456789-_".repeat(8)).slice(0, n);
      const d = decodeQr(encodeQr(text, { ecc }));
      assert.equal(d.text, text, `${ecc}, ${n} bytes`);
      assert.equal(d.ecc, ecc);
      assert.ok(d.version >= lastVersion, "a longer text never gets a smaller code");
      if (d.version > 1) assert.ok(n > qrCapacity(ecc, d.version - 1), `${n} bytes would fit version ${d.version - 1}`);
      lastVersion = d.version;
    }
    assert.equal(lastVersion, 10);
  }
  assert.equal(qrCapacity("M"), 213);
  assert.equal(qrCapacity("L"), 271);
  assert.throws(() => encodeQr("x".repeat(214)), /Too long/);
});

test("QR: UTF-8 text and every mask decode", () => {
  const text = "https://aldo.example/enroll#tok?name=Theo’s phone ✓";
  for (let mask = 0; mask < 8; mask++) assert.equal(decodeQr(encodeQr(text, { mask })).text, text);
  assert.equal(decodeQr(encodeQr(text, { ecc: "L", mask: 3 })).mask, 3);
});

test("QR: the terminal drawing has two rows per line, a quiet zone, and decodes back", () => {
  const link = "https://brain.priya-raman.example:8443/enroll#c2Vjb25kLWJyYWluLWxpbms";
  const grid = encodeQr(link);
  const lines = qrToTerminal(grid).split("\n");
  const size = grid.length + 8;
  assert.equal(lines.length, Math.ceil(size / 2));
  // Read it back: strip the colors, then each character is a top and a bottom module.
  const text = lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
  assert.ok(text.every((l) => [...l].length === size));
  assert.ok(lines.every((l) => l.startsWith("\x1b[38;5;16;48;5;231m") && l.endsWith("\x1b[0m")), "black on white whatever the theme");
  const read: boolean[][] = [];
  for (const l of text) {
    const chars = [...l];
    read.push(chars.map((c) => c === "█" || c === "▀"));
    read.push(chars.map((c) => c === "█" || c === "▄"));
  }
  assert.ok(read.slice(0, 4).every((r) => r.every((b) => !b)), "quiet zone on top");
  const inner = read.slice(4, 4 + grid.length).map((r) => r.slice(4, 4 + grid.length));
  assert.deepEqual(inner, grid);
  assert.equal(decodeQr(inner).text, link);
});

test("QR: the SVG path draws exactly the dark modules", () => {
  const grid = encodeQr("https://june.example/enroll#abc");
  const drawn = grid.map((r) => r.map(() => false));
  for (const [, x, y, w] of qrToSvgPath(grid).matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    for (let i = 0; i < Number(w); i++) drawn[Number(y) - 4][Number(x) - 4 + i] = true;
  }
  assert.deepEqual(drawn, grid);
});
