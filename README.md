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

The encoder evaluates reversible colour representations and PNG filters, then retains the smallest complete PNG. Native zlib screens fixed, adaptive and multi-row band filters. An original DEFLATE encoder optimizes the two most promising distinct streams using bounded three-byte/eight-byte match indexes, intermediate match alternatives, native match hints, minimum-cost parsing and token-statistic Huffman block splitting. The match finder and parser run in WebAssembly assembled at startup from the original JavaScript source; no binary, compiler or dependency is needed. The complete PNG size determines the winner, including palette and transparency overhead.

All choices follow fixed work limits and deterministic tie breaking: two screened streams, three cost-parser iterations for the first stream and one for the second, 64 short-prefix probes and 128 long-prefix probes per position. Parsing alternates statistical and integer Huffman costs and retains the best exact encoded block. Row-band probes use heights 8, 16, 24 and 32; block-split search uses a fixed 128-token grid and at most six levels. Dominated match alternatives are skipped without changing the optimum for the retained choices. Only Node's built-in modules are required; no network, environment-dependent tuning, precompiled binaries or external code is used.

Local practice score: **773,737 / 1,000,000**, compared with **769,926** for the previous committed encoder and **420,399** for the kit's official fixed-paeth baseline on the same eight images. Fresh Node 22.23.4 Linux executions with one CPU, 512 MiB, no network and read-only source/input took **44.4 seconds** on practice and **51.2 seconds** on an independent synthetic holdout. That holdout scored **773,380**, versus the previous encoder's **770,181** and its house baseline **435,654**. All 16 images pass the kit's independent exact-pixel checker. Seventy boundary, noise, run, periodic, sparse and distant-match DEFLATE cases pass exact inflation and repeat-byte checks for each new backend configuration; the equivalent backend also matches the original JavaScript encoder byte for byte. Ten PNG stress images, all five incoming filters and three malformed-input checks pass. The **>850,000 target remains unreached**; the refreshed public leader scores 836,741, with private source. These are local measurements, not final-draw results or reward claims, and unseen inputs can change runtime. Detailed checks and benchmark artifacts are kept in the ignored `.makefun-kit/` directory.

The production entrypoint also passes two runs per dataset in four fresh containers. Each pair is byte-identical and passes the independent pixel checker. Wall time including Docker startup was 44.9–49.2 seconds on practice and 50.4–54.5 seconds on holdout.

License: MIT.
