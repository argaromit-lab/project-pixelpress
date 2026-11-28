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

The encoder evaluates reversible colour representations and PNG filters, then retains the smallest complete PNG. A bounded LZ match search and cost-based DEFLATE parser compete with native zlib. Every custom stream must independently inflate to its exact input before it can be selected.

All choices follow fixed work limits and deterministic tie breaking. Only Node's built-in modules are required; no network, environment-dependent tuning, generated binaries or external code is used.

Local practice score: **718,971 / 1,000,000**, compared with **420,399** for the kit's official fixed-paeth baseline on the same eight images. An independently generated local holdout scored **729,303**, compared with **435,654** for the same baseline. Both runs answered all eight images with exact pixels; a second Node 22 execution of the holdout produced byte-identical files. These are local measurements, not final-draw results or reward claims. Detailed checks and benchmark artifacts are kept in the ignored `.makefun-kit/` directory.

License: MIT.
