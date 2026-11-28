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

The encoder evaluates reversible colour representations and PNG filters, then retains the smallest complete PNG. Native zlib screens the candidates, and an original DEFLATE encoder optimizes the two most promising filtered streams using bounded three-byte/eight-byte match indexes, cost-based parsing and local Huffman blocks. The complete PNG size determines the winner, including palette and transparency overhead.

All choices follow fixed work limits and deterministic tie breaking. Only Node's built-in modules are required; no network, environment-dependent tuning, generated binaries or external code is used.

Local practice score: **734,729 / 1,000,000**, compared with **702,680** for the previous encoder and **420,399** for the kit's official fixed-paeth baseline on the same eight images. All eight answers were exact and byte-identical in two fresh Node 22.23.4 Linux executions with one CPU and 512 MiB; those runs took 52.4 and 54.7 seconds. This remains below the 870,000 optimization target. It is a local practice measurement, not a final-draw result or reward claim. Detailed checks and benchmark artifacts are kept in the ignored `.makefun-kit/` directory.

License: MIT.
