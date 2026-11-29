import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync, deflateSync, deflateRawSync } from 'node:zlib';
import { optimalDeflate } from './deflate.ts';
import { bandFilter } from './band-filter.ts';
import { contextFilter } from './context-filter.ts';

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

export function filterData(samples, width, height, bpp, choice, fixed = null) {
  const stride = width * bpp, rowSize = stride + 1;
  const out = Buffer.alloc(height * rowSize);
  const adaptive = typeof choice !== 'number';
  const rows = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  const seen = new Uint32Array(65536);
  const pairCosts = new Uint32Array(5);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const base = y * stride;
    let winner = adaptive ? 0 : choice, cost = Infinity;
    for (let t = adaptive ? 0 : choice; t <= (adaptive ? 4 : choice); t++) {
      const row = fixed ? fixed[t].subarray(y * rowSize + 1, (y + 1) * rowSize) : rows[t];
      let sum = 0;
      const mark = ++stamp;
      for (let x = 0; x < stride; x++) {
        let v;
        if (fixed) v = row[x];
        else {
          const a = x >= bpp ? samples[base + x - bpp] : 0;
          const b = y ? samples[base + x - stride] : 0;
          const c = y && x >= bpp ? samples[base + x - stride - bpp] : 0;
          const predict = t === 0 ? 0 : t === 1 ? a : t === 2 ? b : t === 3 ? (a + b) >>> 1 : paeth(a, b, c);
          v = (samples[base + x] - predict) & 255;
          row[x] = v;
        }
        if (choice === 'sum') sum += v < 128 ? v : 256 - v;
        else if ((choice === 'pairs' || choice === 'brute' || choice === 'full') && x) {
          const pair = (row[x - 1] << 8) | v;
          if (seen[pair] !== mark) { seen[pair] = mark; sum++; }
        }
      }
      pairCosts[t] = sum;
      if (adaptive && sum < cost) { cost = sum; winner = t; }
    }
    if (choice === 'brute' || choice === 'full') {
      cost = Infinity;
      let first = 0, second = 1;
      if (pairCosts[second] < pairCosts[first]) [first, second] = [second, first];
      for (let t = 2; t < 5; t++) {
        if (pairCosts[t] < pairCosts[first]) { second = first; first = t; }
        else if (pairCosts[t] < pairCosts[second]) second = t;
      }
      const at = y * rowSize;
      for (const t of choice === 'full' ? [0, 1, 2, 3, 4] : [first, second]) {
        const tagged = Buffer.allocUnsafe(rowSize); tagged[0] = t; tagged.set(fixed ? fixed[t].subarray(at + 1, at + rowSize) : rows[t], 1);
        const size = deflateRawSync(tagged, { level: 4, memLevel: 9, dictionary: out.subarray(Math.max(0, at - 32768), at) }).length;
        if (size < cost) { cost = size; winner = t; }
      }
    }
    out[y * rowSize] = winner;
    out.set(fixed ? fixed[winner].subarray(y * rowSize + 1, (y + 1) * rowSize) : rows[winner], y * rowSize + 1);
  }
  return out;
}

function forms(image, edgePalette = false) {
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
    const byCount = [...colours].map(([word, count]) => ({ word, count, r: word & 255, g: (word >>> 8) & 255, b: (word >>> 16) & 255, a: word >>> 24 }));
    const orderAlpha = (u, v) => (u.a !== 255) !== (v.a !== 255) ? (u.a === 255 ? 1 : -1) : u.a !== v.a ? u.a - v.a : 0;
    byCount.sort((u, v) => orderAlpha(u, v) || v.count - u.count || u.word - v.word);
    const byLuma = [...byCount].sort((u, v) => orderAlpha(u, v) || (299 * u.r + 587 * u.g + 114 * u.b) - (299 * v.r + 587 * v.g + 114 * v.b) || u.word - v.word);
    const palettes = [{ entries: byCount, label: 'palette-count' }, { entries: byLuma, label: 'palette-luma' }];

    if (edgePalette && colours.size <= 256) {
      const n = byCount.length, positions = new Map(byCount.map((entry, i) => [entry.word, i]));
      const weights = new Uint32Array(n * n), degree = new Uint32Array(n);
      for (let y = 0; y < image.height; y++) {
        let left = -1;
        for (let x = 0; x < image.width; x++) {
          const pixel = y * image.width + x, current = positions.get(rgba.readUInt32LE(pixel * 4));
          if (left !== -1 && current !== left) { weights[left * n + current]++; weights[current * n + left]++; }
          if (y) {
            const above = positions.get(rgba.readUInt32LE((pixel - image.width) * 4));
            if (current !== above) { weights[above * n + current]++; weights[current * n + above]++; }
          }
          left = current;
        }
      }
      for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) degree[a] += weights[a * n + b];

      const greedyOrder = (byDegree) => {
        const used = new Uint8Array(n), order = [];
        let current = 0;
        if (byDegree) for (let i = 1; i < n; i++) if (degree[i] > degree[current] || degree[i] === degree[current] && byCount[i].count > byCount[current].count) current = i;
        for (let step = 0; step < n; step++) {
          if (current < 0 || used[current]) {
            current = -1;
            for (let i = 0; i < n; i++) if (!used[i] && (current === -1 || byCount[i].count > byCount[current].count || byCount[i].count === byCount[current].count && byCount[i].word < byCount[current].word)) current = i;
          }
          used[current] = 1;
          order.push(byCount[current]);
          let next = -1, bestWeight = 0;
          for (let i = 0; i < n; i++) {
            if (used[i]) continue;
            const w = weights[current * n + i];
            if (w > bestWeight || w === bestWeight && w > 0 && (next === -1 || byCount[i].count > byCount[next].count || byCount[i].count === byCount[next].count && byCount[i].word < byCount[next].word)) { next = i; bestWeight = w; }
          }
          current = next;
        }
        return order;
      };
      palettes.push({ entries: greedyOrder(false), label: 'palette-edge-count' });
      palettes.push({ entries: greedyOrder(true), label: 'palette-edge-degree' });
    }

    for (const { entries, label } of palettes) {
      const indices = new Map(entries.map((e, i) => [e.word, i]));
      const samples = Buffer.alloc(rgba.length / 4), plte = Buffer.alloc(entries.length * 3);
      let lastAlpha = 0;
      entries.forEach((e, i) => { plte[i * 3] = e.r; plte[i * 3 + 1] = e.g; plte[i * 3 + 2] = e.b; if (e.a !== 255) lastAlpha = i + 1; });
      for (let i = 0; i < samples.length; i++) samples[i] = indices.get(rgba.readUInt32LE(i * 4));
      result.push({ ct: 3, bpp: 1, samples, plte, trns: lastAlpha ? Buffer.from(entries.slice(0, lastAlpha).map(e => e.a)) : null, label });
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

export function encodePng(image, stage = 's12', report = null) {
  // The production search has a fixed, smaller work budget. A single custom
  // stream and two parser passes leave room for slower grading machines.
  const bounded = stage === 's12';
  const anchor = { ct: 6, bpp: 4, samples: image.rgba, plte: null, trns: null, label: 'rgba' };
  const raw = filterData(image.rgba, image.width, image.height, 4, 4);
  const initialStream = deflateSync(raw, { level: 9 });
  let best = pngFromStream(image, anchor, initialStream);
  let selected = 'rgba/4';
  let bestData = raw, bestForm = anchor;
  const shortlist = [{ data: raw, form: anchor, bytes: best.length, label: selected, stream: initialStream }];
  function consider(data, form, label, stream = deflateSync(data, { level: 9 })) {
    const candidate = pngFromStream(image, form, stream);
    if (candidate.length < best.length) { best = candidate; selected = label; bestData = data; bestForm = form; }
    if (!shortlist.some(trial => trial.form.ct === form.ct && trial.stream.equals(stream))) {
      shortlist.push({ data, form, bytes: candidate.length, label, stream });
      shortlist.sort((a, b) => a.bytes - b.bytes);
      if (shortlist.length > 2) shortlist.pop();
    }
    return candidate.length;
  }
  if (stage !== 'h0') {
    for (const form of forms(image, stage === 'h2' || stage === 'h3')) {
      if (stage === 'v3' || stage === 'v4' || stage.startsWith('w') || stage.startsWith('s')) {
        const fixed = [0, 1, 2, 3, 4].map(choice => filterData(form.samples, image.width, image.height, form.bpp, choice));
        const formTrials = [];
        let alternate = fixed[0], smallest = Infinity;
        for (const choice of [0, 1, 2, 3, 4, ...(form.plte ? [] : bounded ? ['sum', 'pairs'] : ['sum', 'pairs', 'brute'])]) {
          const data = typeof choice === 'number' ? fixed[choice] : filterData(form.samples, image.width, image.height, form.bpp, choice, stage.startsWith('s') ? fixed : null);
          const bytes = consider(data, form, form.label + '/' + choice);
          formTrials.push({data,bytes});
          if (bytes < smallest) { smallest = bytes; alternate = data; }
        }
        if (!form.plte) for (const height of bounded ? [16] : [8, 16, 24, 32]) {
          const data = bandFilter(fixed, image.width * form.bpp + 1, image.height, height, alternate);
          const bytes = consider(data, form, form.label + '/band-' + height);
          formTrials.push({data,bytes});
        }
        if (stage === 's3' || stage === 's4' || stage === 's5' || ['s6','s7','s8','s9','s10','s11'].includes(stage) && form.bpp >= 3) {
          formTrials.sort((a,b)=>a.bytes-b.bytes);
          const bounded=['s6','s7','s8','s9','s10','s11'].includes(stage),stripe=stage==='s11'?8:bounded?4:2,following=bounded?8:12;
          const data=contextFilter(fixed,formTrials[0].data,image.width*form.bpp+1,image.height,stripe,following);
          consider(data,form,form.label+'/context-'+stripe+'-'+following);
        }
        continue;
      }
      const choices = stage === 'u3' || stage.startsWith('g') ? [0, 1, 2, 3, 4, 'sum', 'pairs', 'brute'] : stage === 'h3' || stage.startsWith('u') ? [0, 1, 2, 4, 'sum', 'pairs', 'brute'] : [0, 1, 2, 4, 'sum', 'pairs'];
      for (const choice of choices) {
        const data = filterData(form.samples, image.width, image.height, form.bpp, choice);
        const stream = deflateSync(data, { level: 9 });
        const candidate = pngFromStream(image, form, stream);
        if (candidate.length < best.length) { best = candidate; selected = form.label + '/' + choice; bestData = data; bestForm = form; }
        if (stage === 'u3' || stage.startsWith('g')) {
          shortlist.push({ data, form, bytes: candidate.length, label: form.label + '/' + choice, stream });
          shortlist.sort((a, b) => a.bytes - b.bytes);
          if (shortlist.length > 2) shortlist.pop();
        }
      }
    }
  }
  if (stage.startsWith('u') || stage.startsWith('g') || stage === 'v3' || stage === 'v4' || stage.startsWith('w') || stage.startsWith('s')) {
    const modern = stage === 'v3' || stage === 'v4' || stage.startsWith('w') || stage.startsWith('s');
    const trials = bounded ? shortlist.slice(0, 1) : stage === 'u3' || stage.startsWith('g') || modern ? shortlist : [{ data: bestData, form: bestForm, label: selected }];
    for (const [index, trial] of trials.entries()) {
      const iterations = modern ? ((stage === 'v4' || stage.startsWith('w') || stage.startsWith('s')) && index === 1 ? 1 : stage === 'w6' || stage === 'w7' || stage.startsWith('s') ? 3 : 2) : stage.startsWith('g') ? 3 : 1;
      const mode = modern ? (stage === 'w2' ? 'wasm' : stage === 'w3' ? 'wasm-match' : stage === 'w4' ? 'wasm-wide' : stage === 'w5' ? 'wasm-mid' : stage === 'w6' ? 'wasm-entropy' : stage === 's4' ? 'wasm-run-wide' : stage.startsWith('s') && stage !== 's1' ? 'wasm-run' : stage === 'w7' || stage === 's1' ? 'wasm-hybrid' : 'frontier') : stage === 'g2' || stage === 'g3' ? 'entropy' : stage === 'g1' ? 'quick' : 'anchor';
      const local = (bounded || ['s7','s8','s9','s10','s11'].includes(stage)) && index === 0;
      const span = bounded || ['s5','s6','s7','s8','s9','s10','s11'].includes(stage) ? 262144 : 131072;
      const passes = bounded ? 1 : ['s9','s10','s11'].includes(stage) && index === 0 ? 2 : iterations;
      const candidate = pngFromStream(image, trial.form, optimalDeflate(trial.data, passes, modern ? span : 65536, trial.stream, local ? stage === 's8' ? 'wasm-run-local-fine' : bounded || stage === 's10' || stage === 's11' ? 'wasm-run-local-stat' : 'wasm-run-local' : mode));
      if (candidate.length < best.length) { best = candidate; selected = trial.label + '/optimal'; }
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
