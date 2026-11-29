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

The encoder evaluates reversible colour representations and PNG filters, then retains the smallest complete PNG. Native zlib screens fixed, adaptive, multi-row band and context filters. Adaptive filters reuse the already computed fixed-filter buffers. For rich-colour and RGBA forms, the context search prices four-row stripes with eight following rows and the preceding dictionary. An original DEFLATE encoder optimizes the two most promising distinct streams using bounded three-byte/eight-byte match indexes, run-tail-aware hashing, intermediate match alternatives, native match hints, minimum-cost parsing and token-statistic Huffman block splitting. The match finder and parser run in WebAssembly assembled at startup from the original JavaScript source; no binary, compiler or dependency is needed. The complete PNG size determines the winner, including palette and transparency overhead.

All choices follow fixed work limits and deterministic tie breaking: two screened streams, three cost-parser iterations for the first stream and one for the second, 64 short-prefix probes and 256 long-prefix probes per position. Run-tail hashing uses the repeat length and following bytes to distinguish otherwise identical flat prefixes; every resulting match still compares input bytes exactly. Parsing alternates statistical and integer Huffman costs over 262,144-byte model spans and retains the best exact encoded block. Row-band probes use heights 8, 16, 24 and 32; block-split search uses a fixed 128-token grid and at most six levels. Dominated match alternatives are skipped without changing the optimum for the retained choices. Only Node's built-in modules are required; no network, environment-dependent tuning, precompiled binaries or external code is used.

Local practice score: **785,264 / 1,000,000**, compared with **773,737** for the previous committed encoder and **420,399** for the kit's official fixed-paeth baseline on the same eight images. The existing independent synthetic holdout scores **782,690**, versus **773,380** before this upgrade and its house baseline **435,654**. A third synthetic set, generated before final candidate selection and not used to tune this continuation, scores **805,418**, versus **790,687** before the upgrade and its house baseline **358,467**. All 24 images pass the kit's independent exact-pixel decoder and scorer. These are local measurements, not final-draw results or reward claims; the practice score remains below the refreshed public leader's **836,741**, whose source is private, and the **>850,000 target remains unreached**.

The production entrypoint passes two runs per dataset in six fresh Node 22.23.4 Linux containers with one CPU, 512 MiB RAM, no swap or network, 64 processes, read-only source/input and an enforced 60-second process timeout. Each pair is byte-identical. Process times were **45.27-47.37 seconds** on practice, **53.28-54.60 seconds** on holdout and **31.13-31.65 seconds** on the third set; Docker startup increases the slowest wall time to **55.01 seconds**. The holdout leaves about 5.4 seconds of execution margin; unseen inputs can change runtime. Larger context-search variants were rejected because they exceeded the wall budget.

Five local stress suites pass: 16 stored candidate images and 16 H0 anchor images; 48 H0 DEFLATE edge cases; 85 run-aware DEFLATE cases with **3,456,020** individually verified matches; 96 cached-filter comparisons and six PNG cases; 40 context-filter round trips and 20 complete PNG cases; and ten additional PNG stress images, all five incoming filters and three malformed-input checks. The previous `w7` and new `s6` stages remain explicitly selectable through the encoder API for A/B reproduction; `s6` is the production default. Detailed commands, source hashes, checks and benchmark artifacts are kept in the ignored `.makefun-kit/checkpoint-*` files.

License: MIT.
