import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync, deflateSync, deflateRawSync } from 'node:zlib';
import { optimalZlib } from './deflate.mjs';

// All tables are derived at startup. No image-dependent answers are stored.
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n >>> 0;
});

function crc(bytes) {
  let v = 0xffffffff;
  for (const b of bytes) v = crcTable[(v ^ b) & 255] ^ (v >>> 8);
  return (v ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc(out.subarray(4, out.length - 4)), out.length - 4);
  return out;
}

export function paeth(a, b, c) {
  const ab = Math.abs(b - c), aa = Math.abs(a - c), ac = Math.abs(a + b - 2 * c);
  return ab <= aa && ab <= ac ? a : aa <= ac ? b : c;
}

export function decodePng(input) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(signature)) throw Error('Invalid PNG signature');
  let width = 0, height = 0, ct = -1, palette = null, alpha = null, ended = false;
  const parts = [];
  for (let at = 8; at < bytes.length;) {
    if (ended || at + 12 > bytes.length) throw Error('Truncated PNG or trailing data');
    const n = bytes.readUInt32BE(at), type = bytes.toString('ascii', at + 4, at + 8);
    if (n > bytes.length - at - 12) throw Error('Truncated PNG chunk');
    const data = bytes.subarray(at + 8, at + 8 + n);
    if (crc(bytes.subarray(at + 4, at + 8 + n)) !== bytes.readUInt32BE(at + 8 + n)) throw Error('PNG CRC mismatch');
    if (at === 8 && type !== 'IHDR') throw Error('Missing PNG header');
    if (type === 'IHDR') {
      if (width || n !== 13) throw Error('Invalid PNG header');
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); ct = data[9];
      if (!width || !height || data[8] !== 8 || !channels[ct] || data[10] || data[11] || data[12]) throw Error('Unsupported PNG format');
      if (width * height > 16777216) throw Error('PNG exceeds pixel limit');
    } else if (type === 'PLTE') {
      if (palette || ct !== 3 || !n || n % 3 || n > 768 || parts.length) throw Error('Invalid palette');
      palette = data;
    } else if (type === 'tRNS') {
      if (alpha || parts.length || ct === 4 || ct === 6) throw Error('Invalid transparency');
      if ((ct === 3 && (!palette || n > palette.length / 3)) || (ct === 0 && n !== 2) || (ct === 2 && n !== 6)) throw Error('Invalid transparency size');
      alpha = data;
    } else if (type === 'IDAT') parts.push(data);
    else if (type === 'IEND') {
      if (n) throw Error('Invalid PNG end');
      ended = true;
    } else throw Error('Unsupported PNG chunk');
    at += n + 12;
  }
  if (!ended || !parts.length || (ct === 3 && !palette)) throw Error('Incomplete PNG');
  const bpp = channels[ct], stride = width * bpp, expected = height * (stride + 1);
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: expected + 1 });
  if (raw.length !== expected) throw Error('Wrong inflated PNG length');
  const samples = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const start = y * stride, from = y * (stride + 1), t = raw[from];
    if (t > 4) throw Error('Invalid PNG filter');
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? samples[start + x - bpp] : 0;
      const b = y ? samples[start + x - stride] : 0;
      const c = y && x >= bpp ? samples[start + x - stride - bpp] : 0;
      const p = t === 0 ? 0 : t === 1 ? a : t === 2 ? b : t === 3 ? (a + b) >>> 1 : paeth(a, b, c);
      samples[start + x] = raw[from + 1 + x] + p;
    }
  }
  if (ct === 6) return { width, height, rgba: samples };
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, s = 0; i < rgba.length; i += 4, s += bpp) {
    if (ct === 6) { rgba.set(samples.subarray(s, s + 4), i); continue; }
    if (ct === 3) {
      const v = samples[s];
      if (v * 3 >= palette.length) throw Error('Invalid palette index');
      rgba[i] = palette[v * 3]; rgba[i + 1] = palette[v * 3 + 1]; rgba[i + 2] = palette[v * 3 + 2];
      rgba[i + 3] = alpha && v < alpha.length ? alpha[v] : 255;
    } else if (ct === 0 || ct === 4) {
      rgba[i] = rgba[i + 1] = rgba[i + 2] = samples[s];
      rgba[i + 3] = ct === 4 ? samples[s + 1] : alpha && samples[s] === alpha.readUInt16BE(0) ? 0 : 255;
    } else {
      rgba[i] = samples[s]; rgba[i + 1] = samples[s + 1]; rgba[i + 2] = samples[s + 2];
      rgba[i + 3] = alpha && samples[s] === alpha.readUInt16BE(0) && samples[s + 1] === alpha.readUInt16BE(2) && samples[s + 2] === alpha.readUInt16BE(4) ? 0 : 255;
    }
  }
  return { width, height, rgba };
}

export function filterData(samples, width, height, bpp, choice) {
  const stride = width * bpp, rowSize = stride + 1;
  const out = Buffer.alloc(height * rowSize);
  const adaptive = typeof choice !== 'number';
  const rows = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const base = y * stride;
    let winner = adaptive ? 0 : choice, cost = Infinity;
    for (let t = adaptive ? 0 : choice; t <= (adaptive ? 4 : choice); t++) {
      const row = rows[t];
      let sum = 0;
      const mark = ++stamp;
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? samples[base + x - bpp] : 0;
        const b = y ? samples[base + x - stride] : 0;
        const c = y && x >= bpp ? samples[base + x - stride - bpp] : 0;
        const predict = t === 0 ? 0 : t === 1 ? a : t === 2 ? b : t === 3 ? (a + b) >>> 1 : paeth(a, b, c);
        const v = (samples[base + x] - predict) & 255;
        row[x] = v;
        if (choice === 'sum') sum += v < 128 ? v : 256 - v;
        else if (choice === 'pairs' && x) {
          const pair = (row[x - 1] << 8) | v;
          if (seen[pair] !== mark) { seen[pair] = mark; sum++; }
        }
      }
      if (choice === 'brute') {
        const tagged = Buffer.allocUnsafe(rowSize); tagged[0] = t; tagged.set(row, 1);
        const at = y * rowSize;
        sum = deflateRawSync(tagged, { level: 4, memLevel: 8, dictionary: out.subarray(Math.max(0, at - 32768), at) }).length;
      }
      if (adaptive && sum < cost) { cost = sum; winner = t; }
    }
    out[y * rowSize] = winner;
    out.set(rows[winner], y * rowSize + 1);
  }
  return out;
}

function duplicatePalette(image, colours) {
  const entries = [...colours].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(e => e[0]);
  const lookup = new Map(entries.map((v, i) => [v, i]));
  const pixels = Buffer.alloc(image.width * image.height), n = entries.length;
  for (let i = 0; i < pixels.length; i++) pixels[i] = lookup.get(image.rgba.readUInt32LE(i * 4));
  const adjacency = new Uint32Array(n * n);
  for (let y = 0; y < image.height; y++) {
    for (let x = 1; x < image.width; x++) {
      const a = pixels[y * image.width + x - 1], b = pixels[y * image.width + x];
      if (a !== b) { adjacency[a * n + b]++; adjacency[b * n + a]++; }
    }
  }
  const edges = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (adjacency[a * n + b]) edges.push({ a, b, weight: adjacency[a * n + b] });
  edges.sort((a, b) => b.weight - a.weight || a.a - b.a || a.b - b.b);
  // PNG explicitly permits duplicate palette colours. Give common colour
  // transitions adjacent indices so the Sub residual is always +1 or -1.
  const slots = Array.from({ length: n }, (_, i) => i), copies = Array.from({ length: n }, (_, i) => [i]);
  for (const e of edges) {
    if (slots.length + 2 > 256) break;
    if (copies[e.a].length >= 12 || copies[e.b].length >= 12) continue;
    copies[e.a].push(slots.length); slots.push(e.a);
    copies[e.b].push(slots.length); slots.push(e.b);
  }
  const deltaCost = Float64Array.from({ length: 256 }, (_, i) => {
    const v = Math.min(i, 256 - i);
    return !v ? 0 : v === 1 ? 1 : 7 + Math.log2(v);
  });
  const samples = Buffer.alloc(pixels.length);
  for (let y = 0; y < image.height; y++) {
    const starts = [], ends = [], runColours = [];
    const base = y * image.width;
    for (let x = 0; x < image.width;) {
      const start = x, c = pixels[base + x++];
      while (x < image.width && pixels[base + x] === c) x++;
      starts.push(start); ends.push(x); runColours.push(c);
    }
    const back = [], costs = [];
    for (let r = 0; r < runColours.length; r++) {
      const current = copies[runColours[r]], previous = r ? copies[runColours[r - 1]] : [0];
      const nextCost = new Float64Array(current.length), links = new Uint8Array(current.length);
      for (let j = 0; j < current.length; j++) {
        let min = Infinity, selected = 0;
        for (let k = 0; k < previous.length; k++) {
          const value = (r ? costs[r - 1][k] : 0) + deltaCost[(current[j] - previous[k]) & 255];
          if (value < min) { min = value; selected = k; }
        }
        nextCost[j] = min; links[j] = selected;
      }
      costs.push(nextCost); back.push(links);
    }
    const last = costs[costs.length - 1];
    let state = 0;
    for (let i = 1; i < last.length; i++) if (last[i] < last[state]) state = i;
    for (let r = runColours.length - 1; r >= 0; r--) {
      samples.fill(copies[runColours[r]][state], base + starts[r], base + ends[r]);
      state = back[r][state];
    }
  }
  const plte = Buffer.alloc(slots.length * 3);
  const alpha = Buffer.alloc(slots.length, 255);
  let lastAlpha = 0;
  slots.forEach((c, i) => {
    const word = entries[c]; plte[i * 3] = word & 255; plte[i * 3 + 1] = (word >>> 8) & 255; plte[i * 3 + 2] = (word >>> 16) & 255;
    alpha[i] = word >>> 24; if (alpha[i] !== 255) lastAlpha = i + 1;
  });
  return { ct: 3, bpp: 1, samples, plte, trns: lastAlpha ? alpha.subarray(0, lastAlpha) : null, label: 'palette-adjacency' };
}

function forms(image, hybrid = false) {
  const { rgba } = image;
  let opaque = true, grey = true, colours = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] !== 255) opaque = false;
    if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) grey = false;
    if (colours) {
      const key = rgba.readUInt32LE(i);
      colours.set(key, (colours.get(key) || 0) + 1);
      if (colours.size > 256) colours = null;
    }
  }
  const result = [];
  if (colours) {
    if (hybrid && colours.size <= 128) result.push(duplicatePalette(image, colours));
    for (const order of ['count', 'luma']) {
      const entries = [...colours].map(([word, count]) => ({ word, count, r: word & 255, g: (word >>> 8) & 255, b: (word >>> 16) & 255, a: word >>> 24 }));
      entries.sort((u, v) => (u.a !== 255) !== (v.a !== 255) ? (u.a === 255 ? 1 : -1) : u.a !== v.a ? u.a - v.a : order === 'count' ? v.count - u.count || u.word - v.word : (299 * u.r + 587 * u.g + 114 * u.b) - (299 * v.r + 587 * v.g + 114 * v.b) || u.word - v.word);
      const indices = new Map(entries.map((e, i) => [e.word, i]));
      const samples = Buffer.alloc(rgba.length / 4), plte = Buffer.alloc(entries.length * 3);
      let lastAlpha = 0;
      entries.forEach((e, i) => { plte[i * 3] = e.r; plte[i * 3 + 1] = e.g; plte[i * 3 + 2] = e.b; if (e.a !== 255) lastAlpha = i + 1; });
      for (let i = 0; i < samples.length; i++) samples[i] = indices.get(rgba.readUInt32LE(i * 4));
      result.push({ ct: 3, bpp: 1, samples, plte, trns: lastAlpha ? Buffer.from(entries.slice(0, lastAlpha).map(e => e.a)) : null, label: 'palette-' + order });
    }
  }
  if (!colours || grey) {
    const ct = grey ? (opaque ? 0 : 4) : (opaque ? 2 : 6), bpp = channels[ct];
    const samples = Buffer.alloc(rgba.length / 4 * bpp);
    for (let i = 0, s = 0; i < rgba.length; i += 4) {
      samples[s++] = rgba[i];
      if (!grey) { samples[s++] = rgba[i + 1]; samples[s++] = rgba[i + 2]; }
      if (!opaque) samples[s++] = rgba[i + 3];
    }
    result.push({ ct, bpp, samples, plte: null, trns: null, label: 'channels-' + ct });
  }
  return result;
}

export function pngFromStream(image, form, compressed) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0); header.writeUInt32BE(image.height, 4);
  header[8] = 8; header[9] = form.ct;
  const parts = [signature, chunk('IHDR', header)];
  if (form.plte) parts.push(chunk('PLTE', form.plte));
  if (form.trns) parts.push(chunk('tRNS', form.trns));
  parts.push(chunk('IDAT', compressed), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

export function encodePng(image, stage = 'h3', report = null) {
  const anchor = { ct: 6, bpp: 4, samples: image.rgba, plte: null, trns: null, label: 'rgba' };
  const raw = filterData(image.rgba, image.width, image.height, 4, 4);
  let best = pngFromStream(image, anchor, deflateSync(raw, { level: 9 }));
  let selected = 'rgba/4';
  let bestForm = anchor, bestRaw = raw;
  if (stage !== 'h0') {
    for (const form of forms(image, stage === 'h3')) {
      const choices = stage === 'h3' ? [0, 1, 2, 4, 'sum', 'pairs', 'brute'] : [0, 1, 2, 4, 'sum', 'pairs'];
      for (const choice of choices) {
        const data = filterData(form.samples, image.width, image.height, form.bpp, choice);
        const candidate = pngFromStream(image, form, deflateSync(data, { level: 9 }));
        if (candidate.length < best.length) { best = candidate; selected = form.label + '/' + choice; bestForm = form; bestRaw = data; }
      }
    }
  }
  if (stage === 'h2' || stage === 'h3') {
    try {
      const stream = optimalZlib(bestRaw, { iterations: stage === 'h3' ? 2 : 1 });
      // Independently verify the experimental bitstream before using it. A
      // malformed stream or a bad match retains the exact native-zlib result.
      const restored = inflateSync(stream, { maxOutputLength: bestRaw.length });
      if (restored.equals(bestRaw)) {
        const improved = pngFromStream(image, bestForm, stream);
        if (improved.length < best.length) { best = improved; selected += '/cost-parse'; }
      }
    } catch {
      // The native PNG is already complete; fixed fallback is deterministic.
    }
  }
  if (report) report({ bytes: best.length, selected });
  return best;
}

export function run(inputDir = '/input', outputDir = '/output') {
  const ids = readdirSync(inputDir, { withFileTypes: true }).filter(e => e.isDirectory() && /^i\d{3}$/.test(e.name)).map(e => e.name).sort();
  if (!ids.length) throw Error('No input instances');
  for (const id of ids) {
    const image = decodePng(readFileSync(join(inputDir, id, 'image.png')));
    const output = encodePng(image);
    const dir = join(outputDir, id);
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    writeFileSync(join(dir, 'image.png'), output, { mode: 0o644 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run(process.argv[2], process.argv[3]);
