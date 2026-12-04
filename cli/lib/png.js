// Just enough PNG for store icons, with Node built-ins only: decode (8/16-bit
// and palette/gray at 1–8 bits, not interlaced), the alpha bounding box, a
// box-filter downscale, and encode as 8-bit RGBA.
import { deflateSync, inflateSync } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** { width, height, rgba } or null when the PNG can't be read here (interlaced, not a PNG). */
export function decode(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  let p = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p), name = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (name === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (name === 'PLTE') palette = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    p += 12 + len;
  }
  if (!width || interlace) return null;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels) return null;
  const raw = inflateSync(Buffer.concat(idat));
  const bitsPerPixel = channels * depth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const lines = Buffer.alloc(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    const filter = raw[i++];
    const line = lines.subarray(y * stride, (y + 1) * stride);
    const prev = y ? lines.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0, b = prev ? prev[x] : 0, c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = raw[i++];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[x] = v & 255;
    }
  }
  const sample = (line, x, ch) => {
    if (depth === 8) return line[x * channels + ch];
    if (depth === 16) return line[(x * channels + ch) * 2];
    const bit = (x * channels + ch) * depth;
    return (line[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const scale = depth < 8 && type !== 3 ? 255 / ((1 << depth) - 1) : 1;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const line = lines.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (type === 3) {
        const k = sample(line, x, 0);
        rgba[o] = palette?.[k * 3] ?? 0; rgba[o + 1] = palette?.[k * 3 + 1] ?? 0; rgba[o + 2] = palette?.[k * 3 + 2] ?? 0;
        rgba[o + 3] = trns && k < trns.length ? trns[k] : 255;
      } else if (type === 0 || type === 4) {
        const g = sample(line, x, 0) * scale;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
        rgba[o + 3] = type === 4 ? sample(line, x, 1) : 255;
      } else {
        rgba[o] = sample(line, x, 0); rgba[o + 1] = sample(line, x, 1); rgba[o + 2] = sample(line, x, 2);
        rgba[o + 3] = type === 6 ? sample(line, x, 3) : 255;
      }
    }
  }
  return { width, height, rgba };
}

/** The box around pixels more than faintly visible: { x, y, w, h }, or null when fully transparent. */
export function alphaBox(img, threshold = 8) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (img.rgba[(y * img.width + x) * 4 + 3] > threshold) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** The smallest transparent margin around the art, in pixels of the image. */
export function padding(img) {
  const b = alphaBox(img);
  return b ? Math.min(b.x, b.y, img.width - b.x - b.w, img.height - b.y - b.h) : 0;
}

/** Box-filter downscale of a square region (sx, sy, side) to size × size, premultiplied. Never upscales. */
export function downscale(img, sx, sy, side, size) {
  if (side < size) throw new Error(`only ${side} px of art; that would be an upscale`);
  const out = new Uint8Array(size * size * 4);
  const f = side / size;
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    const ys = sy + dy * f, ye = sy + (dy + 1) * f, xs = sx + dx * f, xe = sx + (dx + 1) * f;
    for (let y = Math.floor(ys); y < Math.ceil(ye); y++) for (let x = Math.floor(xs); x < Math.ceil(xe); x++) {
      const w = (Math.min(x + 1, xe) - Math.max(x, xs)) * (Math.min(y + 1, ye) - Math.max(y, ys));
      if (w <= 0) continue;
      n += w;
      // Outside the source counts as transparent (a crop square may stick out of a non-square box).
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const o = (y * img.width + x) * 4, al = img.rgba[o + 3] / 255;
      r += img.rgba[o] * al * w; g += img.rgba[o + 1] * al * w; b += img.rgba[o + 2] * al * w; a += al * w;
    }
    const o = (dy * size + dx) * 4;
    if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
    out[o + 3] = Math.round((a / n) * 255);
  }
  return { width: size, height: size, rgba: out };
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (name, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(name, 4, 'ascii'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

/** 8-bit RGBA PNG. */
export function encode(img) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0); ihdr.writeUInt32BE(img.height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((img.width * 4 + 1) * img.height);
  for (let y = 0; y < img.height; y++) Buffer.from(img.rgba.buffer, img.rgba.byteOffset + y * img.width * 4, img.width * 4).copy(raw, y * (img.width * 4 + 1) + 1);
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
