// Token Launch Radar entrypoint (radar-2).
//
// Reads the sealed snapshot, scores it with the market-anchored model in
// lib/model.ts, and writes everything the grader expects into the output
// directory: board.json, data.js, the dashboard, three screenshots and,
// last of all, dossier.json (the scorer rebuilds the dossier from the
// output and compares bytes, so it must be written after everything else).
//
// Input:  /input/snapshot.json, or --input <file|dir>.
// Output: /output, or MAKEFUN_OUTPUT_DIR, or --output <dir>.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoDir = fileURLToPath(new URL('.', import.meta.url));

// Caps from reference/gate.json: the dossier text cap shapes the bytes,
// the screenshot and dashboard caps refuse outright.
const DOSSIER_TEXT_CAP = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const SAFE_IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function flagValue(name: string): string | undefined {
  const argv = process.argv;
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const at = argv.indexOf(`--${name}`);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : undefined;
}

function fail(message: string, code = 1): never {
  process.stderr.write(`radar-2: ${message}\n`);
  process.exit(code);
}

// --- locate the snapshot -------------------------------------------------
const inputArg = flagValue('input') ?? '/input';
const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(snapshotPath)) {
  fail(`no snapshot at ${snapshotPath}; pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
}
const outDir = flagValue('output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// --- score ---------------------------------------------------------------
const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const problem = boardIssue(board, snapshot);
if (problem !== null) fail(`the model produced a board the gate refuses: ${problem}`);

// --- write the ranked board and the dashboard dataset --------------------
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

// --- copy the static assets ----------------------------------------------
function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(to, name));
    names.push(name);
  }
  return names;
}

copyDir(join(repoDir, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyDir(join(repoDir, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) {
  fail(`screenshots/ holds ${shots.length} image(s); the entry needs 3: the board, a detail view and a filtered view`);
}
for (const name of shots) {
  if (!SAFE_IMAGE_NAME.test(name)) {
    fail(`screenshots/${name}: image names are letters, digits and . _ -, 1 to 128 characters`);
  }
}

// --- dossier last ---------------------------------------------------------
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, { text_max_bytes: DOSSIER_TEXT_CAP, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }),
);

process.stdout.write(
  `radar-2: scored ${board.length} rows from ${snapshot.protocols.length} protocols ` +
    `(${snapshot.watchlist.length} watchlist, ${radar.early_size} early radar, ${radar.live_size} live set aside)\n` +
    `radar-2: wrote board.json, data.js, dashboard, ${shots.length} screenshots and dossier.json to ${outDir}\n`,
);
