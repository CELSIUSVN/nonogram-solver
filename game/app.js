// Nonogram Solver web UI. Imports the same solver the command-line entry runs.
// No network requests: puzzles, solver and styles are all local files.
import {
  parsePuzzle,
  cluesOfGrid,
  solvePuzzle,
  countSolutions,
  verifyGrid,
  gridText,
  UNKNOWN,
  EMPTY,
  FILLED,
} from './solver.js';

// --- Built-in puzzles (my own designs, as drawings; clues are computed). ---
const DRAWINGS = {
  heart: {
    name: 'Heart — easy 5×5',
    rows: [
      '#.#.#',
      '#####',
      '#####',
      '.###.',
      '..#..',
    ],
  },
  smiley: {
    name: 'Smiley — medium 10×10',
    rows: [
      '..######..',
      '.#......#.',
      '#..#..#..#',
      '#..#..#..#',
      '#........#',
      '#.#....#.#',
      '#..#..#..#',
      '.#......#.',
      '..######..',
      '..........',
    ],
  },
  rocket: {
    name: 'Rocket — hard 13×15',
    rows: [
      '......#......',
      '.....###.....',
      '.....###.....',
      '....#####....',
      '....#####....',
      '...#######...',
      '...##...##...',
      '...##...##...',
      '..###...###..',
      '..#########..',
      '..#########..',
      '....#####....',
      '...##...##...',
      '..##.....##..',
      '..#.......#..',
    ],
  },
};

// The kit's public practice puzzle i001 (22×17), clues as published.
const PRACTICE_I001 = `22 17
4 3 1 1 3 2
3 2 1 9 1
2 5 5 4
7 1 2 1 1 1
1 1 3 1 1 3 1
2 1 1 6 1 1
7 12
7 1 1 1 1 1
4 2 1 1 1 3 1
1 1 2 4 4
1 3 2 1 1
3 1 6 1 1 1 2
1 3 4 1 3 1 1
4 1 1 1 1 1
3 1 1 2 1 1 4
3 2 1 1 1 2
1 1 1 6 1 3
2 1 3 2
2 1 4 2 1 1
9 5
1 2 3 5
1 5 1 5
2 2 3 1
1 11 2
1 2 1 4 2
1 1 1 4 1
3 2 1 2 1 1
1 2 1 1 2
1 5 3 2 1
2 2 3 1 1 1
7 1 1 1
5 1 1 1 1
2 1 1 2 1
3 2 1 2 1
2 1 1 3 1 1
3 6 1 4
3 1 2 1 1 1
1 1 1 1 2 1
4 2 1 3 1
`;

function puzzleFromDrawing(drawing) {
  const height = drawing.rows.length;
  const width = drawing.rows[0].length;
  const cells = drawing.rows.flatMap((r) => [...r].map((c) => c === '#'));
  const { rows, cols } = cluesOfGrid(cells, width, height);
  return { width, height, rows, cols, answer: cells };
}

export const PUZZLES = [
  { id: 'heart', ...DRAWINGS.heart, puzzle: puzzleFromDrawing(DRAWINGS.heart) },
  { id: 'smiley', ...DRAWINGS.smiley, puzzle: puzzleFromDrawing(DRAWINGS.smiley) },
  { id: 'rocket', ...DRAWINGS.rocket, puzzle: puzzleFromDrawing(DRAWINGS.rocket) },
  { id: 'practice-i001', name: 'Practice i001 — 22×17 (bounty set)', puzzle: parsePuzzle(PRACTICE_I001) },
];

// --- UI state ---
let current = null; // {puzzle, grid}
let editing = false;
let editorCells = null; // boolean[] for the 15x15 editor

function clueText(clue) {
  return clue.length === 0 ? '0' : clue.join(' ');
}

function renderBoard() {
  const board = document.getElementById('board');
  board.innerHTML = '';
  if (editing) {
    renderEditor(board);
    return;
  }
  const { width, height, rows, cols } = current.puzzle;
  const table = document.createElement('table');
  table.className = 'grid';
  const head = document.createElement('tr');
  const corner = document.createElement('td');
  corner.className = 'clue';
  head.appendChild(corner);
  for (let x = 0; x < width; x++) {
    const td = document.createElement('td');
    td.className = 'clue col';
    td.innerHTML = cols[x].length === 0 ? '0' : cols[x].join('<br>');
    head.appendChild(td);
  }
  table.appendChild(head);
  for (let y = 0; y < height; y++) {
    const tr = document.createElement('tr');
    const rc = document.createElement('td');
    rc.className = 'clue row';
    rc.textContent = clueText(rows[y]);
    tr.appendChild(rc);
    for (let x = 0; x < width; x++) {
      const td = document.createElement('td');
      const v = current.grid[y * width + x];
      td.className = 'cell ' + (v === FILLED ? 'filled' : v === EMPTY ? 'empty' : 'unknown');
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  board.appendChild(table);
}

function renderEditor(board) {
  const size = 15;
  const table = document.createElement('table');
  table.className = 'grid editable';
  for (let y = 0; y < size; y++) {
    const tr = document.createElement('tr');
    for (let x = 0; x < size; x++) {
      const td = document.createElement('td');
      td.className = 'cell ' + (editorCells[y * size + x] ? 'filled' : 'empty');
      td.addEventListener('click', () => {
        editorCells[y * size + x] = !editorCells[y * size + x];
        renderBoard();
      });
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  board.appendChild(table);
}

function setStatus(text, kind) {
  const el = document.getElementById('status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function setStats(entries) {
  const dl = document.getElementById('stats');
  dl.innerHTML = '';
  for (const [k, v] of entries) {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
}

function loadPuzzle(entry) {
  editing = false;
  document.getElementById('editorHint').hidden = true;
  document.getElementById('editorBar').hidden = true;
  current = {
    puzzle: entry.puzzle,
    grid: new Int8Array(entry.puzzle.width * entry.puzzle.height).fill(UNKNOWN),
  };
  setStatus(`Loaded “${entry.name}” — ${entry.puzzle.width}×${entry.puzzle.height}. Press Solve.`);
  setStats([
    ['Size', `${entry.puzzle.width} × ${entry.puzzle.height}`],
    ['State', 'unsolved'],
  ]);
  renderBoard();
}

function solveCurrent() {
  if (!current || editing) return;
  const { puzzle } = current;
  const t0 = performance.now();
  const res = solvePuzzle(puzzle);
  const ms = performance.now() - t0;
  if (res.status === 'solved') {
    current.grid = res.grid;
    renderBoard();
    setStatus(`Solved in ${ms.toFixed(1)} ms.`, 'good');
    const stats = [
      ['Time', `${ms.toFixed(1)} ms`],
      ['Search nodes', String(res.nodes)],
      ['Probe trials', String(res.probes)],
      ['Solutions', 'counting…'],
    ];
    setStats(stats);
    // Uniqueness, for puzzles small enough to count quickly.
    if (puzzle.width * puzzle.height <= 900) {
      const counted = countSolutions(puzzle, 2, 5000);
      const label = counted.count >= 2
        ? 'multiple (≥2)'
        : counted.hitBudget
          ? 'unknown (search limit)'
          : counted.count === 1
            ? 'unique'
            : 'none?!';
      setStats([
        ['Time', `${ms.toFixed(1)} ms`],
        ['Search nodes', String(res.nodes)],
        ['Probe trials', String(res.probes)],
        ['Solutions', label],
      ]);
    } else {
      setStats([
        ['Time', `${ms.toFixed(1)} ms`],
        ['Search nodes', String(res.nodes)],
        ['Probe trials', String(res.probes)],
        ['Solutions', 'not counted (large puzzle)'],
      ]);
    }
  } else if (res.status === 'contradiction') {
    setStatus('This puzzle has no solution — the clues contradict each other.', 'bad');
  } else {
    current.grid = res.grid;
    renderBoard();
    const unknown = [...res.grid].filter((v) => v === UNKNOWN).length;
    setStatus(`Could not finish in the search budget — ${unknown} cells still unknown.`, 'bad');
    setStats([
      ['Time', `${ms.toFixed(1)} ms`],
      ['Search nodes', String(res.nodes)],
      ['Probe trials', String(res.probes)],
      ['Unknown cells', String(unknown)],
    ]);
  }
}

function checkCurrent() {
  if (!current || editing) return;
  const { puzzle, grid } = current;
  const unknown = [...grid].filter((v) => v === UNKNOWN).length;
  if (unknown > 0) {
    setStatus(`${unknown} cells are still unknown — solve or fill them first.`, 'bad');
    return;
  }
  if (verifyGrid(puzzle, grid)) {
    setStatus('Correct — every row and column clue is satisfied.', 'good');
  } else {
    setStatus('Not correct — some row or column breaks its clue.', 'bad');
  }
}

function startEditor() {
  editing = true;
  editorCells = new Array(15 * 15).fill(false);
  // Pre-draw a small rocket so the editor shot is not blank.
  const seed = [
    '......#......',
    '.....###.....',
    '....#####....',
    '...#######...',
    '...##...##...',
    '..###...###..',
    '..#########..',
    '....#####....',
    '...##...##...',
    '..##.....##..',
  ];
  seed.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c === '#') editorCells[y * 15 + x] = true;
    });
  });
  document.getElementById('editorHint').hidden = false;
  document.getElementById('editorBar').hidden = false;
  setStatus('Drawing mode — click cells, then “Make puzzle”.');
  setStats([['Size', '15 × 15 drawing'], ['State', 'editing']]);
  renderBoard();
}

function makePuzzleFromEditor() {
  const size = 15;
  const rows = [];
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) row += editorCells[y * size + x] ? '#' : '.';
    rows.push(row);
  }
  const entry = { name: 'Your drawing — 15×15', puzzle: puzzleFromDrawing({ rows }) };
  loadPuzzle(entry);
}

function init() {
  const select = document.getElementById('puzzleSelect');
  for (const p of PUZZLES) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => {
    loadPuzzle(PUZZLES.find((p) => p.id === select.value));
  });
  document.getElementById('solveBtn').addEventListener('click', solveCurrent);
  document.getElementById('checkBtn').addEventListener('click', checkCurrent);
  document.getElementById('clearBtn').addEventListener('click', () => {
    if (current) {
      current.grid = new Int8Array(current.puzzle.width * current.puzzle.height).fill(UNKNOWN);
      setStatus('Cleared — all cells unknown again.');
      renderBoard();
    }
  });
  document.getElementById('editorBtn').addEventListener('click', startEditor);
  document.getElementById('makePuzzleBtn').addEventListener('click', makePuzzleFromEditor);
  document.getElementById('backBtn').addEventListener('click', () => {
    loadPuzzle(PUZZLES.find((p) => p.id === select.value));
  });

  // Screenshot states: ?shot=puzzle | solved | editor | practice
  const shot = new URLSearchParams(location.search).get('shot');
  if (shot === 'editor') {
    startEditor();
  } else if (shot === 'practice') {
    select.value = 'practice-i001';
    loadPuzzle(PUZZLES.find((p) => p.id === 'practice-i001'));
    solveCurrent();
  } else if (shot === 'solved') {
    select.value = 'smiley';
    loadPuzzle(PUZZLES.find((p) => p.id === 'smiley'));
    solveCurrent();
  } else {
    select.value = 'smiley';
    loadPuzzle(PUZZLES.find((p) => p.id === 'smiley'));
  }
}

if (typeof document !== 'undefined') init();
