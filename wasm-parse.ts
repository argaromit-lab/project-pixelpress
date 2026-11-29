// Original RFC 1951 minimum-cost parser, assembled from explicit instructions.
// No binary artifact, compiler, external module, clock or environment is used.
// Float64 costs and strict tie rules match the JavaScript reference parser.
const unsigned = value => {
  const bytes = []; do { let b = value & 127; value >>>= 7; bytes.push(b | (value ? 128 : 0)); } while (value); return bytes;
};
const signed = value => {
  const bytes = [];
  for (;;) { const b = value & 127; value >>= 7; const done = value === 0 && !(b & 64) || value === -1 && !!(b & 64); bytes.push(b | (done ? 0 : 128)); if (done) return bytes; }
};
const flat = parts => parts.flat(Infinity);
const op = (code, ...args) => [...flat(args), code];
const i32 = value => [0x41, ...signed(value)];
const add = (a,b) => op(0x6a,a,b), sub = (a,b) => op(0x6b,a,b), mul = (a,b) => op(0x6c,a,b);
const and = (a,b) => op(0x71,a,b), or = (a,b) => op(0x72,a,b), shl = (a,b) => op(0x74,a,b), shr = (a,b) => op(0x76,a,b);
const eq = (a,b) => op(0x46,a,b), ne = (a,b) => op(0x47,a,b), lt = (a,b) => op(0x48,a,b), le = (a,b) => op(0x4c,a,b), ge = (a,b) => op(0x4e,a,b);
const fadd = (a,b) => op(0xa0,a,b), flt = (a,b) => op(0x63,a,b), fle = (a,b) => op(0x65,a,b);
const choose = (a,b,condition) => op(0x1b,a,b,condition);
const minimum = (a,b) => choose(a,b,lt(a,b));
const address = (pointer,index,shift) => add(pointer,shl(index,i32(shift)));
const load = (code,pointer,index,shift) => [...address(pointer,index,shift),code,shift,0];
const u8 = (p,i) => load(0x2d,p,i,0), u16 = (p,i) => load(0x2f,p,i,1), u32 = (p,i) => load(0x28,p,i,2), f64 = (p,i) => load(0x2b,p,i,3);
const store = (code,pointer,index,shift,value) => [...address(pointer,index,shift),...value,code,shift,0];
const s16 = (p,i,v) => store(0x3b,p,i,1,v), s32 = (p,i,v) => store(0x36,p,i,2,v), sf64 = (p,i,v) => store(0x39,p,i,3,v);
const when = (condition,yes,no=[]) => [...condition,0x04,0x40,...flat(yes),...(no.length?[0x05,...flat(no)]:[]),0x0b];
const loop = (condition,body) => [0x02,0x40,0x03,0x40,...condition,0x45,0x0d,1,...flat(body),0x0c,0,0x0b,0x0b];
const call = (index,...args) => [...flat(args),0x10,...unsigned(index)];
function locals(parameters, integers, doubles=[]) {
  const names=[...parameters,...integers,...doubles], indexes=new Map(names.map((n,i)=>[n,i]));
  return {
    g:name=>[0x20,...unsigned(indexes.get(name))],
    set:(name,value)=>[...value,0x21,...unsigned(indexes.get(name))],
    declarations:[...unsigned((integers.length?1:0)+(doubles.length?1:0)),...(integers.length?[...unsigned(integers.length),0x7f]:[]),...(doubles.length?[...unsigned(doubles.length),0x7c]:[])],
  };
}
const vector = values => [...unsigned(values.length),...values.flat()];
const section = (id,data) => [id,...unsigned(data.length),...data];
const text = value => vector([...Buffer.from(value)].map(n=>[n]));
const functions=[];
{
  const {g}=locals(['a','b','cost'],[]);
  functions.push([0, ...choose(g('a'),g('b'),fle(f64(g('cost'),g('a')),f64(g('cost'),g('b')))),0x0b]);
}
{
  const {g,set,declarations}=locals(['n','i','cost','sparse'],['k','a','b','slot']);
  const sparse=(k,i)=>add(shl(k,i32(9)),and(i,i32(511)));
  functions.push([...declarations,
    ...s32(g('sparse'),sparse(i32(0),g('i')),g('i')),
    ...set('k',i32(1)),
    ...loop(lt(g('k'),i32(6)),[
      set('slot',sparse(g('k'),g('i'))),
      when(lt(add(g('n'),i32(1)),add(g('i'),shl(i32(1),g('k')))),[
        s32(g('sparse'),g('slot'),u32(g('sparse'),sparse(sub(g('k'),i32(1)),g('i')))),
      ],[
        set('a',u32(g('sparse'),sparse(sub(g('k'),i32(1)),g('i')))),
        set('b',u32(g('sparse'),sparse(sub(g('k'),i32(1)),add(g('i'),shl(i32(1),sub(g('k'),i32(1))))))),
        s32(g('sparse'),g('slot'),call(0,g('a'),g('b'),g('cost'))),
      ]),set('k',add(g('k'),i32(1))),
    ]),0x0b,
  ]);
}
const parameters=['n','data','cost','sizes','output','longLen','longDist','nearLen','nearDist','nativeLen','nativeDist','middle','repeats','literals','lengthPrices','distancePrices','distanceCode','lengthBase','lengthExtra','log2','sparse','shortcuts','variants'];
{
  const {g,set,declarations}=locals(parameters,['i','variant','encoded','dist','max','c','base','top','left','next','right','k','a','b','size','distance','stop','skip'],['best','price','value']);
  const distancePrice=dist=>f64(g('distancePrices'),u8(g('distanceCode'),dist));
  const sparse=(k,i)=>u32(g('sparse'),add(shl(k,i32(9)),and(i,i32(511))));
  const insert=()=>call(1,g('n'),g('i'),g('cost'),g('sparse'));
  const general=[
    set('best',fadd(f64(g('cost'),add(g('i'),i32(1))),f64(g('literals'),u8(g('data'),g('i'))))),
    set('size',i32(1)),set('distance',i32(0)),set('variant',i32(0)),
    loop(lt(g('variant'),g('variants')),[
      set('encoded',i32(0)),
      when(ge(g('variant'),i32(3)),[
        set('encoded',u32(g('middle'),add(shl(g('i'),i32(1)),sub(g('variant'),i32(3))))),
        set('dist',shr(g('encoded'),i32(9))),set('max',and(g('encoded'),i32(511))),
      ],[
        when(eq(g('variant'),i32(2)),[
          set('dist',u16(g('nativeDist'),g('i'))),set('max',u16(g('nativeLen'),g('i'))),
        ],[
          when(eq(g('variant'),i32(1)),[
            set('dist',u16(g('nearDist'),g('i'))),set('max',u16(g('nearLen'),g('i'))),
          ],[
            set('dist',u16(g('longDist'),g('i'))),set('max',u16(g('longLen'),g('i'))),
          ]),
        ]),
      ]),
      set('max',minimum(g('max'),sub(g('n'),g('i')))),
      set('skip',or(lt(g('max'),i32(3)),and(eq(g('variant'),i32(1)),eq(g('dist'),u16(g('longDist'),g('i')))))),
      when(and(eq(g('variant'),i32(2)),or(and(eq(g('dist'),u16(g('longDist'),g('i'))),le(g('max'),u16(g('longLen'),g('i')))),and(eq(g('dist'),u16(g('nearDist'),g('i'))),le(g('max'),u16(g('nearLen'),g('i')))))),[set('skip',i32(1))]),
      set('price',distancePrice(g('dist'))),
      when(and(or(eq(g('variant'),i32(1)),eq(g('variant'),i32(2))),and(le(g('max'),u16(g('longLen'),g('i'))),fle(distancePrice(u16(g('longDist'),g('i'))),g('price')))),[set('skip',i32(1))]),
      when(and(eq(g('variant'),i32(2)),and(le(g('max'),u16(g('nearLen'),g('i'))),fle(distancePrice(u16(g('nearDist'),g('i'))),g('price')))),[set('skip',i32(1))]),
      when(and(ge(g('variant'),i32(3)),or(and(le(g('max'),u16(g('nearLen'),g('i'))),fle(distancePrice(u16(g('nearDist'),g('i'))),g('price'))),and(le(g('max'),u16(g('longLen'),g('i'))),fle(distancePrice(u16(g('longDist'),g('i'))),g('price'))))),[set('skip',i32(1))]),
      when(eq(g('skip'),i32(0)),[
        set('c',i32(0)),
        loop(and(lt(g('c'),i32(29)),le(u16(g('lengthBase'),g('c')),g('max'))),[
          set('base',u16(g('lengthBase'),g('c'))),
          set('top',choose(i32(258),sub(u16(g('lengthBase'),add(g('c'),i32(1))),i32(1)),eq(g('c'),i32(28)))),
          set('left',add(g('i'),g('base'))),set('next',g('left')),
          when(ne(g('top'),g('base')),[
            when(and(le(g('top'),g('max')),ne(g('c'),i32(27))),[
              set('next',sparse(u8(g('lengthExtra'),g('c')),g('left'))),
            ],[
              set('right',add(g('i'),minimum(g('max'),g('top')))),
              set('k',u8(g('log2'),add(sub(g('right'),g('left')),i32(1)))),
              set('a',sparse(g('k'),g('left'))),
              set('b',sparse(g('k'),add(sub(g('right'),shl(i32(1),g('k'))),i32(1)))),
              set('next',call(0,g('a'),g('b'),g('cost'))),
            ]),
          ]),
          set('value',fadd(fadd(f64(g('cost'),g('next')),f64(g('lengthPrices'),g('c'))),g('price'))),
          when(flt(g('value'),g('best')),[set('best',g('value')),set('size',sub(g('next'),g('i'))),set('distance',g('dist'))]),
          set('c',add(g('c'),i32(1))),
        ]),
      ]),set('variant',add(g('variant'),i32(1))),
    ]),
    sf64(g('cost'),g('i'),g('best')),s16(g('sizes'),g('i'),g('size')),s16(g('output'),g('i'),g('distance')),insert(),
  ];
  const shortcut=and(g('shortcuts'),and(ge(g('i'),i32(258)),and(lt(add(g('i'),i32(516)),g('n')),and(ge(u16(g('repeats'),g('i')),i32(516)),ge(u16(g('repeats'),sub(g('i'),i32(258))),i32(774))))));
  functions.push([...declarations,
    ...set('i',g('n')),...insert(),...set('i',sub(g('n'),i32(1))),
    ...loop(ge(g('i'),i32(0)),[
      when(shortcut,[
        set('price',fadd(f64(g('lengthPrices'),i32(28)),f64(g('distancePrices'),i32(0)))),set('stop',sub(g('i'),i32(258))),
        loop(lt(g('stop'),g('i')),[sf64(g('cost'),g('i'),fadd(f64(g('cost'),add(g('i'),i32(258))),g('price'))),s16(g('sizes'),g('i'),i32(258)),s16(g('output'),g('i'),i32(1)),insert(),set('i',sub(g('i'),i32(1)))]),
        set('i',add(g('i'),i32(1))),
      ],general),set('i',sub(g('i'),i32(1))),
    ]),0x0b,
  ]);
}
const matchParameters=['n','data','previous','heads','previousLong','longHeads','lengths','distances','nearLengths','nearDistances','repeats','intermediate','shortLimit','longLimit','runHash'];
{
  const {g,set,declarations}=locals(matchParameters,['i','hash','hashLong','p','long','maximum','floor','best','dist','nearest','near','runEnd','steps','len','d','q','repeat']);
  const word=offset=>[...add(g('data'),offset),0x28,0,0];
  const byte=offset=>u8(g('data'),offset);
  const ends=position=>and(eq(byte(add(position,g('best'))),byte(add(g('i'),g('best')))),eq(byte(sub(add(position,g('best')),i32(1))),byte(sub(add(g('i'),g('best')),i32(1)))));
  const remember=()=>when(and(ne(g('intermediate'),i32(0)),ge(g('best'),i32(8))),[
    s32(g('intermediate'),add(shl(g('i'),i32(1)),i32(1)),u32(g('intermediate'),shl(g('i'),i32(1)))),
    s32(g('intermediate'),shl(g('i'),i32(1)),or(shl(g('dist'),i32(9)),g('best'))),
  ]);
  const extend=position=>[
    loop(and(le(add(g('len'),i32(4)),g('maximum')),eq(word(add(position,g('len'))),word(add(g('i'),g('len'))))),[set('len',add(g('len'),i32(4)))]),
    loop(and(lt(g('len'),g('maximum')),eq(byte(add(position,g('len'))),byte(add(g('i'),g('len'))))),[set('len',add(g('len'),i32(1)))]),
  ];
  functions.push([...declarations,
    ...set('i',sub(g('n'),i32(1))),
    ...loop(ge(g('i'),i32(0)),[
      s16(g('repeats'),g('i'),choose(minimum(i32(65535),add(u16(g('repeats'),add(g('i'),i32(1))),i32(1))),i32(1),and(lt(add(g('i'),i32(1)),g('n')),eq(byte(g('i')),byte(add(g('i'),i32(1))))))),
      set('i',sub(g('i'),i32(1))),
    ]),
    ...set('i',i32(0)),...set('runEnd',i32(0)),
    ...loop(lt(add(g('i'),i32(2)),g('n')),[
      set('hash',and(add(mul(add(mul(byte(g('i')),i32(251)),byte(add(g('i'),i32(1)))),i32(251)),byte(add(g('i'),i32(2)))),i32(65535))),
      set('p',u32(g('heads'),g('hash'))),s32(g('previous'),g('i'),g('p')),s32(g('heads'),g('hash'),g('i')),
      set('long',i32(-1)),
      when(lt(add(g('i'),i32(7)),g('n')),[
        set('hashLong',shr(op(0x73,mul(op(0x73,word(g('i')),i32(0x9e3779b9)),i32(0x85ebca6b)),mul(word(add(g('i'),i32(4))),i32(0xc2b2ae35))),i32(14))),
        set('repeat',u16(g('repeats'),g('i'))),
        when(and(g('runHash'),and(ge(g('repeat'),i32(8)),and(lt(g('repeat'),i32(258)),lt(add(add(g('i'),g('repeat')),i32(3)),g('n'))))),[
          set('hashLong',shr(op(0x73,mul(op(0x73,word(add(g('i'),g('repeat'))),mul(g('repeat'),i32(0x9e3779b9))),i32(0x85ebca6b)),mul(byte(g('i')),i32(0xc2b2ae35))),i32(14))),
        ]),
        set('long',u32(g('longHeads'),g('hashLong'))),s32(g('previousLong'),g('i'),g('long')),s32(g('longHeads'),g('hashLong'),g('i')),
      ]),
      set('maximum',minimum(i32(258),sub(g('n'),g('i')))),set('floor',choose(sub(g('i'),i32(32768)),i32(0),ge(g('i'),i32(32768)))),
      set('best',i32(2)),set('dist',i32(0)),set('nearest',i32(0)),set('near',i32(0)),
      when(and(ne(g('i'),i32(0)),eq(byte(g('i')),byte(sub(g('i'),i32(1))))),[
        when(lt(g('runEnd'),g('i')),[set('runEnd',g('i'))]),
        loop(and(lt(g('runEnd'),g('n')),eq(byte(g('runEnd')),byte(g('i')))),[set('runEnd',add(g('runEnd'),i32(1)))]),
        set('best',minimum(g('maximum'),sub(g('runEnd'),g('i')))),set('dist',i32(1)),
        when(lt(g('best'),i32(3)),[set('best',i32(2))],[set('nearest',i32(1)),set('near',g('best'))]),
      ]),
      when(and(ne(g('i'),i32(0)),and(lt(g('best'),g('maximum')),eq(u16(g('lengths'),sub(g('i'),i32(1))),i32(258)))),[
        set('d',u16(g('distances'),sub(g('i'),i32(1)))),set('q',sub(g('i'),g('d'))),
        when(and(ge(g('q'),g('floor')),eq(byte(sub(add(g('i'),g('maximum')),i32(1))),byte(sub(add(g('q'),g('maximum')),i32(1))))),[set('best',g('maximum')),set('dist',g('d'))]),
      ]),
      set('steps',i32(0)),
      loop(and(and(lt(g('best'),g('maximum')),ge(g('maximum'),i32(8))),and(and(ge(g('long'),g('floor')),ge(g('long'),i32(0))),lt(g('steps'),g('longLimit')))),[
        when(and(and(eq(word(g('long')),word(g('i'))),eq(word(add(g('long'),i32(4))),word(add(g('i'),i32(4))))),or(lt(g('best'),i32(8)),ends(g('long')))),[
          set('len',i32(8)),...extend(g('long')),
          when(lt(g('best'),g('len')),[remember(),set('best',g('len')),set('dist',sub(g('i'),g('long')))]),
        ]),set('steps',add(g('steps'),i32(1))),set('long',u32(g('previousLong'),g('long'))),
      ]),
      set('steps',i32(0)),
      loop(and(and(ge(g('p'),g('floor')),ge(g('p'),i32(0))),and(lt(g('steps'),g('shortLimit')),or(lt(g('best'),g('maximum')),eq(g('nearest'),i32(0))))),[
        when(and(and(eq(byte(g('p')),byte(g('i'))),and(eq(byte(add(g('p'),i32(1))),byte(add(g('i'),i32(1)))),eq(byte(add(g('p'),i32(2))),byte(add(g('i'),i32(2)))))),or(eq(g('nearest'),i32(0)),and(ne(g('best'),g('maximum')),ends(g('p'))))),[
          set('len',i32(3)),...extend(g('p')),
          when(eq(g('nearest'),i32(0)),[set('nearest',sub(g('i'),g('p'))),set('near',g('len'))]),
          when(lt(g('best'),g('len')),[remember(),set('best',g('len')),set('dist',sub(g('i'),g('p')))]),
        ]),set('steps',add(g('steps'),i32(1))),set('p',u32(g('previous'),g('p'))),
      ]),
      when(ge(g('best'),i32(3)),[s16(g('lengths'),g('i'),g('best')),s16(g('distances'),g('i'),g('dist'))]),
      s16(g('nearLengths'),g('i'),g('near')),s16(g('nearDistances'),g('i'),g('nearest')),set('i',add(g('i'),i32(1))),
    ]),0x0b,
  ]);
}
const types=[
  [0x60,...vector([[0x7f],[0x7f],[0x7f]]),1,0x7f],
  [0x60,...vector(Array.from({length:4},()=>[0x7f])),0],
  [0x60,...vector(parameters.map(()=>[0x7f])),0],
  [0x60,...vector(matchParameters.map(()=>[0x7f])),0],
];
const bytes=Uint8Array.from([0,97,115,109,1,0,0,0,
  ...section(1,vector(types)),...section(3,vector([[0],[1],[2],[3]])),...section(5,[1,0,1]),
  ...section(7,vector([[...text('memory'),2,0],[...text('parse'),0,2],[...text('matches'),0,3]])),
  ...section(10,vector(functions.map(body=>[...unsigned(body.length),...body]))),
]);
const compiled=new WebAssembly.Module(bytes);
const engine=new WebAssembly.Instance(compiled).exports;
const matcher=new WebAssembly.Instance(compiled).exports;

export function wasmMatches(data, frontier=true, shortLimit=64, longLimit=128, runHash=false) {
  const n=data.length;let used=1024;
  const reserve=(length,unit)=>{used=Math.ceil(used/8)*8;const p=used;used+=length*unit;return p;};
  const pointers={data:reserve(n+8,1),previous:reserve(n,4),heads:reserve(65536,4),previousLong:reserve(n,4),longHeads:reserve(262144,4),lengths:reserve(n+1,2),distances:reserve(n,2),nearLengths:reserve(n,2),nearDistances:reserve(n,2),repeats:reserve(n+1,2),intermediate:frontier?reserve(n*2,4):0};
  if(used>matcher.memory.buffer.byteLength)matcher.memory.grow(Math.ceil((used-matcher.memory.buffer.byteLength)/65536));
  const memory=matcher.memory.buffer;
  new Uint8Array(memory,pointers.data,n+8).fill(0);new Uint8Array(memory,pointers.data,n).set(data);
  for(const [name,length]of [['previous',n],['heads',65536],['previousLong',n],['longHeads',262144]])new Int32Array(memory,pointers[name],length).fill(-1);
  const result={};
  for(const name of ['lengths','distances','nearLengths','nearDistances','repeats']) {const view=new Uint16Array(memory,pointers[name],n+(name==='lengths'||name==='repeats'?1:0));view.fill(0);result[name]=view.subarray(0,n);}
  result.intermediate=frontier?new Uint32Array(memory,pointers.intermediate,n*2):null;
  if(result.intermediate)result.intermediate.fill(0);
  matcher.matches(...matchParameters.map(name=>name==='n'?n:name==='shortLimit'?shortLimit:name==='longLimit'?longLimit:name==='runHash'?+runHash:pointers[name]));
  return result;
}

export function wasmParse(data,found,begin,end,stats,shortcuts,lengthBase,lengthExtra,distanceExtra,distanceCode,log2) {
  const n=end-begin;let used=1024;
  const reserve=(length,unit)=>{used=Math.ceil(used/8)*8;const p=used;used+=length*unit;return p;};
  const pointers={
    data:reserve(n,1),cost:reserve(n+1,8),sizes:reserve(n,2),output:reserve(n,2),
    longLen:reserve(n,2),longDist:reserve(n,2),nearLen:reserve(n,2),nearDist:reserve(n,2),
    nativeLen:reserve(n,2),nativeDist:reserve(n,2),middle:reserve(n*2,4),repeats:reserve(n,2),
    literals:reserve(256,8),lengthPrices:reserve(29,8),distancePrices:reserve(30,8),
    distanceCode:reserve(distanceCode.length,1),lengthBase:reserve(30,2),lengthExtra:reserve(29,1),log2:reserve(log2.length,1),sparse:reserve(6*512,4),
  };
  if(used>engine.memory.buffer.byteLength)engine.memory.grow(Math.ceil((used-engine.memory.buffer.byteLength)/65536));
  const memory=engine.memory.buffer;
  new Uint8Array(memory,pointers.data,n).set(data.subarray(begin,end));
  new Float64Array(memory,pointers.cost,n+1).fill(0);
  for(const [name,source]of [['longLen',found.lengths],['longDist',found.distances],['nearLen',found.nearLengths],['nearDist',found.nearDistances],['nativeLen',found.native?.lengths],['nativeDist',found.native?.distances],['repeats',found.repeats]]) {
    const target=new Uint16Array(memory,pointers[name],n);if(source)target.set(source.subarray(begin,end));else target.fill(0);
  }
  const middle=new Uint32Array(memory,pointers.middle,n*2);if(found.intermediate)middle.set(found.intermediate.subarray(begin*2,end*2));else middle.fill(0);
  new Float64Array(memory,pointers.literals,256).set(Float64Array.from(stats.literal.subarray(0,256),v=>v||14));
  new Float64Array(memory,pointers.lengthPrices,29).set(Float64Array.from(lengthBase,(_,c)=>(stats.literal[c+257]||14)+lengthExtra[c]));
  new Float64Array(memory,pointers.distancePrices,30).set(Float64Array.from(stats.distance,(v,c)=>(v||14)+distanceExtra[c]));
  new Uint8Array(memory,pointers.distanceCode,distanceCode.length).set(distanceCode);
  const bases=new Uint16Array(memory,pointers.lengthBase,30);bases.fill(0);bases.set(lengthBase);
  new Uint8Array(memory,pointers.lengthExtra,29).set(lengthExtra);new Uint8Array(memory,pointers.log2,log2.length).set(log2);
  new Uint32Array(memory,pointers.sparse,6*512).fill(n);
  engine.parse(...parameters.map(name=>name==='n'?n:name==='shortcuts'?+shortcuts:name==='variants'?(found.intermediate?5:found.native?3:2):pointers[name]));
  const sizes=new Uint16Array(memory,pointers.sizes,n),distances=new Uint16Array(memory,pointers.output,n),tokens=[];
  for(let i=0;i<n;) {if(distances[i]){tokens.push(sizes[i],distances[i]);i+=sizes[i];}else {tokens.push(data[begin+i],0);i++;}}
  return tokens;
}
