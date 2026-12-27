// Draws the app icons (a speech bubble with three dots) without any image library.
import { deflateSync, crc32 } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

function png(size, pixel) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = [];
  for (let y = 0; y < size; y += 1) {
    rows.push(0);
    for (let x = 0; x < size; x += 1) rows.push(...pixel(x, y));
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Shapes in a 0..1 square.
const inRoundRect = (x, y, l, t, r, b, c) => {
  const dx = Math.max(l + c - x, x - (r - c), 0);
  const dy = Math.max(t + c - y, y - (b - c), 0);
  return x >= l && x <= r && y >= t && y <= b && dx * dx + dy * dy <= c * c;
};
const inTail = (x, y) => y >= 0.7 && y <= 0.92 && x >= 0.24 && x <= 0.24 + (0.92 - y) * 1.05;
const inBubble = (x, y) => inRoundRect(x, y, 0.08, 0.12, 0.92, 0.74, 0.17) || inTail(x, y);
const inDots = (x, y) => [0.3, 0.5, 0.7].some((cx) => Math.hypot(x - cx, y - 0.43) <= 0.062);

function coverage(size, x, y, inside, n = 6) {
  let hits = 0;
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) hits += inside((x + (i + 0.5) / n) / size, (y + (j + 0.5) / n) / size) ? 1 : 0;
  return hits / (n * n);
}

mkdirSync("resources/images", { recursive: true });
mkdirSync("store", { recursive: true });

// Watch menu: pure black on transparent, no grey pixels.
writeFileSync("resources/images/menu_icon.png", png(25, (x, y) => {
  const on = coverage(25, x, y, (u, v) => inBubble(u, v) && !inDots(u, v)) >= 0.5;
  return [0, 0, 0, on ? 255 : 0];
}));

// Store icons: white bubble on cobalt blue.
const blue = [0, 85, 170];
for (const [name, size] of [["icon-small", 80], ["icon-large", 144]]) {
  const zoom = (f) => (u, v) => f((u - 0.5) / 0.68 + 0.5, (v - 0.5) / 0.68 + 0.5);
  writeFileSync(`store/${name}.png`, png(size, (x, y) => {
    const white = coverage(size, x, y, zoom((u, v) => inBubble(u, v) && !inDots(u, v)));
    return [...blue.map((c) => Math.round(c + (255 - c) * white)), 255];
  }));
}
