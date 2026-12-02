// Nonogram solver entry (Node 22, standard library only).
//
// Two jobs, in this order:
//   1. Solve every puzzle in MAKEFUN_INPUT_DIR (default /input): each instance
//      is a subdirectory holding puzzle.txt; the answer goes to
//      MAKEFUN_OUTPUT_DIR/<id>/solution.txt — one line per row of '#' / '.',
//      a newline after each line. A puzzle the search budget cannot finish is
//      answered with its partial grid (unknown cells as '.'), as the rules ask.
//   2. Hand in the web UI: copy game/ and screenshots/ from beside this file
//      into the output directory and write dossier.json with the vendored
//      make.fun library.
//
// The solver is the same engine the web UI runs: exact line DP, propagation
// to a fixpoint, probing with consensus, then depth-first search over the
// placements of the most constrained line. Every budget is a count (nodes,
// probe trials), never wall-clock time, so two runs give the same answers.
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// (add MAKEFUN_INPUT_DIR=<kit>/practice/input to solve the practice set).

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';
import { gridText, parsePuzzle, solvePuzzle } from './game/solver.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// --- 1. Solve every instance. ---
mkdirSync(out, { recursive: true });
const ids = readdirSync(inputDir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();
let solved = 0;
for (const id of ids) {
  const puzzlePath = join(inputDir, id, 'puzzle.txt');
  if (!existsSync(puzzlePath)) continue;
  const puzzle = parsePuzzle(readFileSync(puzzlePath, 'utf8'));
  const res = solvePuzzle(puzzle);
  const dir = join(out, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'solution.txt'), gridText(puzzle, res.grid), 'utf8');
  if (res.status === 'solved') solved++;
  console.error(`${id}: ${res.status} (${res.nodes} nodes, ${res.probes} probes)`);
}
console.error(`solved ${solved}/${ids.length} instances`);

// --- 2. Hand in the web UI. ---
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

// The scorer's own caps: only text_max_bytes shapes the dossier's bytes; the
// others refuse an entry the scorer would refuse (more than 4 screenshots or
// one over 256 KiB; more than 993 files in game/ or 48 MiB of game files, or
// a path under game/ over 1000 bytes).
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};
try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.error('dossier.json written');
} catch (err) {
  // The solutions above are the scored part; a dossier refusal must not
  // throw them away. Warn and keep going — the run still exits 0.
  if (err instanceof DossierError) {
    console.error(`main.ts: no dossier.json written: ${err.message}`);
  } else {
    throw err;
  }
}
