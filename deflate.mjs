// RFC 1951 encoder. Match search is bounded; parsing is exact on that match graph.
const lengthBase = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const lengthExtra = lengthBase.map((_, i) => i < 8 || i === 28 ? 0 : (i - 4) >>> 2);
const distanceBase = Array.from({ length: 30 }, (_, i) => i < 4 ? i + 1 : (1 << ((i >>> 1) - 1)) * (2 + (i & 1)) + 1);
const distanceExtra = distanceBase.map((_, i) => i < 4 ? 0 : (i >>> 1) - 1);
const lengthCode = new Uint8Array(259), distanceCode = new Uint8Array(32769);
for (let i = 0; i < 29; i++) lengthCode.fill(i, lengthBase[i], i === 28 ? 259 : lengthBase[i + 1]);
for (let i = 0; i < 30; i++) distanceCode.fill(i, distanceBase[i], i === 29 ? 32769 : distanceBase[i + 1]);

function tree(frequencies, limit = 15) {
  const freq = Float64Array.from(frequencies);
  let symbols = Array.from({ length: freq.length }, (_, i) => i).filter(i => freq[i] > 0);
  if (!symbols.length) { freq[0] = 1; symbols.push(0); }
  if (symbols.length === 1) { const extra = symbols[0] === 0 ? 1 : 0; freq[extra] = 1; symbols.push(extra); }
  const heap = [];
  let serial = 0;
  const less = (a, b) => a.f < b.f || (a.f === b.f && a.order < b.order);
  function push(node) {
    let i = heap.length; heap.push(node);
    while (i) { const p = (i - 1) >>> 1; if (!less(node, heap[p])) break; heap[i] = heap[p]; i = p; }
    heap[i] = node;
  }
  function pop() {
    const first = heap[0], node = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && less(heap[c + 1], heap[c])) c++;
        if (!less(heap[c], node)) break;
        heap[i] = heap[c]; i = c;
      }
      heap[i] = node;
    }
    return first;
  }
  for (const s of symbols) push({ f: freq[s], order: serial++, symbol: s });
  while (heap.length > 1) {
    const left = pop(), right = pop();
    push({ f: left.f + right.f, order: serial++, left, right });
  }
  const lengths = new Uint8Array(freq.length), counts = new Int32Array(limit + 1);
  let overflow = 0;
  function visit(node, depth) {
    if (node.symbol !== undefined) {
      if (depth > limit) { depth = limit; overflow++; }
      counts[depth]++;
    } else { visit(node.left, depth + 1); visit(node.right, depth + 1); }
  }
  visit(pop(), 0);
  while (overflow > 0) {
    let bits = limit - 1;
    while (!counts[bits]) bits--;
    counts[bits]--; counts[bits + 1] += 2; counts[limit]--; overflow -= 2;
  }
  symbols.sort((a, b) => freq[a] - freq[b] || a - b);
  let at = 0;
  for (let bits = limit; bits; bits--) for (let k = counts[bits]; k; k--) lengths[symbols[at++]] = bits;
  const next = new Uint32Array(limit + 1), codes = new Uint16Array(freq.length);
  let code = 0;
  for (let bits = 1; bits <= limit; bits++) { code = (code + counts[bits - 1]) << 1; next[bits] = code; }
  for (let s = 0; s < lengths.length; s++) {
    const bits = lengths[s];
    if (!bits) continue;
    let value = next[bits]++, reversed = 0;
    for (let b = 0; b < bits; b++) { reversed = (reversed << 1) | (value & 1); value >>>= 1; }
    codes[s] = reversed;
  }
  return { lengths, codes };
}

class Bits {
  constructor(size) { this.buffer = Buffer.alloc(size + 1024); this.at = 0; this.bits = 0; this.count = 0; }
  put(value, count) {
    this.bits |= value << this.count; this.count += count;
    while (this.count >= 8) {
      if (this.at === this.buffer.length) { const grown = Buffer.alloc(this.buffer.length * 2); grown.set(this.buffer); this.buffer = grown; }
      this.buffer[this.at++] = this.bits & 255; this.bits >>>= 8; this.count -= 8;
    }
  }
  symbol(t, s) { this.put(t.codes[s], t.lengths[s]); }
  finish() { if (this.count) this.buffer[this.at++] = this.bits & 255; return this.buffer.subarray(0, this.at); }
}

// Two alternatives at each position: the longest found match and the nearest
// hash-chain match. An inherited overlap accelerates long repeated runs.
function matches(data) {
  const n = data.length;
  const length = new Uint16Array(n), distance = new Uint16Array(n);
  const nearLength = new Uint16Array(n), nearDistance = new Uint16Array(n);
  const head = new Int32Array(65536); head.fill(-1);
  const previous = new Int32Array(32768); previous.fill(-1);
  let oldLength = 0, oldDistance = 0;
  for (let i = 0; i + 2 < n; i++) {
    const h = ((data[i] * 251 + data[i + 1]) * 251 + data[i + 2]) & 65535;
    let q = head[h]; previous[i & 32767] = q; head[h] = i;
    const limit = Math.min(258, n - i), low = Math.max(0, i - 32768);
    let best = oldLength > 3 ? oldLength - 1 : 2, dist = oldLength > 3 ? oldDistance : 0;
    if (dist && best < limit && data[i + best] === data[i + best - dist]) best++;
    if (best > limit) best = limit;
    let nearest = false;
    for (let depth = 0; q >= low && q < i && depth < 48; depth++) {
      const d = i - q;
      if (data[q] === data[i] && data[q + 1] === data[i + 1] && data[q + 2] === data[i + 2]) {
        if (!nearest || best < limit && data[q + best] === data[i + best]) {
          let l = d === oldDistance && oldLength > 3 ? Math.min(limit, oldLength - 1) : 3;
          while (l + 4 <= limit && data[q + l] === data[i + l] && data[q + l + 1] === data[i + l + 1] && data[q + l + 2] === data[i + l + 2] && data[q + l + 3] === data[i + l + 3]) l += 4;
          while (l < limit && data[q + l] === data[i + l]) l++;
          if (!nearest) { nearLength[i] = l; nearDistance[i] = d; nearest = true; }
          if (l > best || l === best && d < dist) { best = l; dist = d; }
          if (best === limit) break;
        }
      }
      const next = previous[q & 32767];
      if (next >= q) break;
      q = next;
    }
    if (dist && best >= 3) { length[i] = best; distance[i] = dist; oldLength = best; oldDistance = dist; }
    else { oldLength = 0; oldDistance = 0; }
  }
  return { length, distance, nearLength, nearDistance };
}

function frequencies(data, from, to, take, distances) {
  const literal = new Uint32Array(286), dist = new Uint32Array(30);
  literal[256] = 1;
  for (let i = from; i < to;) {
    const l = take[i - from];
    if (l < 3) { literal[data[i]]++; i++; }
    else { literal[257 + lengthCode[l]]++; dist[distanceCode[distances[i - from]]]++; i += l; }
  }
  return { literal, dist };
}

function greedy(data, graph, from, to) {
  const take = new Uint16Array(to - from), distances = new Uint16Array(to - from);
  for (let i = from; i < to;) {
    const l = Math.min(graph.length[i], to - i);
    if (l >= 3) { take[i - from] = l; distances[i - from] = graph.distance[i]; i += l; }
    else { take[i - from] = 1; i++; }
  }
  return { take, distances, ...frequencies(data, from, to, take, distances) };
}

function parse(data, graph, from, to, model) {
  const n = to - from;
  const cost = new Float64Array(n + 1), take = new Uint16Array(n), distances = new Uint16Array(n);
  const ll = tree(model.literal).lengths, dl = tree(model.dist).lengths;
  const literalCost = Float64Array.from({ length: 256 }, (_, i) => ll[i] || 12);
  const matchCost = Float64Array.from({ length: 29 }, (_, i) => (ll[i + 257] || 12) + lengthExtra[i]);
  const distanceCost = Float64Array.from({ length: 32769 }, (_, i) => (dl[distanceCode[i]] || 12) + distanceExtra[distanceCode[i]]);
  // A moving minimum for each DEFLATE length-code interval makes the DP linear
  // in 29 intervals rather than 258 lengths per input byte.
  const queues = Array.from({ length: 29 }, () => new Uint32Array(128));
  const fronts = new Uint32Array(29), backs = new Uint32Array(29);
  for (let i = n - 1; i >= 0; i--) {
    for (let g = 0; g < 29; g++) {
      const lower = lengthBase[g], upper = g === 28 ? 258 : lengthBase[g + 1] - 1;
      const q = queues[g], add = i + lower;
      let a = fronts[g], b = backs[g];
      while (a < b && q[a & 127] > i + upper) a++;
      if (add <= n) {
        while (a < b && cost[q[(b - 1) & 127]] > cost[add]) b--;
        q[b++ & 127] = add;
      }
      fronts[g] = a; backs[g] = b;
    }
    let best = literalCost[data[from + i]] + cost[i + 1], chosen = 1, chosenDistance = 0;
    const at = from + i;
    for (let alternative = 0; alternative < 2; alternative++) {
      const d = alternative ? graph.nearDistance[at] : graph.distance[at];
      const max = Math.min(alternative ? graph.nearLength[at] : graph.length[at], n - i);
      if (max < 3 || !d || alternative && d === graph.distance[at]) continue;
      const dc = distanceCost[d], last = lengthCode[max];
      for (let g = 0; g <= last; g++) {
        const upper = g === 28 ? 258 : lengthBase[g + 1] - 1;
        let pos, value;
        if (upper <= max) {
          if (fronts[g] === backs[g]) continue;
          pos = queues[g][fronts[g] & 127]; value = cost[pos];
        } else {
          value = Infinity; pos = 0;
          for (let j = i + lengthBase[g]; j <= i + max; j++) if (cost[j] <= value) { value = cost[j]; pos = j; }
        }
        value += matchCost[g] + dc;
        if (value < best || value === best && pos - i > chosen) { best = value; chosen = pos - i; chosenDistance = d; }
      }
    }
    cost[i] = best; take[i] = chosen; distances[i] = chosenDistance;
  }
  return { take, distances, ...frequencies(data, from, to, take, distances) };
}

function header(literal, distance) {
  let nl = 286, nd = 30;
  while (nl > 257 && !literal.lengths[nl - 1]) nl--;
  while (nd > 1 && !distance.lengths[nd - 1]) nd--;
  const all = [...literal.lengths.subarray(0, nl), ...distance.lengths.subarray(0, nd)];
  const symbols = [], extras = [], frequencies = new Uint32Array(19);
  function append(s, e = 0) { symbols.push(s); extras.push(e); frequencies[s]++; }
  for (let i = 0; i < all.length;) {
    const value = all[i]; let end = i + 1;
    while (end < all.length && all[end] === value) end++;
    let n = end - i;
    if (!value) {
      while (n >= 11) { const count = Math.min(n, 138); append(18, count - 11); n -= count; }
      if (n >= 3) { append(17, n - 3); n = 0; }
      while (n--) append(0);
    } else {
      append(value); n--;
      while (n >= 3) { const count = Math.min(n, 6); append(16, count - 3); n -= count; }
      while (n--) append(value);
    }
    i = end;
  }
  const codeLengths = tree(frequencies, 7);
  const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  let nc = 19;
  while (nc > 4 && !codeLengths.lengths[order[nc - 1]]) nc--;
  return { nl, nd, nc, order, codeLengths, symbols, extras };
}

function blockCost(parsed) {
  const l = tree(parsed.literal), d = tree(parsed.dist), h = header(l, d);
  let bits = 3 + 14 + h.nc * 3;
  h.symbols.forEach(s => { bits += h.codeLengths.lengths[s] + (s === 16 ? 2 : s === 17 ? 3 : s === 18 ? 7 : 0); });
  for (let i = 0; i < 286; i++) bits += parsed.literal[i] * (l.lengths[i] + (i > 256 ? lengthExtra[i - 257] : 0));
  for (let i = 0; i < 30; i++) bits += parsed.dist[i] * (d.lengths[i] + distanceExtra[i]);
  return bits;
}

function writeBlock(bits, data, from, to, parsed, final) {
  const literal = tree(parsed.literal), distance = tree(parsed.dist), h = header(literal, distance);
  bits.put(final ? 5 : 4, 3);
  bits.put(h.nl - 257, 5); bits.put(h.nd - 1, 5); bits.put(h.nc - 4, 4);
  for (let i = 0; i < h.nc; i++) bits.put(h.codeLengths.lengths[h.order[i]], 3);
  h.symbols.forEach((s, i) => { bits.symbol(h.codeLengths, s); if (s >= 16) bits.put(h.extras[i], s === 16 ? 2 : s === 17 ? 3 : 7); });
  for (let i = from; i < to;) {
    const len = parsed.take[i - from];
    if (len < 3) { bits.symbol(literal, data[i]); i++; }
    else {
      const lc = lengthCode[len], dist = parsed.distances[i - from], dc = distanceCode[dist];
      bits.symbol(literal, lc + 257); bits.put(len - lengthBase[lc], lengthExtra[lc]);
      bits.symbol(distance, dc); bits.put(dist - distanceBase[dc], distanceExtra[dc]);
      i += len;
    }
  }
  bits.symbol(literal, 256);
}

function adler(data) {
  let a = 1, b = 0;
  for (let i = 0; i < data.length;) {
    const end = Math.min(i + 5552, data.length);
    for (; i < end; i++) { a += data[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

export function optimalZlib(data, { iterations = 1, blockSize = 262144 } = {}) {
  const graph = matches(data), bits = new Bits(data.length);
  const count = Math.max(1, Math.ceil(data.length / blockSize));
  for (let k = 0; k < count; k++) {
    const from = k * blockSize, to = Math.min(data.length, from + blockSize);
    let current = greedy(data, graph, from, to), best = current, bestCost = blockCost(current);
    for (let iteration = 0; iteration < iterations; iteration++) {
      current = parse(data, graph, from, to, current);
      const cost = blockCost(current);
      if (cost < bestCost) { best = current; bestCost = cost; }
    }
    writeBlock(bits, data, from, to, best, k === count - 1);
  }
  const payload = bits.finish(), out = Buffer.alloc(payload.length + 6);
  out[0] = 0x78; out[1] = 0xda; out.set(payload, 2); out.writeUInt32BE(adler(data), out.length - 4);
  return out;
}
