import { deflateSync } from 'node:zlib';
import { wasmParse, wasmMatches } from './wasm-parse.ts';

// Original bounded optimal parser and RFC 1951 writer. Tables are generated,
// and matches always refer to the preceding 32 KiB of this input stream.
const lengthBase = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const lengthExtra = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const distanceBase = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const distanceExtra = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const lengthCode = new Uint8Array(259), distanceCode = new Uint8Array(32769);
for (let c = 0; c < 29; c++) for (let n = lengthBase[c]; n <= (c === 28 ? 258 : lengthBase[c + 1] - 1); n++) lengthCode[n] = c;
for (let c = 0; c < 30; c++) for (let n = distanceBase[c]; n <= (c === 29 ? 32768 : distanceBase[c + 1] - 1); n++) distanceCode[n] = c;
const log2 = Uint8Array.from({ length: 259 }, (_, n) => n < 2 ? 0 : Math.floor(Math.log2(n)));

function tree(frequencies, limit) {
  const count = frequencies.length, lengths = new Uint8Array(count), nodes = [];
  for (let s = 0; s < count; s++) if (frequencies[s]) nodes.push({ weight: frequencies[s], symbol: s, left: null, right: null });
  if (!nodes.length) nodes.push({ weight: 1, symbol: 0, left: null, right: null });
  if (nodes.length === 1) { lengths[nodes[0].symbol] = 1; return lengths; }
  const leaves = [...nodes];
  const earlier = (a, b) => a.weight < b.weight || a.weight === b.weight && a.symbol < b.symbol;
  function push(node) {
    let at = nodes.length; nodes.push(node);
    while (at) {
      const parent = (at - 1) >>> 1;
      if (!earlier(node, nodes[parent])) break;
      nodes[at] = nodes[parent]; at = parent;
    }
    nodes[at] = node;
  }
  function take() {
    const first = nodes[0], last = nodes.pop();
    if (nodes.length) {
      let at = 0;
      while (at * 2 + 1 < nodes.length) {
        let next = at * 2 + 1;
        if (next + 1 < nodes.length && earlier(nodes[next + 1], nodes[next])) next++;
        if (!earlier(nodes[next], last)) break;
        nodes[at] = nodes[next]; at = next;
      }
      nodes[at] = last;
    }
    return first;
  }
  nodes.length = 0;
  for (const node of leaves) push(node);
  while (nodes.length > 1) {
    const left = take(), right = take();
    push({ weight: left.weight + right.weight, symbol: Math.min(left.symbol, right.symbol), left, right });
  }
  const bins = new Uint16Array(limit + 1);
  function visit(node, depth) {
    if (node.left) { visit(node.left, depth + 1); visit(node.right, depth + 1); }
    else { if (depth > limit) depth = limit; bins[depth]++; }
  }
  visit(nodes[0], 0);
  // Count occupied leaves at maximum depth. Counting only the number of
  // clamped symbols misprices deeper overflows and can oversubscribe a tree.
  let excess = -(1 << limit);
  for (let bits = 1; bits <= limit; bits++) excess += bins[bits] * (1 << (limit - bits));
  while (excess > 0) {
    let bits = limit - 1;
    while (!bins[bits]) bits--;
    bins[bits]--; bins[bits + 1] += 2; bins[limit]--; excess--;
  }
  leaves.sort((a, b) => a.weight - b.weight || a.symbol - b.symbol);
  let at = 0;
  for (let bits = limit; bits; bits--) for (let n = 0; n < bins[bits]; n++) lengths[leaves[at++].symbol] = bits;
  return lengths;
}

function codes(lengths) {
  const counts = new Uint16Array(16), next = new Uint16Array(16), result = new Uint16Array(lengths.length);
  for (const n of lengths) if (n) counts[n]++;
  for (let n = 1, value = 0; n < 16; n++) { value = (value + counts[n - 1]) << 1; next[n] = value; }
  for (let s = 0; s < lengths.length; s++) {
    let value = next[lengths[s]]++, reverse = 0;
    for (let n = 0; n < lengths[s]; n++) { reverse = (reverse << 1) | (value & 1); value >>>= 1; }
    result[s] = reverse;
  }
  return result;
}

class Bits {
  bytes = [];
  word = 0;
  used = 0;
  put(value, count) {
    this.word |= value << this.used; this.used += count;
    while (this.used >= 8) { this.bytes.push(this.word & 255); this.word >>>= 8; this.used -= 8; }
  }
  finish() { if (this.used) this.bytes.push(this.word & 255); return Buffer.from(this.bytes); }
}

function model(tokens) {
  const literal = new Uint32Array(286), distance = new Uint32Array(30);
  literal[256] = 1;
  for (let i = 0; i < tokens.length; i += 2) {
    const len = tokens[i], dist = tokens[i + 1];
    if (!dist) literal[len]++;
    else { literal[257 + lengthCode[len]]++; distance[distanceCode[dist]]++; }
  }
  if (!distance.some(v => v)) distance[0] = 1;
  return { literal: tree(literal, 15), distance: tree(distance, 15) };
}

function statisticalModel(tokens) {
  const literal = new Uint32Array(286), distance = new Uint32Array(30);
  literal[256] = 1;
  for (let i = 0; i < tokens.length; i += 2) {
    const len = tokens[i], dist = tokens[i + 1];
    if (!dist) literal[len]++;
    else { literal[257 + lengthCode[len]]++; distance[distanceCode[dist]]++; }
  }
  const prices = counts => {
    let total = 0;
    for (const count of counts) total += count;
    return Float64Array.from(counts, count => Math.log2((total + counts.length * 0.05) / (count + 0.05)));
  };
  return { literal: prices(literal), distance: prices(distance) };
}

function header(writer, literal, distance) {
  let nl = 286, nd = 30;
  while (nl > 257 && !literal[nl - 1]) nl--;
  while (nd > 1 && !distance[nd - 1]) nd--;
  const all = [...literal.subarray(0, nl), ...distance.subarray(0, nd)], runs = [];
  for (let i = 0; i < all.length;) {
    const value = all[i]; let end = i + 1;
    while (end < all.length && all[end] === value) end++;
    let n = end - i;
    if (value === 0) {
      while (n >= 11) { const take = Math.min(138, n); runs.push([18, take - 11, 7]); n -= take; }
      if (n >= 3) { runs.push([17, n - 3, 3]); n = 0; }
    } else {
      runs.push([value, 0, 0]); n--;
      while (n >= 3) { const take = Math.min(6, n); runs.push([16, take - 3, 2]); n -= take; }
    }
    while (n--) runs.push([value, 0, 0]);
    i = end;
  }
  const frequencies = new Uint32Array(19);
  for (const run of runs) frequencies[run[0]]++;
  const lengths = tree(frequencies, 7), encoded = codes(lengths);
  const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
  let nc = 19;
  while (nc > 4 && !lengths[order[nc - 1]]) nc--;
  writer.put(nl - 257, 5); writer.put(nd - 1, 5); writer.put(nc - 4, 4);
  for (let i = 0; i < nc; i++) writer.put(lengths[order[i]], 3);
  for (const [symbol, extra, bits] of runs) { writer.put(encoded[symbol], lengths[symbol]); writer.put(extra, bits); }
}

function matches(data, frontier = false) {
  const n = data.length, previous = new Int32Array(n), heads = new Int32Array(65536);
  const previousLong = new Int32Array(n), longHeads = new Int32Array(262144);
  previousLong.fill(-1); longHeads.fill(-1);
  heads.fill(-1); previous.fill(-1);
  const lengths = new Uint16Array(n), distances = new Uint16Array(n);
  const nearLengths = new Uint16Array(n), nearDistances = new Uint16Array(n);
  const repeats = new Uint16Array(n);
  const intermediate = frontier ? new Uint32Array(n * 2) : null;
  for (let i = n - 1; i >= 0; i--) repeats[i] = i + 1 < n && data[i] === data[i + 1] ? Math.min(65535, repeats[i + 1] + 1) : 1;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let runEnd = 0;
  for (let i = 0; i + 2 < n; i++) {
    const hash = ((data[i] * 251 + data[i + 1]) * 251 + data[i + 2]) & 65535;
    let p = heads[hash]; previous[i] = p; heads[hash] = i;
    let long = -1;
    if (i + 7 < n) {
      const hashLong = (Math.imul(view.getUint32(i, true) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(view.getUint32(i + 4, true), 0xc2b2ae35)) >>> 14;
      long = longHeads[hashLong]; previousLong[i] = long; longHeads[hashLong] = i;
    }
    const maximum = Math.min(258, n - i), floor = Math.max(0, i - 32768);
    let best = 2, dist = 0, nearest = 0, near = 0;
    if (i && data[i] === data[i - 1]) {
      if (runEnd < i) runEnd = i;
      while (runEnd < n && data[runEnd] === data[i]) runEnd++;
      best = Math.min(maximum, runEnd - i); dist = 1;
      if (best < 3) best = 2;
      else { nearest = 1; near = best; }
    }
    if (i && best < maximum && lengths[i - 1] === 258) {
      const d = distances[i - 1], q = i - d;
      if (q >= floor && data[i + maximum - 1] === data[q + maximum - 1]) { best = maximum; dist = d; }
    }
    // An eight-byte index bypasses the enormous three-byte chains caused by
    // flat scanline backgrounds, without spending thousands of probes per byte.
    for (let steps = 0; best < maximum && maximum >= 8 && long >= floor && long >= 0 && steps < 128; steps++, long = previousLong[long]) {
      if (view.getUint32(long, true) !== view.getUint32(i, true) || view.getUint32(long + 4, true) !== view.getUint32(i + 4, true)) continue;
      if (best >= 8 && (data[long + best] !== data[i + best] || data[long + best - 1] !== data[i + best - 1])) continue;
      let len = 8;
      while (len + 4 <= maximum && view.getUint32(long + len, true) === view.getUint32(i + len, true)) len += 4;
      while (len < maximum && data[long + len] === data[i + len]) len++;
      if (len > best) {
        if (intermediate && best >= 8) { intermediate[i * 2 + 1] = intermediate[i * 2]; intermediate[i * 2] = (dist << 9) | best; }
        best = len; dist = i - long;
      }
    }
    for (let steps = 0; p >= floor && p >= 0 && steps < 64 && (best < maximum || !nearest); steps++, p = previous[p]) {
      if (data[p] !== data[i] || data[p + 1] !== data[i + 1] || data[p + 2] !== data[i + 2]) continue;
      if (nearest && (best === maximum || data[p + best] !== data[i + best] || data[p + best - 1] !== data[i + best - 1])) continue;
      let len = 3;
      while (len + 4 <= maximum && view.getUint32(p + len, true) === view.getUint32(i + len, true)) len += 4;
      while (len < maximum && data[p + len] === data[i + len]) len++;
      if (!nearest) { nearest = i - p; near = len; }
      if (len > best) {
        if (intermediate && best >= 8) { intermediate[i * 2 + 1] = intermediate[i * 2]; intermediate[i * 2] = (dist << 9) | best; }
        best = len; dist = i - p;
      }
    }
    if (best >= 3) { lengths[i] = best; distances[i] = dist; }
    nearLengths[i] = near; nearDistances[i] = nearest;
  }
  return { lengths, distances, nearLengths, nearDistances, repeats, intermediate };
}

// Read the match decisions of the native screening stream. This is only a
// parsing hint: our own writer still emits and checks a complete independent
// stream, and the original PNG remains a candidate throughout.
function nativeMatches(stream, size, rowCosts = null, rowSize = 0) {
  let bit = 16, position = 0;
  const boundaries = [];
  const lengths = rowCosts ? null : new Uint16Array(size), distances = rowCosts ? null : new Uint16Array(size);
  function charge(start, length, bits) {
    if (!rowCosts) return;
    for (let at = start; at < start + length;) {
      const row = Math.floor(at / rowSize), end = Math.min(start + length, (row + 1) * rowSize);
      rowCosts[row] += bits * (end - at) / length; at = end;
    }
  }
  function read(count) {
    const at = bit >>> 3, shift = bit & 7;
    const word = stream[at] | (stream[at + 1] << 8) | (stream[at + 2] << 16);
    bit += count; return (word >>> shift) & ((1 << count) - 1);
  }
  function table(lengths) {
    let maximum = 1;
    for (const len of lengths) if (len > maximum) maximum = len;
    const result = new Uint16Array(1 << maximum), encoded = codes(lengths);
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      const len = lengths[symbol];
      if (!len) continue;
      for (let at = encoded[symbol]; at < result.length; at += 1 << len) result[at] = (symbol << 5) | len;
    }
    return { entries: result, bits: maximum };
  }
  function symbol(tree) {
    const before = bit, value = tree.entries[read(tree.bits)];
    if (!(value & 31)) throw Error('Invalid native Huffman code');
    bit = before + (value & 31); return value >>> 5;
  }
  let last = false;
  while (!last) {
    last = !!read(1); const type = read(2);
    if (type === 0) {
      bit = (bit + 7) & ~7;
      const count = read(16); read(16); bit += count * 8;
      charge(position, count, count * 8); position += count;
      boundaries.push(position);
      continue;
    }
    let literal, distance;
    if (type === 1) {
      literal = table(Uint8Array.from({ length: 288 }, (_, s) => s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8));
      distance = table(new Uint8Array(32).fill(5));
    } else if (type === 2) {
      const nl = read(5) + 257, nd = read(5) + 1, nc = read(4) + 4;
      const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15], cl = new Uint8Array(19);
      for (let i = 0; i < nc; i++) cl[order[i]] = read(3);
      const codeTree = table(cl), all = [];
      while (all.length < nl + nd) {
        const value = symbol(codeTree);
        if (value < 16) all.push(value);
        else {
          const count = value === 16 ? read(2) + 3 : value === 17 ? read(3) + 3 : read(7) + 11;
          const previous = value === 16 ? all[all.length - 1] : 0;
          for (let i = 0; i < count; i++) all.push(previous);
        }
      }
      literal = table(Uint8Array.from(all.slice(0, nl))); distance = table(Uint8Array.from(all.slice(nl)));
    } else throw Error('Invalid native DEFLATE block');
    for (;;) {
      const before = bit;
      const value = symbol(literal);
      if (value < 256) { charge(position, 1, bit - before); position++; continue; }
      if (value === 256) break;
      const code = value - 257, len = lengthBase[code] + read(lengthExtra[code]), dc = symbol(distance);
      const dist = distanceBase[dc] + read(distanceExtra[dc]);
      if (!rowCosts) for (let i = 0; i < len; i++) { lengths[position + i] = len - i; distances[position + i] = dist; }
      charge(position, len, bit - before);
      position += len;
    }
    boundaries.push(position);
  }
  if (position !== size) throw Error('Wrong native DEFLATE size');
  return { lengths, distances, boundaries };
}

export function deflateRowCosts(stream, rowSize, height) {
  const costs = new Float64Array(height);
  nativeMatches(stream, rowSize * height, costs, rowSize);
  return costs;
}

function greedy(data, found, begin, end) {
  const tokens = [];
  for (let i = begin; i < end;) {
    const len = Math.min(found.lengths[i], end - i);
    if (len >= 3) { tokens.push(len, found.distances[i]); i += len; }
    else { tokens.push(data[i], 0); i++; }
  }
  return tokens;
}

function parse(data, found, begin, end, stats, shortcuts = false) {
  const n = end - begin, cost = new Float64Array(n + 1), sizes = new Uint16Array(n), distances = new Uint16Array(n);
  // A length-code interval spans at most 32 positions. Larger sparse-table
  // levels never participate in a query and need not be maintained.
  const sparse = Array.from({ length: 6 }, () => new Uint32Array(512));
  const ll = stats.literal, dd = stats.distance;
  const literals = Float64Array.from(ll, n => n || 14);
  const lengths = Float64Array.from(lengthBase, (_, c) => (ll[c + 257] || 14) + lengthExtra[c]);
  const distancePrices = Float64Array.from(dd, (n, c) => (n || 14) + distanceExtra[c]);
  for (const row of sparse) row.fill(n);
  function insert(i) {
    sparse[0][i & 511] = i;
    for (let k = 1; k < 6; k++) {
      if (i + (1 << k) > n + 1) { sparse[k][i & 511] = sparse[k - 1][i & 511]; continue; }
      const a = sparse[k - 1][i & 511], b = sparse[k - 1][(i + (1 << (k - 1))) & 511];
      sparse[k][i & 511] = cost[a] <= cost[b] ? a : b;
    }
  }
  insert(n);
  for (let i = n - 1; i >= 0; i--) {
    const at = begin + i;
    if (shortcuts && i >= 258 && i + 516 < n && found.repeats[at] >= 516 && found.repeats[at - 258] >= 774) {
      const price = lengths[28] + distancePrices[0];
      const stop = i - 258;
      for (; i > stop; i--) {
        cost[i] = cost[i + 258] + price; sizes[i] = 258; distances[i] = 1; insert(i);
      }
      i++;
      continue;
    }
    let best = cost[i + 1] + literals[data[at]], size = 1, distance = 0;
    for (let variant = 0; variant < (found.intermediate ? 5 : found.native ? 3 : 2); variant++) {
      const encoded = variant >= 3 ? found.intermediate[at * 2 + variant - 3] : 0;
      const dist = variant >= 3 ? encoded >>> 9 : variant === 2 ? found.native?.distances[at] || 0 : variant ? found.nearDistances[at] : found.distances[at];
      const max = Math.min(variant >= 3 ? encoded & 511 : variant === 2 ? found.native?.lengths[at] || 0 : variant ? found.nearLengths[at] : found.lengths[at], n - i);
      if (max < 3 || variant === 1 && dist === found.distances[at]) continue;
      if (variant === 2 && dist === found.distances[at] && max <= found.lengths[at]) continue;
      if (variant === 2 && dist === found.nearDistances[at] && max <= found.nearLengths[at]) continue;
      const price = distancePrices[distanceCode[dist]];
      // A shorter match with an equal or dearer distance cannot improve any
      // length choice. Preserve earlier variants on exact-cost ties.
      if ((variant === 1 || variant === 2) && max <= found.lengths[at] && price >= distancePrices[distanceCode[found.distances[at]]]) continue;
      if (variant === 2 && max <= found.nearLengths[at] && price >= distancePrices[distanceCode[found.nearDistances[at]]]) continue;
      if (variant >= 3 && (max <= found.nearLengths[at] && price >= distancePrices[distanceCode[found.nearDistances[at]]] || max <= found.lengths[at] && price >= distancePrices[distanceCode[found.distances[at]]])) continue;
      for (let c = 0; c < 29 && lengthBase[c] <= max; c++) {
        const base = lengthBase[c], top = c === 28 ? 258 : lengthBase[c + 1] - 1, left = i + base;
        let next = left;
        if (top !== base) {
          if (top <= max && c !== 27) next = sparse[lengthExtra[c]][left & 511];
          else {
            const right = i + Math.min(max, top), k = log2[right - left + 1];
            const a = sparse[k][left & 511], b = sparse[k][(right - (1 << k) + 1) & 511];
            next = cost[a] <= cost[b] ? a : b;
          }
        }
        const value = cost[next] + lengths[c] + price;
        if (value < best) { best = value; size = next - i; distance = dist; }
      }
    }
    cost[i] = best; sizes[i] = size; distances[i] = distance; insert(i);
  }
  const tokens = [];
  for (let i = 0; i < n;) {
    if (distances[i]) { tokens.push(sizes[i], distances[i]); i += sizes[i]; }
    else { tokens.push(data[begin + i], 0); i++; }
  }
  return tokens;
}

function writeBlock(writer, tokens, last) {
  const { literal, distance } = model(tokens), lc = codes(literal), dc = codes(distance);
  writer.put(last ? 1 : 0, 1); writer.put(2, 2); header(writer, literal, distance);
  for (let i = 0; i < tokens.length; i += 2) {
    const len = tokens[i], dist = tokens[i + 1];
    if (!dist) writer.put(lc[len], literal[len]);
    else {
      const l = lengthCode[len], d = distanceCode[dist];
      writer.put(lc[257 + l], literal[257 + l]); writer.put(len - lengthBase[l], lengthExtra[l]);
      writer.put(dc[d], distance[d]); writer.put(dist - distanceBase[d], distanceExtra[d]);
    }
  }
  writer.put(lc[256], literal[256]);
}

// Exact size of the block above, including its encoded Huffman header. Search
// can price counts instead of materializing and discarding every payload byte.
function blockBitCost(tokens, begin = 0, end = tokens.length / 2) {
  const literal = new Uint32Array(286), distance = new Uint32Array(30);
  literal[256] = 1;
  let extra = 0, hasDistance = false;
  for (let i = begin * 2; i < end * 2; i += 2) {
    const len = tokens[i], dist = tokens[i + 1];
    if (!dist) literal[len]++;
    else {
      const l = lengthCode[len], d = distanceCode[dist];
      literal[257 + l]++; distance[d]++; hasDistance = true;
      extra += lengthExtra[l] + distanceExtra[d];
    }
  }
  if (!hasDistance) distance[0] = 1;
  const ll = tree(literal, 15), dd = tree(distance, 15), writer = new Bits();
  writer.put(1, 1); writer.put(2, 2); header(writer, ll, dd);
  let bits = writer.bytes.length * 8 + writer.used + extra;
  for (let i = 0; i < literal.length; i++) bits += literal[i] * ll[i];
  if (hasDistance) for (let i = 0; i < distance.length; i++) bits += distance[i] * dd[i];
  return bits;
}

// Split by token statistics, allowing uniform flat regions to share one tree
// while isolating locally different literal/match distributions. Split search
// visits a fixed token grid; exact coded bits decide whether to keep a split.
function splitTokens(tokens, resultCuts = null, grid = 128) {
  const count = tokens.length / 2;
  const ll = new Uint16Array(count), dd = new Int8Array(count);
  dd.fill(-1);
  for (let i = 0; i < count; i++) {
    const size = tokens[i * 2], dist = tokens[i * 2 + 1];
    ll[i] = dist ? 257 + lengthCode[size] : size;
    if (dist) dd[i] = distanceCode[dist];
  }
  const f = n => n > 0 ? n * Math.log2(n) : 0;
  const exact = (begin, end) => blockBitCost(tokens, begin, end);
  const cuts = [];
  function divide(begin, end, depth) {
    if (end - begin < grid * 4 || depth >= 6) { cuts.push(end); return; }
    const left = new Uint32Array(316), right = new Uint32Array(316);
    let ln = 0, rn = end - begin, ld = 0, rd = 0;
    for (let i = begin; i < end; i++) { right[ll[i]]++; if (dd[i] >= 0) { right[286 + dd[i]]++; rd++; } }
    let ls = 0, rs = 0;
    for (const value of right) rs += f(value);
    const whole = f(rn) + f(rd) - rs;
    let best = whole, at = -1;
    for (let i = begin; i < end - grid; i++) {
      const literal = ll[i], distance = dd[i];
      ls += f(left[literal] + 1) - f(left[literal]); left[literal]++;
      rs += f(right[literal] - 1) - f(right[literal]); right[literal]--; ln++; rn--;
      if (distance >= 0) {
        const d = 286 + distance;
        ls += f(left[d] + 1) - f(left[d]); left[d]++;
        rs += f(right[d] - 1) - f(right[d]); right[d]--; ld++; rd--;
      }
      if (ln >= grid && (ln % grid) === 0) {
        const price = f(ln) + f(ld) - ls + f(rn) + f(rd) - rs + 450;
        if (price < best) { best = price; at = i + 1; }
      }
    }
    if (at > begin && exact(begin, at) + exact(at, end) < exact(begin, end)) {
      divide(begin, at, depth + 1); divide(at, end, depth + 1);
    } else cuts.push(end);
  }
  divide(0, count, 0);
  if (resultCuts) resultCuts.push(...cuts);
  const writer = new Bits();
  let begin = 0;
  for (const end of cuts) { writeBlock(writer, tokens.slice(begin * 2, end * 2), end === count); begin = end; }
  return writer.finish();
}

// Reprice matches after the block splitter has discovered local distributions.
// The same exact found matches are reused. Token-aligned 256 KiB spans bound
// parser memory, and each span retains its prior tokens if reparsing costs more.
function refineTokens(data, found, tokens, cuts, statistical = false) {
  const refined = [];
  let tokenBegin = 0, byteBegin = 0, byteEnd = 0, cutIndex = 0;
  for (let tokenEnd = 1; tokenEnd <= tokens.length / 2; tokenEnd++) {
    const index = (tokenEnd - 1) * 2;
    byteEnd += tokens[index + 1] ? tokens[index] : 1;
    if (tokenEnd !== cuts[cutIndex] && byteEnd - byteBegin < 262144) continue;
    const original = tokens.slice(tokenBegin * 2, tokenEnd * 2);
    const stats = statistical ? statisticalModel(original) : model(original);
    const candidate = wasmParse(data, found, byteBegin, byteEnd, stats, true, lengthBase, lengthExtra, distanceExtra, distanceCode, log2);
    const winner = blockBitCost(candidate) < blockBitCost(original) ? candidate : original;
    for (const value of winner) refined.push(value);
    tokenBegin = tokenEnd; byteBegin = byteEnd;
    if (tokenEnd === cuts[cutIndex]) cutIndex++;
  }
  return refined;
}

export function optimalDeflate(data, iterations = 2, blockSize = 65536, nativeStream = deflateSync(data, { level: 9 }), mode = 'anchor') {
  const frontier = mode === 'frontier' || mode === 'fast-frontier' || mode.startsWith('wasm');
  const acceleratedMatches = mode.startsWith('wasm-');
  const shortProbes = mode === 'wasm-wide' ? 256 : mode === 'wasm-mid' ? 128 : 64;
  const longProbes = mode === 'wasm-wide' || mode === 'wasm-run-wide' ? 512 : mode === 'wasm-mid' || mode.startsWith('wasm-run') ? 256 : 128;
  const found = acceleratedMatches ? wasmMatches(data, true, shortProbes, longProbes, mode.startsWith('wasm-run')) : matches(data, frontier), writer = new Bits();
  const combined = [];
  if (nativeStream) found.native = nativeMatches(nativeStream, data.length);
  const boundaries = [0];
  if (mode === 'native-blocks' && found.native) {
    let previous = 0;
    for (const boundary of found.native.boundaries) {
      if (boundary - previous >= 32768 || boundary === data.length) { boundaries.push(boundary); previous = boundary; }
    }
  } else {
    for (let end = blockSize; end < data.length; end += blockSize) boundaries.push(end);
    boundaries.push(data.length);
  }
  if (boundaries.length === 1) boundaries.push(data.length);
  for (let block = 0; block + 1 < boundaries.length; block++) {
    const start = boundaries[block], end = boundaries[block + 1];
    let tokens = greedy(data, found, start, end);
    if (found.native) {
      const hinted = greedy(data, found.native, start, end);
      if (blockBitCost(hinted) < blockBitCost(tokens)) tokens = hinted;
    }
    let winner = tokens, smallest = Infinity;
    for (let pass = 0; pass <= iterations; pass++) {
      const size = blockBitCost(tokens);
      if (size < smallest) { smallest = size; winner = tokens; }
      if (pass < iterations) {
        const entropy = mode === 'entropy' || mode === 'native-blocks' || mode === 'wasm-entropy' || (mode === 'wasm-hybrid' || mode.startsWith('wasm-run')) && pass % 2 === 0;
        const stats = entropy ? statisticalModel(tokens) : model(tokens);
        tokens = mode.startsWith('wasm') ? wasmParse(data, found, start, end, stats, true, lengthBase, lengthExtra, distanceExtra, distanceCode, log2) : parse(data, found, start, end, stats, mode !== 'anchor');
      }
    }
    writeBlock(writer, winner, end === data.length);
    if (mode === 'split' || frontier) for (const value of winner) combined.push(value);
    if (!data.length) break;
  }
  let stream = writer.finish();
  if (mode === 'split' || frontier) {
    const cuts = [];
    const alternative = splitTokens(combined, cuts);
    if (alternative.length < stream.length) stream = alternative;
    if (mode.startsWith('wasm-run-local') && data.length) {
      const refinedTokens = refineTokens(data, found, combined, cuts, mode === 'wasm-run-local-stat');
      const refined = splitTokens(refinedTokens);
      if (refined.length < stream.length) stream = refined;
      if (mode === 'wasm-run-local-fine') {
        for (const tokens of [combined, refinedTokens]) {
          const fine = splitTokens(tokens, null, 64);
          if (fine.length < stream.length) stream = fine;
        }
      }
    }
  }
  let a = 1, b = 0;
  for (let i = 0; i < data.length;) {
    const end = Math.min(data.length, i + 5552);
    for (; i < end; i++) { a += data[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(((b << 16) | a) >>> 0);
  return Buffer.concat([Buffer.from([0x78, 0xda]), stream, checksum]);
}
