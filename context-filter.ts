import {deflateRawSync} from 'node:zlib';

// Price each stripe together with its successors, preserving the preceding
// dictionary. Work is fixed by stripe and lookahead lengths, never by a clock.
export function contextFilter(filtered,initial,rowSize,height,stripe=4,following=12) {
  const output=Buffer.from(initial),window=Buffer.alloc((stripe+following)*rowSize);
  for(let row=0;row<height;row+=stripe) {
    const begin=row*rowSize,end=Math.min(height,row+stripe)*rowSize;
    const stop=Math.min(output.length,end+following*rowSize),length=stop-begin;
    window.set(output.subarray(begin,stop));
    const options={level:6,memLevel:8,dictionary:output.subarray(Math.max(0,begin-32768),begin)};
    let best=deflateRawSync(window.subarray(0,length),options).length,winner=-1;
    for(let t=0;t<filtered.length;t++) {
      if(filtered[t].subarray(begin,end).equals(output.subarray(begin,end)))continue;
      window.set(filtered[t].subarray(begin,end));
      const size=deflateRawSync(window.subarray(0,length),options).length;
      if(size<best){best=size;winner=t;}
    }
    if(winner>=0)output.set(filtered[winner].subarray(begin,end),begin);
  }
  return output;
}
