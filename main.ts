// Nonogram solver — a single-file entry for make.fun's nonogram-solver-01.
//
// How it works, in brief: every row and column is solved exactly with a
// forward/backward dynamic program over its block clues (any cell every
// consistent placement agrees on is forced), rows and columns are
// propagated to a fixed point, and then probing tries every unknown cell
// both ways — a value that contradicts is ruled out, and cells both
// trials agree on are forced — until nothing moves. Whatever is left is
// settled by a depth-first search that always branches on the most
// constrained line (fewest consistent placements): over that line's
// placements when there are few, over its most balanced cell otherwise.
// All work budgets are counted in line solves and search nodes, never in
// wall-clock time, so two runs on the same set write identical bytes.
//
// Plain JavaScript in a .ts file (no type annotations or other erasable
// syntax), so Node 22 runs it directly as `node main.ts`. Standard
// library only: node:fs and node:path.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Scratch tables shared by the line routines. All calls are sequential
// (never re-entrant), so one set of buffers is enough and no per-call
// allocation happens on the hot path. A line longer than 128 cells or
// with more than 64 blocks falls back to fresh arrays inside the routine.
const SCRATCH_CELLS = 128;
const SCRATCH_BLOCKS = 64;
const scratchEmpty = new Int32Array(SCRATCH_CELLS + 1);
const scratchFore = new Uint8Array((SCRATCH_BLOCKS + 1) * (SCRATCH_CELLS + 1));
const scratchBack = new Uint8Array((SCRATCH_BLOCKS + 1) * (SCRATCH_CELLS + 1));
const scratchForeN = new Float64Array((SCRATCH_BLOCKS + 1) * (SCRATCH_CELLS + 1));
const scratchBackN = new Float64Array((SCRATCH_BLOCKS + 1) * (SCRATCH_CELLS + 1));

/** A puzzle: { w, h, rows, cols } where rows/cols are arrays of block lengths. */
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const first = lines[0].trim().split(/\s+/).map(Number);
  const w = first[0];
  const h = first[1];
  const clue = (line) => {
    const t = line.trim();
    if (t === '0' || t === '') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < h; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < w; x++) cols.push(clue(lines[1 + h + x]));
  return { w, h, rows, cols };
}

/**
 * Solve one line exactly. `cells` holds UNKNOWN / FILLED / EMPTY for each
 * position, `clue` the block lengths. Writes every cell's forced value
 * into `out` and returns true; returns false when no placement of the
 * blocks fits the known cells (a contradiction).
 *
 * Two passes build reachability tables: `fore[j][i]` says the first j
 * blocks fit inside the first i cells, `back[j][i]` says blocks j.. fit
 * inside cells i... A cell can be filled when some block can cover it
 * with both sides reachable, and can be empty when some split of the
 * blocks leaves it out. A cell with exactly one option is forced.
 */
function solveLine(cells, clue, out) {
  const n = cells.length;
  const k = clue.length;
  const W = n + 1;
  const scratchOk = n <= SCRATCH_CELLS && k <= SCRATCH_BLOCKS;
  // Prefix sums of known-empty cells, so "no empty inside [a, b)" is O(1).
  const emptyBefore = scratchOk ? scratchEmpty : new Int32Array(W);
  for (let i = 0; i < n; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;

  const fore = scratchOk ? scratchFore : new Uint8Array((k + 1) * W);
  fore[0] = 1;
  for (let i = 1; i <= n; i++) {
    fore[i] = cells[i - 1] !== FILLED && fore[i - 1] === 1 ? 1 : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 0; i <= n; i++) {
      let ok = 0;
      if (i > 0 && cells[i - 1] !== FILLED && fore[base + i - 1] === 1) ok = 1;
      const s = i - len;
      if (ok === 0 && s >= 0 && noEmpty(s, i)) {
        if (j === 1) {
          if (fore[s] === 1) ok = 1;
        } else if (s >= 1 && cells[s - 1] !== FILLED && fore[prev + s - 1] === 1) {
          ok = 1;
        }
      }
      fore[base + i] = ok;
    }
  }
  if (fore[k * W + n] !== 1) return false;

  const back = scratchOk ? scratchBack : new Uint8Array((k + 1) * W);
  back[k * W + n] = 1;
  for (let i = n - 1; i >= 0; i--) {
    back[k * W + i] = cells[i] !== FILLED && back[k * W + i + 1] === 1 ? 1 : 0;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = n; i >= 0; i--) {
      let ok = 0;
      if (i < n && cells[i] !== FILLED && back[base + i + 1] === 1) ok = 1;
      const e = i + len;
      if (ok === 0 && e <= n && noEmpty(i, e)) {
        if (j === k - 1) {
          if (back[k * W + e] === 1) ok = 1;
        } else if (e < n && cells[e] !== FILLED && back[next + e + 1] === 1) {
          ok = 1;
        }
      }
      back[base + i] = ok;
    }
  }

  for (let c = 0; c < n; c++) {
    if (cells[c] !== UNKNOWN) {
      out[c] = cells[c];
      continue;
    }
    let canEmpty = 0;
    for (let j = 0; j <= k; j++) {
      if (fore[j * W + c] === 1 && back[j * W + c + 1] === 1) {
        canEmpty = 1;
        break;
      }
    }
    let canFill = 0;
    for (let j = 0; j < k && canFill === 0; j++) {
      const len = clue[j];
      const lo = Math.max(0, c - len + 1);
      const hi = Math.min(c, n - len);
      for (let s = lo; s <= hi; s++) {
        const e = s + len;
        if (!noEmpty(s, e)) continue;
        const leftOk =
          j === 0
            ? fore[s] === 1
            : s >= 1 && cells[s - 1] !== FILLED && fore[j * W + s - 1] === 1;
        if (!leftOk) continue;
        const rightOk =
          j === k - 1
            ? back[k * W + e] === 1
            : e < n && cells[e] !== FILLED && back[(j + 1) * W + e + 1] === 1;
        if (rightOk) {
          canFill = 1;
          break;
        }
      }
    }
    if (canFill === 0 && canEmpty === 0) return false;
    out[c] = canFill === 1 && canEmpty === 1 ? UNKNOWN : canFill === 1 ? FILLED : EMPTY;
  }
  return true;
}

/** The block lengths of one solved line of cell values. */
function lineClue(cells) {
  const out = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) {
      run++;
    } else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether a grid with no unknown cell satisfies every row and column clue. */
function verifyGrid(puzzle, grid) {
  const { w, h, rows, cols } = puzzle;
  const buf = new Int8Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) buf[x] = grid[y * w + x];
    if (!sameClue(lineClue(buf.subarray(0, w)), rows[y])) return false;
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) buf[y] = grid[y * w + x];
    if (!sameClue(lineClue(buf.subarray(0, h)), cols[x])) return false;
  }
  return true;
}

/**
 * Propagate line solving to a fixed point. Only lines touched since the
 * last pass are re-solved. `seed` says which lines start dirty: null
 * means every line (a fresh grid), while { r, c } dirties just the row
 * and column of one changed cell, { r, allCols: true } a whole changed
 * row plus every column, and { c, allRows: true } the mirror. When a
 * caller passes `changedOut`, every cell this call newly settles is
 * recorded there in order, and the count is returned as `changed`.
 * Returns 'solved' | 'stuck' | 'contradiction' and the line solves spent.
 */
function propagate(puzzle, grid, workCap, seed, changedOut) {
  const { w, h, rows, cols } = puzzle;
  const rowDirty = new Uint8Array(h);
  const colDirty = new Uint8Array(w);
  if (seed === null || seed === undefined) {
    rowDirty.fill(1);
    colDirty.fill(1);
  } else {
    if (seed.allRows) rowDirty.fill(1);
    else if (seed.r !== undefined && seed.r >= 0) rowDirty[seed.r] = 1;
    if (seed.allCols) colDirty.fill(1);
    else if (seed.c !== undefined && seed.c >= 0) colDirty[seed.c] = 1;
  }
  const line = new Int8Array(Math.max(w, h));
  const out = new Int8Array(Math.max(w, h));
  let work = 0;
  let changed = 0;
  let moved = true;
  const note = (index, value) => {
    grid[index] = value;
    if (changedOut !== null && changedOut !== undefined) {
      changedOut[changed] = index;
    }
    changed++;
  };
  while (moved) {
    moved = false;
    for (let y = 0; y < h; y++) {
      if (rowDirty[y] === 0) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < w; x++) {
        line[x] = grid[y * w + x];
        if (line[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > workCap) return { status: 'stuck', work, changed };
      if (!solveLine(line.subarray(0, w), rows[y], out)) {
        return { status: 'contradiction', work, changed };
      }
      for (let x = 0; x < w; x++) {
        if (out[x] !== line[x]) {
          note(y * w + x, out[x]);
          colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < w; x++) {
      if (colDirty[x] === 0) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < h; y++) {
        line[y] = grid[y * w + x];
        if (line[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > workCap) return { status: 'stuck', work, changed };
      if (!solveLine(line.subarray(0, h), cols[x], out)) {
        return { status: 'contradiction', work, changed };
      }
      for (let y = 0; y < h; y++) {
        if (out[y] !== line[y]) {
          note(y * w + x, out[y]);
          rowDirty[y] = 1;
          moved = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) return { status: 'stuck', work, changed };
  }
  return { status: verifyGrid(puzzle, grid) ? 'solved' : 'contradiction', work, changed };
}

/**
 * Probe a grid to a fixed point: after line solving, every unknown cell
 * is tried filled and empty, each trial propagated from just that
 * cell's row and column. A value that contradicts is ruled out (the
 * other value, with everything its trial proved, is adopted); when
 * neither contradicts, the cells both trials agree on are forced.
 * Passes repeat until a full pass moves nothing. Mutates `grid` and
 * returns 'solved' | 'stuck' | 'contradiction' with the line solves
 * spent — work counted, never wall-clock time, so the result is
 * identical on every run.
 */
function probeGrid(puzzle, grid, workCap) {
  let work = 0;
  const first = propagate(puzzle, grid, workCap, null, null);
  work += first.work;
  if (first.status !== 'stuck') return { status: first.status, work };
  const size = puzzle.w * puzzle.h;
  const changedA = new Int32Array(size);
  const changedB = new Int32Array(size);
  const seen = new Int32Array(size);
  let stamp = 1;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < size; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work >= workCap) return { status: 'stuck', work };
      const y = (cell / puzzle.w) | 0;
      const x = cell % puzzle.w;
      const gridA = grid.slice();
      gridA[cell] = FILLED;
      const ra = propagate(puzzle, gridA, workCap - work, { r: y, c: x }, changedA);
      work += ra.work;
      if (ra.status === 'solved') {
        grid.set(gridA);
        return { status: 'solved', work };
      }
      const gridB = grid.slice();
      gridB[cell] = EMPTY;
      const rb = propagate(puzzle, gridB, workCap - work, { r: y, c: x }, changedB);
      work += rb.work;
      if (rb.status === 'solved' && ra.status === 'contradiction') {
        grid.set(gridB);
        return { status: 'solved', work };
      }
      if (ra.status === 'contradiction' && rb.status === 'contradiction') {
        return { status: 'contradiction', work };
      }
      let changed = false;
      if (ra.status === 'contradiction') {
        grid[cell] = EMPTY;
        for (let i = 0; i < rb.changed; i++) grid[changedB[i]] = gridB[changedB[i]];
        changed = true;
      } else if (rb.status === 'contradiction') {
        grid[cell] = FILLED;
        for (let i = 0; i < ra.changed; i++) grid[changedA[i]] = gridA[changedA[i]];
        changed = true;
      } else {
        stamp++;
        for (let i = 0; i < ra.changed; i++) seen[changedA[i]] = stamp;
        for (let i = 0; i < rb.changed; i++) {
          const idx = changedB[i];
          if (seen[idx] === stamp && grid[idx] === UNKNOWN && gridA[idx] === gridB[idx]) {
            grid[idx] = gridA[idx];
            changed = true;
          }
        }
        if (changed) {
          const r = propagate(puzzle, grid, workCap - work, null, null);
          work += r.work;
          if (r.status !== 'stuck') return { status: r.status, work };
        }
      }
      if (changed) moved = true;
      if (work >= workCap) return { status: 'stuck', work };
    }
  }
  return { status: 'stuck', work };
}

/**
 * Count the placements of `clue` on `cells` that fit the known cells,
 * saturating at `cap`. Same forward/backward tables as solveLine, but
 * counting instead of deciding.
 */
function countPlacements(cells, clue, cap) {
  const n = cells.length;
  const k = clue.length;
  const W = n + 1;
  const scratchOk = n <= SCRATCH_CELLS && k <= SCRATCH_BLOCKS;
  const emptyBefore = scratchOk ? scratchEmpty : new Int32Array(W);
  for (let i = 0; i < n; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const add = (a, b) => {
    const s = a + b;
    return s >= cap ? cap : s;
  };
  const fore = scratchOk ? scratchForeN : new Float64Array((k + 1) * W);
  fore[0] = 1;
  for (let i = 1; i <= n; i++) {
    fore[i] = cells[i - 1] !== FILLED && fore[i - 1] > 0 ? fore[i - 1] : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 0; i <= n; i++) {
      let total = 0;
      if (i > 0 && cells[i - 1] !== FILLED) total = add(total, fore[base + i - 1]);
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) {
          total = add(total, fore[s]);
        } else if (s >= 1 && cells[s - 1] !== FILLED) {
          total = add(total, fore[prev + s - 1]);
        }
      }
      fore[base + i] = total;
    }
  }
  return fore[k * W + n];
}

/**
 * For one line, how many of its consistent placements (saturating at
 * `cap`) fill each cell. Used only on the single line chosen to branch
 * on, so the extra work is spent once per search node.
 */
function fillCounts(cells, clue, cap) {
  const n = cells.length;
  const k = clue.length;
  const W = n + 1;
  const scratchOk = n <= SCRATCH_CELLS && k <= SCRATCH_BLOCKS;
  const emptyBefore = scratchOk ? scratchEmpty : new Int32Array(W);
  for (let i = 0; i < n; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const capped = (v) => (v >= cap ? cap : v);
  const fore = scratchOk ? scratchForeN : new Float64Array((k + 1) * W);
  const back = scratchOk ? scratchBackN : new Float64Array((k + 1) * W);
  fore[0] = 1;
  for (let i = 1; i <= n; i++) {
    fore[i] = cells[i - 1] !== FILLED && fore[i - 1] > 0 ? fore[i - 1] : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 0; i <= n; i++) {
      let total = 0;
      if (i > 0 && cells[i - 1] !== FILLED) total += fore[base + i - 1];
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) total += fore[s];
        else if (s >= 1 && cells[s - 1] !== FILLED) total += fore[prev + s - 1];
      }
      fore[base + i] = capped(total);
    }
  }
  back[k * W + n] = 1;
  for (let i = n - 1; i >= 0; i--) {
    back[k * W + i] = cells[i] !== FILLED && back[k * W + i + 1] > 0 ? back[k * W + i + 1] : 0;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = n; i >= 0; i--) {
      let total = 0;
      if (i < n && cells[i] !== FILLED) total += back[base + i + 1];
      const e = i + len;
      if (e <= n && noEmpty(i, e)) {
        if (j === k - 1) total += back[k * W + e];
        else if (e < n && cells[e] !== FILLED) total += back[next + e + 1];
      }
      back[base + i] = capped(total);
    }
  }
  const total = fore[k * W + n];
  const counts = new Float64Array(n);
  for (let c = 0; c < n; c++) {
    if (cells[c] !== UNKNOWN) continue;
    let sum = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      const lo = Math.max(0, c - len + 1);
      const hi = Math.min(c, n - len);
      for (let s = lo; s <= hi; s++) {
        const e = s + len;
        if (!noEmpty(s, e)) continue;
        const before =
          j === 0
            ? fore[s]
            : s >= 1 && cells[s - 1] !== FILLED
              ? fore[j * W + s - 1]
              : 0;
        if (before === 0) continue;
        const after =
          j === k - 1
            ? back[k * W + e]
            : e < n && cells[e] !== FILLED
              ? back[(j + 1) * W + e + 1]
              : 0;
        if (after === 0) continue;
        sum += before * after;
        if (sum >= cap) {
          sum = cap;
          break;
        }
      }
      if (sum >= cap) break;
    }
    counts[c] = sum;
  }
  return { total, counts };
}

/**
 * List every placement of `clue` on `cells` that fits the known cells,
 * as one FILLED/EMPTY array per placement, in order of increasing block
 * starts. Returns null when there are more than `limit` placements, and
 * [] when none fits. The caller only asks for lines already counted as
 * having few placements, so the list stays short.
 */
function enumeratePlacements(cells, clue, limit) {
  const n = cells.length;
  const k = clue.length;
  const results = [];
  const cur = new Int8Array(n);
  if (k === 0) {
    for (let i = 0; i < n; i++) if (cells[i] === FILLED) return [];
    return [new Int8Array(n).fill(EMPTY)];
  }
  const rec = (j, pos) => {
    if (results.length > limit) return;
    if (j === k) {
      for (let i = pos; i < n; i++) if (cells[i] === FILLED) return;
      for (let i = pos; i < n; i++) cur[i] = EMPTY;
      results.push(cur.slice());
      return;
    }
    const len = clue[j];
    let span = 0;
    for (let t = j; t < k; t++) span += clue[t] + 1;
    span -= 1;
    const lastStart = n - span;
    for (let s = pos; s <= lastStart; s++) {
      let ok = true;
      for (let i = pos; i < s; i++) {
        if (cells[i] === FILLED) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
      for (let i = s; i < s + len; i++) {
        if (cells[i] === EMPTY) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (j < k - 1 && cells[s + len] === FILLED) continue;
      for (let i = pos; i < s; i++) cur[i] = EMPTY;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      if (j === k - 1) {
        let tailOk = true;
        for (let i = s + len; i < n; i++) {
          if (cells[i] === FILLED) {
            tailOk = false;
            break;
          }
        }
        if (!tailOk) continue;
        for (let i = s + len; i < n; i++) cur[i] = EMPTY;
        results.push(cur.slice());
        if (results.length > limit) return;
      } else {
        cur[s + len] = EMPTY;
        rec(j + 1, s + len + 1);
        if (results.length > limit) return;
      }
    }
  };
  rec(0, 0);
  return results.length > limit ? null : results;
};

/** Branching over whole lines stops being useful past this many placements. */
const LINE_BRANCH_LIMIT = 96;

/**
 * Pick what to branch on: the line with the fewest consistent placements
 * (most constrained first). When that line has few placements, branch
 * over the placements themselves — one whole line per branch, so each
 * step settles many cells at once. When even the tightest line has many
 * placements, fall back to a single cell: the one in that line whose
 * fill share is closest to a half (most balanced split). Returns null
 * when the grid has no unknown cell left.
 */
function pickBranch(puzzle, grid) {
  const { w, h, rows, cols } = puzzle;
  const CAP = LINE_BRANCH_LIMIT + 1;
  const line = new Int8Array(Math.max(w, h));
  let best = null;
  const consider = (isRow, idx, clue, len) => {
    let unknown = 0;
    for (let i = 0; i < len; i++) {
      line[i] = isRow ? grid[idx * w + i] : grid[i * w + idx];
      if (line[i] === UNKNOWN) unknown++;
    }
    if (unknown === 0) return;
    const total = countPlacements(line.subarray(0, len), clue, CAP);
    if (total <= 1) return;
    if (
      best === null ||
      total < best.total ||
      (total === best.total && unknown < best.unknown)
    ) {
      best = { isRow, idx, clue, len, total, unknown };
    }
  };
  for (let y = 0; y < h; y++) consider(true, y, rows[y], w);
  for (let x = 0; x < w; x++) consider(false, x, cols[x], h);
  if (best === null) return null;
  for (let i = 0; i < best.len; i++) {
    line[i] = best.isRow ? grid[best.idx * w + i] : grid[i * w + best.idx];
  }
  if (best.total <= LINE_BRANCH_LIMIT) {
    const placements = enumeratePlacements(line.subarray(0, best.len), best.clue, LINE_BRANCH_LIMIT);
    if (placements !== null && placements.length >= 1) {
      return { kind: 'line', isRow: best.isRow, idx: best.idx, len: best.len, placements };
    }
  }
  const stats = fillCounts(line.subarray(0, best.len), best.clue, CAP);
  let cell = -1;
  let cellScore = Infinity;
  let cellValue = FILLED;
  for (let i = 0; i < best.len; i++) {
    if (line[i] !== UNKNOWN) continue;
    const share = stats.counts[i] / stats.total;
    const balance = Math.abs(share - 0.5);
    if (balance < cellScore) {
      cellScore = balance;
      cell = i;
      cellValue = share >= 0.5 ? FILLED : EMPTY;
    }
  }
  if (cell < 0) return null;
  const index = best.isRow ? best.idx * w + cell : cell * w + best.idx;
  return { kind: 'cell', index, value: cellValue };
}

/**
 * Solve one puzzle. Probing first (each unknown cell tried both ways)
 * settles nearly everything on these drawn grids; the depth-first
 * search then only has a small remainder to finish. The probe budget
 * is counted in line solves and the node budget in search nodes, so the
 * result never depends on timing. When a budget runs out the best
 * available answer is the grid probing reached (unknown cells written
 * empty): still a valid grid, just unlikely to score.
 */
function solvePuzzle(puzzle, nodeBudget, probeWorkCap) {
  const start = new Int8Array(puzzle.w * puzzle.h);
  const opened = probeGrid(puzzle, start, probeWorkCap);
  const fallback = start.slice();
  let nodes = 0;
  let solvedGrid = null;

  function dfs(grid, seed) {
    if (nodes >= nodeBudget || solvedGrid !== null) return;
    nodes++;
    const step = propagate(puzzle, grid, 1000000, seed, null);
    if (step.status === 'contradiction') return;
    if (step.status === 'solved') {
      solvedGrid = grid;
      return;
    }
    const branch = pickBranch(puzzle, grid);
    if (branch === null) return;
    if (branch.kind === 'line') {
      for (const placement of branch.placements) {
        const next = grid.slice();
        for (let i = 0; i < branch.len; i++) {
          next[branch.isRow ? branch.idx * puzzle.w + i : i * puzzle.w + branch.idx] = placement[i];
        }
        dfs(next, branch.isRow ? { r: branch.idx, allCols: true } : { c: branch.idx, allRows: true });
        if (solvedGrid !== null || nodes >= nodeBudget) return;
      }
      return;
    }
    const other = branch.value === FILLED ? EMPTY : FILLED;
    for (const value of [branch.value, other]) {
      const next = grid.slice();
      next[branch.index] = value;
      dfs(next, { r: (branch.index / puzzle.w) | 0, c: branch.index % puzzle.w });
      if (solvedGrid !== null || nodes >= nodeBudget) return;
    }
  }

  if (opened.status === 'solved') {
    solvedGrid = start;
  } else if (opened.status === 'stuck') {
    dfs(start, null);
  }
  return {
    grid: solvedGrid !== null ? solvedGrid : fallback,
    solved: solvedGrid !== null,
    nodes,
    probeWork: opened.work,
  };
}

/** solution.txt's text for a grid: '#' filled, '.' anything else. */
function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.h; y++) {
    let row = '';
    for (let x = 0; x < puzzle.w; x++) {
      row += grid[y * puzzle.w + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// One run answers every instance in the input directory. The whole set
// shares one deterministic probe budget (line solves) and one node
// budget (search nodes), each split evenly: a puzzle that needs less
// leaves its share for the ones after it. Instance order is the sorted
// directory order, so the split is the same every run.
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const TOTAL_NODE_BUDGET = 1200;
const PER_PUZZLE_NODE_CAP = 300;
const TOTAL_PROBE_BUDGET = 2500000;
const PER_PUZZLE_PROBE_CAP = 400000;

let nodesLeft = TOTAL_NODE_BUDGET;
let probeLeft = TOTAL_PROBE_BUDGET;
for (const id of readdirSync(INPUT_DIR).sort()) {
  const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
  const puzzle = parsePuzzle(text);
  const share = Math.min(PER_PUZZLE_NODE_CAP, nodesLeft);
  const probeShare = Math.min(PER_PUZZLE_PROBE_CAP, probeLeft);
  const result = solvePuzzle(puzzle, share, probeShare);
  nodesLeft -= result.nodes;
  probeLeft -= result.probeWork;
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, result.grid));
}
