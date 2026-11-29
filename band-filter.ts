import { deflateRawSync } from 'node:zlib';

// Select complete row bands against the exact preceding 32 KiB. Keeping a
// filter stable over several rows lets the probe see repeated text and edges
// that a one-row greedy choice cannot price. Work is fixed by the band height.
export function bandFilter(filtered, rowSize, height, bandHeight = 8, alternate = null) {
  const result = Buffer.alloc(rowSize * height), candidates = alternate ? [...filtered, alternate] : filtered;
  for (let row = 0; row < height; row += bandHeight) {
    const begin = row * rowSize, end = Math.min(height, row + bandHeight) * rowSize;
    const dictionary = result.subarray(Math.max(0, begin - 32768), begin);
    let best = Infinity, winner = 0;
    for (let i = 0; i < candidates.length; i++) {
      const size = deflateRawSync(candidates[i].subarray(begin, end), { level: 6, memLevel: 9, dictionary }).length;
      if (size < best) { best = size; winner = i; }
    }
    result.set(candidates[winner].subarray(begin, end), begin);
  }
  return result;
}
