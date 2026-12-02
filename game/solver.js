// Nonogram solver — written from scratch for the make.fun "Build the best nonogram
// solver" bounty. Pure logic, no dependencies, deterministic: the same puzzle always
// yields the same solution, with no randomness and no wall-clock input to any decision.
//
// Method
// ------
// 1. Line solving by exact forward/backward dynamic programming over a line's block
//    clues, against the cells already known. For every cell it decides whether it can
//    be filled, can be empty, or must be one of them, in O(blocks * length) time.
// 2. Propagation to a fixed point with a worklist: only lines touching a changed cell
//    are solved again.
// 3. Probing: try one value for a well-chosen unknown cell, propagate, and keep the
//    opposite value when the try contradicts.
// 4. Depth-first search branching on the whole placements of the line with the
//    fewest placements (never on a single cell), with propagation at every node and a
//    deterministic node budget, so the search order — and therefore the answer — is
//    fixed for a given puzzle.
//
// Cell values: -1 unknown, 0 empty, 1 filled.

export const UNKNOWN = -1;
export const EMPTY = 0;
export const FILLED = 1;

/** Parse puzzle.txt: "<width> <height>", then height row clues, then width column clues. */
export function parsePuzzle(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const head = lines[0].trim().split(/\s+/).map(Number);
  const width = head[0];
  const height = head[1];
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('puzzle.txt: bad size line "' + lines[0] + '"');
  }
  const clueOf = (line) => {
    const t = (line ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clueOf(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clueOf(lines[1 + height + x]));
  return { width, height, rows, cols };
}

/** Block lengths of one line of booleans (true = filled). */
export function clueOfLine(cells) {
  const out = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i]) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

/** Clues of a whole grid (row-major, true = filled). */
export function cluesOfGrid(cells, width, height) {
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clueOfLine(cells.slice(y * width, (y + 1) * width)));
  for (let x = 0; x < width; x++) {
    const col = [];
    for (let y = 0; y < height; y++) col.push(cells[y * width + x]);
    cols.push(clueOfLine(col));
  }
  return { rows, cols };
}

/** Render a grid as solution.txt: one line a row of '#' / '.', newline after each row. */
export function gridText(puzzle, grid) {
  const { width, height } = puzzle;
  let out = '';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out += grid[y * width + x] === FILLED ? '#' : '.';
    out += '\n';
  }
  return out;
}

/** True when every row and column clue is satisfied by the (fully known) grid. */
export function verifyGrid(puzzle, grid) {
  const { width, height, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < height; y++) {
    if (!same(clueOfLine(grid.slice(y * width, (y + 1) * width).map((v) => v === FILLED)), rows[y])) return false;
  }
  for (let x = 0; x < width; x++) {
    const col = [];
    for (let y = 0; y < height; y++) col.push(grid[y * width + x] === FILLED);
    if (!same(clueOfLine(col), cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Line solver: exact DP over one line.
// ---------------------------------------------------------------------------

/**
 * Scratch state for one line solve, reused across calls so solving never
 * allocates. Sized for lines up to 70 cells with up to 70 blocks.
 */
class LineScratch {
  constructor() {
    this.n = 70;
    this.k = 70;
    this.prefF = new Int16Array(71); // known-filled prefix counts
    this.prefE = new Int16Array(71); // known-empty prefix counts
    this.fwd = new Uint8Array(70 * 71); // fwd[i*n+p]: block i starts at p, blocks 0..i placed
    this.bwd = new Uint8Array(70 * 71); // bwd[i*n+p]: block i starts at p, blocks i..k-1 placed
    this.fillOk = new Uint8Array(71); // cell can be filled in some placement
    this.emptyOk = new Uint8Array(71); // cell can be empty in some placement
    this.diff = new Int16Array(72);
    this.before = new Uint8Array(71); // before[i][c] flattened per i below
    this.after = new Uint8Array(71);
    this.beforeTab = new Uint8Array(71 * 71); // beforeTab[i*(n+1)+c]
    this.afterTab = new Uint8Array(71 * 71); // afterTab[i*(n+1)+c]
  }
}

/**
 * Solve one line in place.
 * @param {Int8Array} cells length n, values -1/0/1
 * @param {number[]} clue block lengths
 * @param {LineScratch} s reusable scratch
 * @returns {{status: 'ok'|'contradiction', changed: number[]}} changed = indices set by this call
 */
export function solveLine(cells, clue, s) {
  const n = cells.length;
  const k = clue.length;
  const changed = [];

  // Empty clue: the whole line is empty.
  if (k === 0) {
    for (let i = 0; i < n; i++) {
      if (cells[i] === FILLED) return { status: 'contradiction', changed };
      if (cells[i] === UNKNOWN) {
        cells[i] = EMPTY;
        changed.push(i);
      }
    }
    return { status: 'ok', changed };
  }

  // Prefix counts of known filled / known empty.
  const prefF = s.prefF;
  const prefE = s.prefE;
  prefF[0] = 0;
  prefE[0] = 0;
  for (let i = 0; i < n; i++) {
    prefF[i + 1] = prefF[i] + (cells[i] === FILLED ? 1 : 0);
    prefE[i + 1] = prefE[i] + (cells[i] === EMPTY ? 1 : 0);
  }

  // canStart(i, p): block i may start at p.
  const canStart = (i, p) => {
    const b = clue[i];
    if (p + b > n) return false;
    if (prefE[p + b] - prefE[p] !== 0) return false; // a known-empty inside the block
    if (p > 0 && cells[p - 1] === FILLED) return false; // separator before must be empty-able
    if (p + b < n && cells[p + b] === FILLED) return false; // separator after must be empty-able
    return true;
  };

  const fwd = s.fwd;
  const bwd = s.bwd;
  // Forward table.
  for (let p = 0; p < n; p++) fwd[p] = canStart(0, p) && prefF[p] === 0 ? 1 : 0;
  for (let i = 1; i < k; i++) {
    const bPrev = clue[i - 1];
    const row = i * n;
    const prevRow = (i - 1) * n;
    let qBest = -1;
    let qScan = 0;
    for (let p = 0; p < n; p++) {
      const qMax = p - bPrev - 1; // need q + bPrev < p
      while (qScan <= qMax) {
        if (fwd[prevRow + qScan]) qBest = qScan;
        qScan++;
      }
      let ok = 0;
      if (qBest >= 0 && canStart(i, p)) {
        // Gap cells (qBest+bPrev, p) must hold no known-filled cell.
        if (prefF[p - 1] - prefF[qBest + bPrev + 1] === 0) ok = 1;
      }
      fwd[row + p] = ok;
    }
  }
  // Backward table.
  const last = k - 1;
  for (let p = 0; p < n; p++) {
    bwd[last * n + p] = canStart(last, p) && prefF[n] - prefF[p + clue[last]] === 0 ? 1 : 0;
  }
  for (let i = k - 2; i >= 0; i--) {
    const b = clue[i];
    const row = i * n;
    const nextRow = (i + 1) * n;
    let rBest = -1;
    let rScan = n - 1;
    for (let p = n - 1; p >= 0; p--) {
      const rMin = p + b + 1; // need r > p + b
      while (rScan >= rMin) {
        if (bwd[nextRow + rScan]) rBest = rScan;
        rScan--;
      }
      let ok = 0;
      if (rBest >= 0 && canStart(i, p)) {
        // Gap cells (p+b, rBest) must hold no known-filled cell.
        if (prefF[rBest] - prefF[p + b + 1] === 0) ok = 1;
      }
      bwd[row + p] = ok;
    }
  }

  // Feasibility: some placement of the last block with nothing filled after it.
  let feasible = false;
  for (let p = 0; p < n; p++) {
    if (fwd[last * n + p] && prefF[n] - prefF[p + clue[last]] === 0) {
      feasible = true;
      break;
    }
  }
  if (!feasible) return { status: 'contradiction', changed };

  // Cells that can be filled: union of [p, p+b[i]) over (i, p) with fwd && bwd.
  const fillOk = s.fillOk;
  const diff = s.diff;
  for (let i = 0; i <= n; i++) diff[i] = 0;
  for (let i = 0; i < k; i++) {
    const b = clue[i];
    for (let p = 0; p < n; p++) {
      if (fwd[i * n + p] && bwd[i * n + p]) {
        diff[p]++;
        diff[p + b]--;
      }
    }
  }
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += diff[c];
    fillOk[c] = run > 0 ? 1 : 0;
  }

  // Cells that can be empty: split the blocks into those placed before c and
  // those placed after c, for some split point i.
  const emptyOk = s.emptyOk;
  const beforeTab = s.beforeTab;
  const afterTab = s.afterTab;
  // beforeTab[i*(n+1)+c]: first i blocks fit inside [0, c).
  for (let c = 0; c <= n; c++) beforeTab[c] = prefF[c] === 0 ? 1 : 0;
  for (let i = 1; i <= k; i++) {
    const bPrev = clue[i - 1];
    const row = i * (n + 1);
    const prevRow = (i - 1) * n;
    let qBest = -1;
    let qScan = 0;
    for (let c = 0; c <= n; c++) {
      const qMax = c - bPrev; // need q + bPrev <= c
      while (qScan <= qMax && qScan < n) {
        if (fwd[prevRow + qScan]) qBest = qScan;
        qScan++;
      }
      let ok = 0;
      if (qBest >= 0 && prefF[c] - prefF[qBest + bPrev] === 0) ok = 1;
      beforeTab[row + c] = ok;
    }
  }
  // afterTab[i*(n+1)+c]: blocks i..k-1 fit inside (c, n).
  for (let c = 0; c <= n; c++) afterTab[k * (n + 1) + c] = prefF[n] - prefF[Math.min(c + 1, n)] === 0 ? 1 : 0;
  for (let i = k - 1; i >= 0; i--) {
    const row = i * (n + 1);
    const brow = i * n; // bwd row i: block i starts at p, blocks i..k-1 placed
    let rBest = -1;
    let rScan = n - 1;
    for (let c = n; c >= 0; c--) {
      const rMin = c + 1; // need p >= c+1
      while (rScan >= rMin) {
        if (bwd[brow + rScan]) rBest = rScan;
        rScan--;
      }
      let ok = 0;
      if (rBest >= 0 && prefF[rBest] - prefF[Math.min(c + 1, n)] === 0) ok = 1;
      afterTab[row + c] = ok;
    }
  }
  for (let c = 0; c < n; c++) {
    let ok = 0;
    for (let i = 0; i <= k; i++) {
      if (beforeTab[i * (n + 1) + c] && afterTab[i * (n + 1) + c]) {
        ok = 1;
        break;
      }
    }
    emptyOk[c] = ok;
  }

  // Apply forced cells.
  for (let c = 0; c < n; c++) {
    if (cells[c] !== UNKNOWN) continue;
    if (!fillOk[c] && !emptyOk[c]) return { status: 'contradiction', changed };
    if (!fillOk[c]) {
      cells[c] = EMPTY;
      changed.push(c);
    } else if (!emptyOk[c]) {
      cells[c] = FILLED;
      changed.push(c);
    }
  }
  return { status: 'ok', changed };
}

/**
 * Enumerate the placements of one line consistent with its known cells, at most
 * `cap` of them, in start-ascending order. Each placement is an array of the
 * cells the line takes (length n, 0/1).
 */
function enumeratePlacements(cells, clue, s, cap) {
  const n = cells.length;
  const k = clue.length;
  const out = [];
  if (k === 0) {
    out.push(new Int8Array(n).fill(EMPTY));
    return out;
  }
  // Reuse the forward/backward tables from a fresh DP pass.
  const prefF = s.prefF;
  const prefE = s.prefE;
  prefF[0] = 0;
  prefE[0] = 0;
  for (let i = 0; i < n; i++) {
    prefF[i + 1] = prefF[i] + (cells[i] === FILLED ? 1 : 0);
    prefE[i + 1] = prefE[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const canStart = (i, p) => {
    const b = clue[i];
    if (p + b > n) return false;
    if (prefE[p + b] - prefE[p] !== 0) return false;
    if (p > 0 && cells[p - 1] === FILLED) return false;
    if (p + b < n && cells[p + b] === FILLED) return false;
    return true;
  };
  const fwd = s.fwd;
  const bwd = s.bwd;
  for (let p = 0; p < n; p++) fwd[p] = canStart(0, p) && prefF[p] === 0 ? 1 : 0;
  for (let i = 1; i < k; i++) {
    const bPrev = clue[i - 1];
    const row = i * n;
    const prevRow = (i - 1) * n;
    let qBest = -1;
    let qScan = 0;
    for (let p = 0; p < n; p++) {
      const qMax = p - bPrev - 1;
      while (qScan <= qMax) {
        if (fwd[prevRow + qScan]) qBest = qScan;
        qScan++;
      }
      fwd[row + p] = qBest >= 0 && canStart(i, p) && prefF[p - 1] - prefF[qBest + bPrev + 1] === 0 ? 1 : 0;
    }
  }
  const last = k - 1;
  for (let p = 0; p < n; p++) bwd[last * n + p] = canStart(last, p) && prefF[n] - prefF[p + clue[last]] === 0 ? 1 : 0;
  for (let i = k - 2; i >= 0; i--) {
    const b = clue[i];
    const row = i * n;
    const nextRow = (i + 1) * n;
    let rBest = -1;
    let rScan = n - 1;
    for (let p = n - 1; p >= 0; p--) {
      const rMin = p + b + 1;
      while (rScan >= rMin) {
        if (bwd[nextRow + rScan]) rBest = rScan;
        rScan--;
      }
      bwd[row + p] = rBest >= 0 && canStart(i, p) && prefF[rBest] - prefF[p + b + 1] === 0 ? 1 : 0;
    }
  }
  const placed = new Int8Array(n).fill(EMPTY);
  const starts = new Int8Array(k);
  const walk = (i, minStart) => {
    if (out.length >= cap) return;
    if (i === k) {
      out.push(placed.slice());
      return;
    }
    for (let p = minStart; p < n; p++) {
      if (!fwd[i * n + p] || !bwd[i * n + p]) continue;
      // Keep the gap before this block empty-able: cells [minStart, p) hold no known-filled.
      if (prefF[p] - prefF[minStart] !== 0) continue;
      for (let c = 0; c < clue[i]; c++) placed[p + c] = FILLED;
      starts[i] = p;
      walk(i + 1, p + clue[i] + 1);
      for (let c = 0; c < clue[i]; c++) placed[p + c] = EMPTY;
      if (out.length >= cap) return;
    }
  };
  walk(0, 0);
  return out;
}

// Row / column index lists (fresh arrays; cheap at these sizes).
function allRowsOf(height) {
  return Array.from({ length: height }, (_, i) => i);
}
function allColsOf(width) {
  return Array.from({ length: width }, (_, i) => i);
}

// ---------------------------------------------------------------------------
// Whole-puzzle solver.
// ---------------------------------------------------------------------------

export class Solver {
  constructor(puzzle) {
    this.puzzle = puzzle;
    this.width = puzzle.width;
    this.height = puzzle.height;
    this.scratch = new LineScratch();
    this.lineBuf = new Int8Array(Math.max(puzzle.width, puzzle.height));
    this.nodes = 0; // DFS nodes visited
    this.probes = 0; // probe propagations run
    this.nodeBudget = 3000; // deterministic cap on DFS nodes per solve
    this.probeBudget = 20000; // deterministic cap on probe trials per solve
  }

  /** Extract a row (y) or column (x) into the line buffer. */
  readLine(grid, isRow, idx) {
    const { width } = this;
    if (isRow) {
      for (let x = 0; x < width; x++) this.lineBuf[x] = grid[idx * width + x];
      return width;
    }
    for (let y = 0; y < this.height; y++) this.lineBuf[y] = grid[y * width + idx];
    return this.height;
  }

  /** Write the line buffer back; returns the indices (along the line) that changed. */
  writeLine(grid, isRow, idx, solved) {
    const { width } = this;
    const out = [];
    if (isRow) {
      for (let x = 0; x < width; x++) {
        if (solved[x] !== grid[idx * width + x]) {
          grid[idx * width + x] = solved[x];
          out.push(x);
        }
      }
      return out;
    }
    for (let y = 0; y < this.height; y++) {
      if (solved[y] !== grid[y * width + idx]) {
        grid[y * width + idx] = solved[y];
        out.push(y);
      }
    }
    return out;
  }

  /**
   * Propagate to a fixed point. `seedRows`/`seedCols` are the lines to start
   * from (all of them on the first call). Returns 'ok', 'contradiction' or
   * 'solved' (no unknown cell left).
   */
  propagate(grid, seedRows, seedCols) {
    const { width, height, rows, cols } = this.puzzle;
    const rowDirty = new Uint8Array(height);
    const colDirty = new Uint8Array(width);
    const stack = [];
    const pushRow = (y) => {
      if (!rowDirty[y]) {
        rowDirty[y] = 1;
        stack.push(y);
      }
    };
    const pushCol = (x) => {
      if (!colDirty[x]) {
        colDirty[x] = 1;
        stack.push(height + x);
      }
    };
    for (const y of seedRows) pushRow(y);
    for (const x of seedCols) pushCol(x);
    let unknown = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
    while (stack.length > 0) {
      const item = stack.pop();
      if (item < height) {
        const y = item;
        rowDirty[y] = 0;
        const n = this.readLine(grid, true, y);
        const line = this.lineBuf.subarray(0, n);
        const r = solveLine(line, rows[y], this.scratch);
        if (r.status === 'contradiction') return 'contradiction';
        if (r.changed.length > 0) {
          unknown -= r.changed.length;
          for (const x of r.changed) {
            grid[y * width + x] = line[x];
            pushCol(x);
          }
        }
      } else {
        const x = item - height;
        colDirty[x] = 0;
        const n = this.readLine(grid, false, x);
        const line = this.lineBuf.subarray(0, n);
        const r = solveLine(line, cols[x], this.scratch);
        if (r.status === 'contradiction') return 'contradiction';
        if (r.changed.length > 0) {
          unknown -= r.changed.length;
          for (const y of r.changed) {
            grid[y * width + x] = line[y];
            pushRow(y);
          }
        }
      }
    }
    return unknown === 0 ? 'solved' : 'ok';
  }

  /** First unknown cell in scan order, or -1 when the grid is complete. */
  firstUnknown(grid) {
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return i;
    return -1;
  }

  /**
   * The line (row or column) with the fewest placements in [2, cap], or null.
   * Only the most constrained lines (fewest unknown cells) are counted, so the
   * choice stays cheap; a line with 2 placements ends the scan at once.
   */
  pickBranchLine(grid, cap) {
    const { width, height, rows, cols } = this.puzzle;
    const cands = [];
    for (let y = 0; y < height; y++) {
      let unknown = 0;
      for (let x = 0; x < width; x++) if (grid[y * width + x] === UNKNOWN) unknown++;
      if (unknown > 0) cands.push({ isRow: true, idx: y, unknown });
    }
    for (let x = 0; x < width; x++) {
      let unknown = 0;
      for (let y = 0; y < height; y++) if (grid[y * width + x] === UNKNOWN) unknown++;
      if (unknown > 0) cands.push({ isRow: false, idx: x, unknown });
    }
    cands.sort((a, b) => a.unknown - b.unknown);
    let best = null;
    const checked = Math.min(cands.length, 12);
    for (let ci = 0; ci < checked; ci++) {
      const cand = cands[ci];
      const clue = cand.isRow ? rows[cand.idx] : cols[cand.idx];
      const n = this.readLine(grid, cand.isRow, cand.idx);
      // Count real placements (enumerated, capped): counting only the last
      // block's starts would undercount lines whose placements share it.
      const limit = best === null ? cap + 1 : best.placements;
      const c = enumeratePlacements(this.lineBuf.subarray(0, n), clue, this.scratch, limit).length;
      if (c === 0) return { isRow: cand.isRow, idx: cand.idx, placements: 0 };
      if (c >= 2 && (best === null || c < best.placements)) {
        best = { isRow: cand.isRow, idx: cand.idx, placements: c };
        if (c === 2) return best;
      }
    }
    return best;
  }

  /**
   * Full probing with consensus: for every unknown cell, try both values with
   * propagation. A value that contradicts is ruled out; where neither value
   * contradicts, every cell the two trials agree on is forced. Repeats passes
   * until a full pass moves nothing — or a pass moves almost nothing, which
   * means the puzzle resists probing and further passes are wasted work.
   * Deterministic (scan order, fixed budgets, count-based stopping only).
   * Returns 'solved', 'contradiction', 'stalled' or 'progress'.
   */
  probeAll(grid) {
    const { width, height } = this.puzzle;
    const countUnknown = () => {
      let n = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
      return n;
    };
    let moved = false;
    for (let round = 0; round < 8; round++) {
      const roundStart = countUnknown();
      if (roundStart === 0) return 'solved';
      let roundMoved = false;
      for (let pos = 0; pos < grid.length; pos++) {
        if (grid[pos] !== UNKNOWN) continue;
        if (this.probes >= this.probeBudget) return moved ? 'progress' : 'stalled';
        const py = Math.floor(pos / width);
        const px = pos % width;
        // Trial FILLED.
        this.probes++;
        const trialA = grid.slice();
        trialA[pos] = FILLED;
        const ra = this.propagate(trialA, [py], [px]);
        if (ra === 'solved') {
          grid.set(trialA);
          return 'solved';
        }
        // Trial EMPTY.
        this.probes++;
        const trialB = grid.slice();
        trialB[pos] = EMPTY;
        const rb = this.propagate(trialB, [py], [px]);
        if (rb === 'solved') {
          grid.set(trialB);
          return 'solved';
        }
        if (ra === 'contradiction' && rb === 'contradiction') return 'contradiction';
        if (ra === 'contradiction') {
          grid.set(trialB);
          roundMoved = true;
          const r = this.propagate(grid, [py], [px]);
          if (r === 'contradiction') return 'contradiction';
          if (r === 'solved') return 'solved';
          continue;
        }
        if (rb === 'contradiction') {
          grid.set(trialA);
          roundMoved = true;
          const r = this.propagate(grid, [py], [px]);
          if (r === 'contradiction') return 'contradiction';
          if (r === 'solved') return 'solved';
          continue;
        }
        // Neither contradicts: keep every cell both trials agree on.
        let agreed = 0;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && trialA[i] !== UNKNOWN && trialA[i] === trialB[i]) {
            grid[i] = trialA[i];
            agreed++;
          }
        }
        if (agreed > 0) {
          roundMoved = true;
          const r = this.propagate(grid, allRowsOf(height), allColsOf(width));
          if (r === 'contradiction') return 'contradiction';
          if (r === 'solved') return 'solved';
        }
      }
      moved = moved || roundMoved;
      if (!roundMoved) break;
      // A round that settles almost nothing means probing has run out of
      // leverage on this puzzle: stop instead of burning more passes.
      const settled = roundStart - countUnknown();
      if (settled < Math.max(4, roundStart / 100)) break;
    }
    return moved ? 'progress' : 'stalled';
  }

  /**
   * Depth-first search from a propagated grid. `seedRows`/`seedCols` are the
   * lines to propagate from (all of them at the root; only the perpendiculars
   * of a branched line deeper down). Returns 'solved', 'dead' or 'budget'.
   */
  search(grid, seedRows, seedCols) {
    if (this.nodes >= this.nodeBudget) return 'budget';
    this.nodes++;
    const { width, height } = this.puzzle;
    const r = this.propagate(grid, seedRows, seedCols);
    if (r === 'contradiction') return 'dead';
    if (r === 'solved') return 'solved';
    const branch = this.pickBranchLine(grid, 8);
    if (branch === null) return 'dead'; // no line left to branch on, yet unsolved
    if (branch.placements === 0) return 'dead';
    const clue = branch.isRow ? this.puzzle.rows[branch.idx] : this.puzzle.cols[branch.idx];
    const n = this.readLine(grid, branch.isRow, branch.idx);
    const placements = enumeratePlacements(this.lineBuf.subarray(0, n), clue, this.scratch, 33);
    if (placements.length <= 16) {
      // Branch on the line's placements (few of them: strong pruning).
      for (const placement of placements) {
        if (this.nodes >= this.nodeBudget) return 'budget';
        const child = grid.slice();
        let changedRows = [];
        let changedCols = [];
        if (branch.isRow) {
          for (let x = 0; x < width; x++) {
            if (child[branch.idx * width + x] !== placement[x]) {
              child[branch.idx * width + x] = placement[x];
              changedCols.push(x);
            }
          }
        } else {
          for (let y = 0; y < height; y++) {
            if (child[y * width + branch.idx] !== placement[y]) {
              child[y * width + branch.idx] = placement[y];
              changedRows.push(y);
            }
          }
        }
        const out = this.search(child, changedRows, changedCols);
        if (out === 'solved') {
          grid.set(child);
          return 'solved';
        }
        if (out === 'budget') return 'budget';
      }
      return 'dead';
    }
    // Too many placements to branch on the line: branch on a single cell of
    // it instead (first unknown cell, filled first, then empty).
    let pos = -1;
    if (branch.isRow) {
      for (let x = 0; x < width; x++) {
        if (grid[branch.idx * width + x] === UNKNOWN) {
          pos = branch.idx * width + x;
          break;
        }
      }
    } else {
      for (let y = 0; y < height; y++) {
        if (grid[y * width + branch.idx] === UNKNOWN) {
          pos = y * width + branch.idx;
          break;
        }
      }
    }
    if (pos < 0) return 'dead';
    const py = Math.floor(pos / width);
    const px = pos % width;
    for (const value of [FILLED, EMPTY]) {
      if (this.nodes >= this.nodeBudget) return 'budget';
      const child = grid.slice();
      child[pos] = value;
      const out = this.search(child, [py], [px]);
      if (out === 'solved') {
        grid.set(child);
        return 'solved';
      }
      if (out === 'budget') return 'budget';
    }
    return 'dead';
  }

  /** Solve the puzzle. Returns {status, grid, nodes, probes}. */
  solve() {
    const { width, height } = this.puzzle;
    const grid = new Int8Array(width * height).fill(UNKNOWN);
    const allRows = Array.from({ length: height }, (_, i) => i);
    const allCols = Array.from({ length: width }, (_, i) => i);
    let r = this.propagate(grid, allRows, allCols);
    if (r === 'contradiction') return { status: 'contradiction', grid, nodes: this.nodes, probes: this.probes };
    if (r === 'solved') return { status: 'solved', grid, nodes: this.nodes, probes: this.probes };
    // Full probing with consensus until it stalls, then search.
    const p = this.probeAll(grid);
    if (p === 'solved') return { status: 'solved', grid, nodes: this.nodes, probes: this.probes };
    if (p === 'contradiction') return { status: 'contradiction', grid, nodes: this.nodes, probes: this.probes };
    r = this.propagate(grid, allRows, allCols);
    if (r === 'solved') return { status: 'solved', grid, nodes: this.nodes, probes: this.probes };
    if (r === 'contradiction') return { status: 'contradiction', grid, nodes: this.nodes, probes: this.probes };
    // Search budget follows how much is left: a nearly-collapsed puzzle gets a
    // real search, a puzzle still mostly unknown gets only a token attempt —
    // deep search there is a lottery ticket, not a plan.
    let unknown = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
    if (unknown > 1000) this.nodeBudget = 400;
    const s = this.search(grid, allRows, allCols);
    if (s === 'solved') return { status: 'solved', grid, nodes: this.nodes, probes: this.probes };
    if (s === 'budget') return { status: 'unsolved', grid, nodes: this.nodes, probes: this.probes };
    return { status: 'unsolved', grid, nodes: this.nodes, probes: this.probes };
  }
}

/** Solve one puzzle; `nodeBudget` caps the deterministic search. */
export function solvePuzzle(puzzle, nodeBudget = 3000) {
  const solver = new Solver(puzzle);
  solver.nodeBudget = nodeBudget;
  return solver.solve();
}

/**
 * Count solutions up to `limit` (deterministic). Returns how many were found.
 * Uses the same propagation + line-branching search, stopping after `limit`.
 */
export function countSolutions(puzzle, limit = 2, nodeBudget = 20000) {
  const solver = new Solver(puzzle);
  solver.nodeBudget = nodeBudget;
  const { width, height } = puzzle;
  const grid = new Int8Array(width * height).fill(UNKNOWN);
  const allRows = Array.from({ length: height }, (_, i) => i);
  const allCols = Array.from({ length: width }, (_, i) => i);
  let found = 0;
  const dfs = (g) => {
    if (found >= limit || solver.nodes >= solver.nodeBudget) return;
    solver.nodes++;
    const r = solver.propagate(g, allRows, allCols);
    if (r === 'contradiction') return;
    if (r === 'solved') {
      found++;
      return;
    }
    const branch = solver.pickBranchLine(g, 8);
    if (branch === null || branch.placements === 0) return;
    const clue = branch.isRow ? puzzle.rows[branch.idx] : puzzle.cols[branch.idx];
    const n = solver.readLine(g, branch.isRow, branch.idx);
    const placements = enumeratePlacements(solver.lineBuf.subarray(0, n), clue, solver.scratch, 8);
    for (const placement of placements) {
      if (found >= limit || solver.nodes >= solver.nodeBudget) return;
      const child = g.slice();
      if (branch.isRow) {
        for (let x = 0; x < width; x++) child[branch.idx * width + x] = placement[x];
      } else {
        for (let y = 0; y < height; y++) child[y * width + branch.idx] = placement[y];
      }
      dfs(child);
    }
  };
  dfs(grid);
  return { count: found, nodes: solver.nodes, hitBudget: solver.nodes >= solver.nodeBudget };
}
