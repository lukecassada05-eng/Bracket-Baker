// Aggregates one JSON result per combo (each already pooled across every
// season it covered) into a single ranked table, written to
// $GITHUB_STEP_SUMMARY. The "golden_baseline" combo (always combo 0, see
// combos_lib.mjs) is called out explicitly so every other combo's delta is
// relative to the project's own current best-known routing, measured in
// this SAME run -- not against a number from a different run/harness,
// which is the exact cross-run inconsistency problem that motivated moving
// this search to GitHub Actions in the first place.
//
// Usage: node ci/aggregate_custom.mjs <artifacts-dir> [fast_preview: "true"|"false"]
import fs from 'fs';
import path from 'path';

const ARTIFACTS_DIR = process.argv[2] || './ci-artifacts';
const FAST_PREVIEW = process.argv[3] === 'true';

function findResultFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findResultFiles(p));
    else if (entry.name.endsWith('.json')) out.push(p);
  }
  return out;
}

const files = findResultFiles(ARTIFACTS_DIR);
if (files.length === 0) {
  console.error(`No result JSON files found under ${ARTIFACTS_DIR}`);
  process.exit(1);
}

const ORDER = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'];
const combos = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
combos.sort((a, b) => a.comboIndex - b.comboIndex);

function overallAcc(c) {
  let g = 0, cor = 0;
  for (const label of ORDER) {
    const t = c.totals[label];
    if (!t) continue;
    g += t.graded; cor += t.correct;
  }
  return g > 0 ? cor / g : NaN;
}

const totalConsoleErrors = combos.reduce((s, c) => s + (c.consoleErrors || []).length, 0);
const baseline = combos.find(c => c.label === 'golden_baseline');
const baselineAcc = baseline ? overallAcc(baseline) : NaN;

const ranked = combos.slice().sort((a, b) => overallAcc(b) - overallAcc(a));

let lines = [];
lines.push(`# Custom routing search — ${combos.length} combinations`);
lines.push('');
if (FAST_PREVIEW) {
  lines.push('> ⚠️ **FAST PREVIEW — not an official number.** Some seasons were excluded for speed. '
    + 'Re-run with "fast preview" off before trusting or recording any result below.');
  lines.push('');
}
if (baseline) {
  lines.push(`Golden's own current routing (\`${baseline.routing.join(', ')}\`) scored **${(100 * baselineAcc).toFixed(2)}%** overall in this same run — every other row's delta below is relative to that number, not to any earlier run.`);
  lines.push('');
}
lines.push('| Rank | Combo | Overall | Δ vs Golden | ' + ORDER.join(' | ') + ' |');
lines.push('|---:|---|---:|---:|' + ORDER.map(() => '---:').join('|') + '|');
ranked.forEach((c, i) => {
  const acc = overallAcc(c);
  const delta = baseline ? (100 * (acc - baselineAcc)).toFixed(2) + 'pp' : 'n/a';
  const perRound = ORDER.map(label => {
    const t = c.totals[label];
    return t ? (100 * t.correct / t.graded).toFixed(2) + '%' : '—';
  });
  const tag = c.label === 'golden_baseline' ? `**${c.label}** (reference)` : c.label;
  lines.push(`| ${i + 1} | ${tag} | ${(100 * acc).toFixed(2)}% | ${delta} | ` + perRound.join(' | ') + ' |');
});
lines.push('');
lines.push(`Seasons covered per combo: ${combos[0].seasonsCovered.length} (${combos[0].seasonsCovered.sort((a, b) => a - b).join(', ')})`);
lines.push('');
lines.push(`Console errors across all combos: **${totalConsoleErrors}**`);

const out = lines.join('\n');
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
}
if (totalConsoleErrors > 0) {
  console.error(`FAILING: ${totalConsoleErrors} console error(s) across the search.`);
  process.exit(1);
}
