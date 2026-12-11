// Genera los iconos (billetera coral sobre degradado navy, con tarjeta) como PNG RGB con node:zlib, sin dependencias.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const SUBSAMPLES = 4;

const mix = (a, b, t) => a.map((v, i) => v + ((b[i] ?? 0) - v) * t);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// El color de una capa es un array RGB o una funcion (px, py) => [r, g, b] evaluada en el centro del pixel.
const BG_TOP = [0x1b, 0x29, 0x56];
const BG_BOTTOM = [0x14, 0x0f, 0x2d];
const CORAL = [0xff, 0x75, 0x6b];
const PEACH = [0xff, 0xb0, 0x7b];
const CARD = [0xff, 0xff, 0xff];
const BG = (_px, py) => mix(BG_TOP, BG_BOTTOM, clamp01(py));
const WALLET = (px, py) =>
  mix(CORAL, PEACH, clamp01((px - 0.21 + (py - 0.32)) / (0.79 - 0.21 + (0.74 - 0.32))));

// Capas en orden de dibujo; coordenadas relativas al lado S.
// radii = [sup-izq, sup-der, inf-der, inf-izq].
const LAYERS = [
  { color: CARD, shape: 'rect', x0: 0.24, x1: 0.68, y0: 0.23, y1: 0.43, radii: [0.035, 0.035, 0.035, 0.035] },
  { color: WALLET, shape: 'rect', x0: 0.21, x1: 0.79, y0: 0.32, y1: 0.74, radii: [0.08, 0.08, 0.08, 0.08] },
  { color: BG, shape: 'rect', x0: 0.6, x1: 0.79, y0: 0.45, y1: 0.61, radii: [0.08, 0, 0, 0.08] },
  { color: WALLET, shape: 'circle', cx: 0.675, cy: 0.53, r: 0.035 },
];

// true si el punto (px, py) cae dentro del rectangulo redondeado.
function insideRoundedRect(px, py, { x0, x1, y0, y1, radii }) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const [tl = 0, tr = 0, br = 0, bl = 0] = radii;
  const left = px < (x0 + x1) / 2;
  const top = py < (y0 + y1) / 2;
  const r = top ? (left ? tl : tr) : left ? bl : br;
  if (r === 0) return true;
  const cx = left ? x0 + r : x1 - r;
  const cy = top ? y0 + r : y1 - r;
  const inCornerZone = (left ? px < cx : px > cx) && (top ? py < cy : py > cy);
  if (!inCornerZone) return true;
  return Math.hypot(px - cx, py - cy) <= r;
}

function insideCircle(px, py, { cx, cy, r }) {
  return Math.hypot(px - cx, py - cy) <= r;
}

// Cobertura (0..1) del pixel (x, y) por supermuestreo; size = lado del icono en px.
function coverage(inside, x, y, size) {
  let hits = 0;
  for (let j = 0; j < SUBSAMPLES; j++) {
    for (let i = 0; i < SUBSAMPLES; i++) {
      const px = (x + (i + 0.5) / SUBSAMPLES) / size;
      const py = (y + (j + 0.5) / SUBSAMPLES) / size;
      if (inside(px, py)) hits++;
    }
  }
  return hits / (SUBSAMPLES * SUBSAMPLES);
}

function roundedRectCoverage(layer, x, y, size) {
  return coverage((px, py) => insideRoundedRect(px, py, layer), x, y, size);
}

function circleCoverage(layer, x, y, size) {
  return coverage((px, py) => insideCircle(px, py, layer), x, y, size);
}

// Mezcla src sobre dst con alpha = cobertura.
function blend(dst, src, alpha) {
  return dst.map((d, i) => d * (1 - alpha) + (src[i] ?? 0) * alpha);
}

function resolveColor(color, px, py) {
  return typeof color === 'function' ? color(px, py) : color;
}

function pixelColor(x, y, size) {
  const px = (x + 0.5) / size;
  const py = (y + 0.5) / size;
  let color = resolveColor(BG, px, py);
  for (const layer of LAYERS) {
    const alpha =
      layer.shape === 'circle'
        ? circleCoverage(layer, x, y, size)
        : roundedRectCoverage(layer, x, y, size);
    if (alpha > 0) color = blend(color, resolveColor(layer.color, px, py), alpha);
  }
  return color;
}

function iconPng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB, sin transparencia
  const stride = 1 + size * 3;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r = 0, g = 0, b = 0] = pixelColor(x, y, size);
      const o = y * stride + 1 + x * 3;
      raw[o] = Math.round(r);
      raw[o + 1] = Math.round(g);
      raw[o + 2] = Math.round(b);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const FILES = [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['icon-maskable-512.png', 512],
  ['apple-touch-icon.png', 180],
];

mkdirSync(OUT, { recursive: true });
for (const [name, size] of FILES) {
  writeFileSync(join(OUT, name), iconPng(size));
}
