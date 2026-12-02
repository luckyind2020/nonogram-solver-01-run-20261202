# Nonogram Solver

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-7c3aed)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22%2B-339933)](https://nodejs.org/)

A single-file nonogram (paint-by-numbers) solver written for the
[make.fun bounty "Build the best nonogram solver, 2 December 2026"](https://make.fun/bounty/nonogram-solver-01-run-20261202).
One run answers a whole set of 10 puzzles within the shared 60-second
wall budget, deterministically: two runs on the same set write identical
bytes.

## How it works

- **Exact line solving.** Every row and column is solved with a
  forward/backward dynamic program over its block clues: any cell every
  consistent placement agrees on is forced. Rows and columns propagate
  to a fixed point, re-solving only lines touched since the last pass.
- **Probing.** Every unknown cell is tried filled and empty, each trial
  propagated from just that cell's row and column. A value that
  contradicts is ruled out; cells both trials agree on are forced.
  Passes repeat until nothing moves.
- **Search.** Whatever is left is settled by depth-first search that
  branches on the most constrained line (fewest consistent placements):
  over that line's placements when there are few, over its most
  balanced cell otherwise.
- **Deterministic budgets.** Probing is budgeted in line solves and
  search in nodes — never in wall-clock time — so the output never
  depends on timing.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Each instance under `<input>/<id>/puzzle.txt` (width and height, then
one line of block lengths per row and per column) gets an answer at
`<output>/<id>/solution.txt`: one line per row, `#` filled and `.`
empty.

## Practice set

On the kit's practice set the solver answers 6 of 10 puzzles
(i001–i006), scoring 6000/10000 — three times the house baseline
line-guess 1.0.0 (2000/10000) — in about 13 seconds for the whole set.
The four 60–70 puzzles resist line solving and probing almost entirely
(their tightest lines still have tens of thousands of placements) and
are left as best-effort partial grids.

## License

MIT — see [LICENSE](LICENSE).
