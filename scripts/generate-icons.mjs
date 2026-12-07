// Generates the tray icons (three states, four sizes) and the 1024 px source
// image for the application icon. No dependency: PNG encoding with node:zlib.
// Usage: node scripts/generate-icons.mjs   then   npx tauri icon app-icon.png
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Shapes are described in a 0..1 coordinate space and rendered with 4x4 supersampling.
function render(size, layers) {
  const out = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          // Paint layers back to front on this sample.
          let cr = 0, cg = 0, cb = 0, ca = 0;
          for (const layer of layers) {
            if (!layer.hit(u, v)) continue;
            const [lr, lg, lb] = layer.color;
            cr = lr; cg = lg; cb = lb; ca = 1;
          }
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
        }
      }
      const n = ss * ss;
      const i = (y * size + x) * 4;
      out[i] = a ? Math.round(r / a) : 0;
      out[i + 1] = a ? Math.round(g / a) : 0;
      out[i + 2] = a ? Math.round(b / a) : 0;
      out[i + 3] = Math.round((a / n) * 255);
    }
  }
  return encodePng(size, out);
}

const polyline = (points, width, color) => ({
  color,
  hit: (u, v) => points.slice(1).some((p, i) => distToSegment(u, v, points[i], p) <= width / 2),
});

const roundedRect = (inset, radius, color) => ({
  color,
  hit: (u, v) => {
    const min = inset, max = 1 - inset;
    if (u < min || u > max || v < min || v > max) return false;
    const cx = Math.max(min + radius, Math.min(max - radius, u));
    const cy = Math.max(min + radius, Math.min(max - radius, v));
    return Math.hypot(u - cx, v - cy) <= radius;
  },
});

const STATES = {
  up: { color: [46, 160, 90], line: [[0.08, 0.78], [0.36, 0.5], [0.58, 0.64], [0.92, 0.2]] },
  down: { color: [220, 72, 72], line: [[0.08, 0.22], [0.36, 0.5], [0.58, 0.36], [0.92, 0.8]] },
  neutral: { color: [140, 146, 156], line: [[0.08, 0.6], [0.36, 0.42], [0.58, 0.58], [0.92, 0.4]] },
};

const trayDir = join(root, "src-tauri", "icons", "tray");
mkdirSync(trayDir, { recursive: true });
for (const [name, state] of Object.entries(STATES)) {
  for (const size of [16, 20, 24, 32]) {
    // Keep the stroke close to 2 physical pixels at every size.
    const width = Math.max(2.2 / size, 0.12);
    const png = render(size, [polyline(state.line, width, state.color)]);
    writeFileSync(join(trayDir, `${name}-${size}.png`), png);
  }
}

const appIcon = render(1024, [
  roundedRect(0.06, 0.1, [36, 41, 48]),
  polyline([[0.2, 0.7], [0.4, 0.48], [0.56, 0.6], [0.8, 0.3]], 0.075, [46, 160, 90]),
]);
mkdirSync(dirname(join(root, "app-icon.png")), { recursive: true });
writeFileSync(join(root, "app-icon.png"), appIcon);
console.log("Icons written to src-tauri/icons/tray and app-icon.png");
