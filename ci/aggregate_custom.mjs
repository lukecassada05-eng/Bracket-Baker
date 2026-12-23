// Aggregates one JSON result per combo (each already pooled across every
// season it covered) into a single ranked table, written to
// $GITHUB_STEP_SUMMARY. The "golden_baseline" combo (always combo 0, see
// combos_lib.mjs) is called out explicitly so every other combo's delta is
// relative to the project's own current best-known routing, measured in
// this SAME run -- not against a number from a different run/harness,
// which is the exact cross-run inconsistency problem that motivated moving
// this search to GitHub Actions in the first place.
//
// ALSO writes a downloadable custom_routing_report.pdf, same numbers, plus
// which combo indices (if any) are missing from this run -- a timed-out
// combo job is now visible here instead of silently absent from the table.
//
// Usage: node ci/aggregate_custom.mjs <artifacts-dir> [fast_preview: "true"|"false"] [expected_count] [out.pdf]
import fs from 'fs';
import path from 'path';
import { renderReportPdf, esc } from './report_pdf.mjs';

const ARTIFACTS_DIR = process.argv[2] || './ci-artifacts';
const FAST_PREVIEW = process.argv[3] === 'true';
const EXPECTED_COUNT = parseInt(process.argv[4], 10) || null;
const OUT_PDF = process.argv[5] || 'custom_routing_report.pdf';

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

const seenIndices = combos.map(c => c.comboIndex);
const missingIndices = EXPECTED_COUNT
  ? Array.from({ length: EXPECTED_COUNT }, (_, i) => i).filter(i => !seenIndices.includes(i))
  : [];

let lines = [];
lines.push(`# Custom routing search — ${combos.length}${EXPECTED_COUNT ? ` of ${EXPECTED_COUNT} expected` : ''} combinations`);
lines.push('');
if (missingIndices.length > 0) {
  lines.push(`> ⚠️ **${missingIndices.length} combo job(s) missing: index ${missingIndices.join(', ')}** -- likely failed `
    + 'or timed out. Re-run the missing combo indices before treating this ranking as complete.');
  lines.push('');
}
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

// ---- downloadable PDF ----
const comboRows = ranked.map((c, i) => {
  const acc = overallAcc(c);
  const delta = baseline ? (100 * (acc - baselineAcc)).toFixed(2) + 'pp' : 'n/a';
  const perRound = ORDER.map(label => {
    const t = c.totals[label];
    return t ? (100 * t.correct / t.graded).toFixed(2) + '%' : '—';
  }).join(' / ');
  const tag = c.label === 'golden_baseline' ? `${esc(c.label)} (reference)` : esc(c.label);
  return `<tr><td>${i + 1}</td><td>${tag}</td><td>${(100 * acc).toFixed(2)}%</td><td>${delta}</td><td>${perRound}</td></tr>`;
}).join('\n');

await renderReportPdf({
  title: 'Custom routing search',
  subtitle: `${combos.length}${EXPECTED_COUNT ? ` of ${EXPECTED_COUNT} expected` : ''} combinations &middot; generated ${new Date().toISOString().slice(0, 10)}`,
  bodyHtml: `
    ${FAST_PREVIEW ? '<div class="warn">FAST PREVIEW -- not an official number. Some seasons were excluded for speed.</div>' : ''}
    ${missingIndices.length > 0 ? `<div class="warn">${missingIndices.length} combo job(s) missing: index ${esc(missingIndices.join(', '))} -- likely failed or timed out. This ranking is incomplete.</div>` : ''}
    ${baseline ? `<p>Golden's own current routing (<code>${esc(baseline.routing.join(', '))}</code>) scored <b>${(100 * baselineAcc).toFixed(2)}%</b> overall in this same run -- every delta below is relative to that number.</p>` : ''}
    <h2>Ranked combinations</h2>
    <table><tr><th>Rank</th><th>Combo</th><th>Overall</th><th>&Delta; vs Golden</th><th>${ORDER.join(' / ')}</th></tr>
    ${comboRows}
    </table>
    <h2>Seasons covered per combo</h2>
    <p>${combos[0].seasonsCovered.length} (${combos[0].seasonsCovered.sort((a, b) => a - b).join(', ')})</p>
    <h2>Console errors</h2>
    <p>${totalConsoleErrors} console error(s) across all combos.</p>
  `,
  footer: 'Bracket Baker &middot; ci/aggregate_custom.mjs',
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF}`);

if (totalConsoleErrors > 0) {
  console.error(`FAILING: ${totalConsoleErrors} console error(s) across the search.`);
  process.exit(1);
}
