# Pixelpress

[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/argaromit-lab/project-pixelpress/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/argaromit-lab/project-pixelpress/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

An original, deterministic lossless PNG encoder for the [make.fun screenshot compression bounty](https://make.fun/bounty/png-squeeze-01-run-20261127), built for @push-limits.

Run with Node 22.18 or later, without installing dependencies:

```sh
node main.ts
```

Reads `/input/i001/image.png` through `/input/i008/image.png` and writes each exact image to `/output/<id>/image.png`. For local use, supply input and output directories as the first two arguments. Transparency, including the RGB values of fully transparent pixels, is preserved. PNG bit depth remains 8.

The encoder evaluates reversible colour representations and PNG filters, then retains the smallest complete PNG. Native zlib screens all five fixed filters, cached adaptive sum/pair filters and one 16-row band search. An original DEFLATE encoder optimizes the single best screened stream using bounded three-byte/eight-byte match indexes, run-tail-aware hashing, intermediate match alternatives, native match hints, minimum-cost parsing and token-statistic Huffman block splitting. The match finder and parser run in WebAssembly assembled at startup from the original JavaScript source; no binary, compiler or dependency is needed. The complete PNG size determines the winner, including palette and transparency overhead.

All choices follow fixed work limits and deterministic tie breaking: one custom stream, 64 short-prefix probes and 256 long-prefix probes per position, one global cost-parser iteration and one local reparse using the statistical distributions discovered by token-based block splitting. Token-aligned local spans remain bounded to about 256 KiB. Exact Huffman headers, symbol frequencies and extra-bit widths price trial blocks without writing and discarding their complete payloads. Every local span and the final stream retain their smaller existing alternatives. Run-tail hashing still verifies input bytes exactly. Global models span 262,144 bytes, and the production block splitter uses a 128-token grid and at most six levels. Only Node's built-in modules are required; no network, environment-dependent tuning, precompiled binaries or external code is used.

Local practice score: **782,500 / 1,000,000**, versus **420,399** for the kit's official fixed-paeth baseline on the same eight images. All eight images pass the kit's independent exact-pixel decoder and scorer. These are local measurements, not final-draw results or reward claims. The prior s10 candidate reached practice 786,361 locally but its submitted server execution exceeded the 60-second wall budget and was rejected; its higher local score is not the shipped result.

A cold Node 22.23.4 Linux execution with one CPU, 512 MiB RAM, no swap or network, 64 processes and read-only source/input completes the practice set in **23.46 seconds**. The smaller search budget removes per-row brute-force probes, context lookahead, three of the four band searches and the second custom stream. The entry never reads a clock or varies its search by the environment. Host speed and unseen inputs can still change wall time.

The DEFLATE and WASM implementations retain the prior exact-match and adversarial verification; this repair changes the fixed search allocation in the entrypoint. **`s12` is the production default**. The older stages remain explicitly selectable for A/B reproduction, including the server-timeout `s10` and the locally over-budget `s8`; they are diagnostic alternatives. Commands, rejection evidence and repair benchmarks are kept in the ignored `.makefun-kit/repair-*` files; prior checkpoint evidence remains in `.makefun-kit/next-*` and `.makefun-kit/checkpoint-*`.

License: MIT.
