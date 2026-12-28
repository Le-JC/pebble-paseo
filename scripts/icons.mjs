// Draws the app icons without any image library.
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

// Store icons, in the classic Pebble style: flat colour, white shape, thick black outline, cut corners.
// Polygons on a 16 x 16 grid, drawn in order. 80 and 144 are both multiples of 16, so straight edges on
// whole numbers stay sharp at both sizes; every other edge is at 45 degrees.
const black = [0, 0, 0];
const white = [255, 255, 255];
const violet = [170, 150, 255];
const shapes = [
  [black, [[3.4, 2], [12.6, 2], [14, 3.4], [14, 9.6], [12.6, 11], [8, 11], [4.4, 14.6], [4, 14.6], [4, 11], [3.4, 11], [2, 9.6], [2, 3.4]]],
  [white, [[3.8, 3], [12.2, 3], [13, 3.8], [13, 9.2], [12.2, 10], [7.6, 10], [5, 12.6], [5, 10], [3.8, 10], [3, 9.2], [3, 3.8]]],
  [black, [[4.3, 4], [5.7, 4], [8.2, 6.5], [5.7, 9], [4.3, 9], [6.8, 6.5]]], // >
  [black, [[9, 8], [12, 8], [12, 9], [9, 9]]], // _
];
const inPolygon = (points, x, y) => points.reduce((inside, [ax, ay], i) => {
  const [bx, by] = points[(i || points.length) - 1];
  return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !inside : inside;
}, false);
const colourAt = (x, y) => shapes.reduce((colour, [fill, points]) => (inPolygon(points, x, y) ? fill : colour), violet);

for (const [name, size] of [["icon-small", 80], ["icon-large", 144]]) {
  const n = 10; // samples per pixel side, for smooth edges
  writeFileSync(`store/${name}.png`, png(size, (x, y) => {
    const sum = [0, 0, 0];
    for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) {
      colourAt(((x + (i + 0.5) / n) * 16) / size, ((y + (j + 0.5) / n) * 16) / size).forEach((c, k) => { sum[k] += c; });
    }
    return [...sum.map((c) => Math.round(c / (n * n))), 255];
  }));
}
