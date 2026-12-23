// Aggregates the 23 per-season JSON results (one per matrix job, downloaded
// as artifacts named result-season-0 .. result-season-22) into the final
// pooled round-by-round table, and writes it to $GITHUB_STEP_SUMMARY so it
// shows up right on the workflow run page -- no need to download anything
// to read the headline numbers. ALSO writes a downloadable backtest_report.pdf
// (same numbers, plus which seasons were actually present -- a timed-out
// matrix job is now visible here instead of silently missing from the total).
//
// Usage: node ci/aggregate.mjs <artifacts-dir> [model] [fast_preview: "true"|"false"] [out.pdf]
import fs from 'fs';
import path from 'path';
import { renderReportPdf, esc } from './report_pdf.mjs';

const ARTIFACTS_DIR = process.argv[2] || './ci-artifacts';
const MODEL_LABEL = process.argv[3] || '';
const FAST_PREVIEW = process.argv[4] === 'true';
const OUT_PDF = process.argv[5] || 'backtest_report.pdf';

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

const totals = {}; // label -> { graded, correct }
let totalConsoleErrors = 0;
const seasonsSeen = [];

for (const f of files) {
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  seasonsSeen.push(data.season);
  totalConsoleErrors += (data.consoleErrors || []).length;
  for (const r of data.rounds) {
    if (!totals[r.label]) totals[r.label] = { graded: 0, correct: 0 };
    totals[r.label].graded += r.graded;
    totals[r.label].correct += r.correct;
  }
}

const order = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'];
let lines = [];
lines.push(`# Matrix backtest result${MODEL_LABEL ? ` — ${MODEL_LABEL}` : ''} — ${seasonsSeen.length} seasons, ${files.length} jobs`);
lines.push('');
if (FAST_PREVIEW) {
  lines.push('> ⚠️ **FAST PREVIEW — not an official number.** 2005 and/or 2014 were excluded for speed '
    + '(both are expensive to satisfy under the current champion-profile checks). True-by-construction '
    + 'and every reported project accuracy figure require all real seasons, no exclusions. Re-run with '
    + '"fast preview" off before trusting or recording this result anywhere.');
  lines.push('');
}
const ALL_SEASONS = Array.from({ length: 2026 - 2003 + 1 }, (_, i) => 2003 + i).filter(y => y !== 2020);
const EXPECTED = FAST_PREVIEW ? ALL_SEASONS.filter(y => y !== 2005 && y !== 2014) : ALL_SEASONS;
const seenSorted = seasonsSeen.slice().sort((a, b) => a - b);
const missing = EXPECTED.filter(y => !seenSorted.includes(y));

lines.push(`Seasons covered: ${seenSorted.join(', ')} (${seenSorted.length} of ${EXPECTED.length} expected)`);
if (missing.length > 0) {
  lines.push('');
  lines.push(`> ⚠️ **${missing.length} season(s) missing from this run: ${missing.join(', ')}** -- their matrix job(s) `
    + 'likely failed or timed out. The totals below are a partial pool, not the full official figure. Re-run (or '
    + 're-run just the failed jobs) before trusting these numbers.');
}
lines.push('');
lines.push('| Round | Graded | Correct | Accuracy |');
lines.push('|---|---:|---:|---:|');
let totG = 0, totC = 0;
for (const label of order) {
  const t = totals[label];
  if (!t) continue;
  const acc = (100 * t.correct / t.graded).toFixed(2);
  lines.push(`| ${label} | ${t.graded.toLocaleString()} | ${t.correct.toLocaleString()} | ${acc}% |`);
  totG += t.graded; totC += t.correct;
}
lines.push(`| **Overall (pooled)** | **${totG.toLocaleString()}** | **${totC.toLocaleString()}** | **${(100 * totC / totG).toFixed(2)}%** |`);
lines.push('');
lines.push(`Console errors across all jobs: **${totalConsoleErrors}**`);

const out = lines.join('\n');
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
}

// ---- downloadable PDF ----
const rows = order.map(label => {
  const t = totals[label];
  if (!t) return '';
  const acc = (100 * t.correct / t.graded).toFixed(2);
  return `<tr><td>${label}</td><td>${t.graded.toLocaleString()}</td><td>${t.correct.toLocaleString()}</td><td>${acc}%</td></tr>`;
}).join('\n');

await renderReportPdf({
  title: `Matrix backtest result${MODEL_LABEL ? ` -- ${esc(MODEL_LABEL)}` : ''}`,
  subtitle: `${seenSorted.length} of ${EXPECTED.length} expected seasons &middot; ${files.length} matrix job(s) &middot; generated ${new Date().toISOString().slice(0, 10)}`,
  bodyHtml: `
    ${FAST_PREVIEW ? '<div class="warn">FAST PREVIEW -- not an official number. 2005 and/or 2014 were excluded for speed; every reported project accuracy figure requires all real seasons, no exclusions.</div>' : ''}
    ${missing.length > 0 ? `<div class="warn">${missing.length} season(s) missing from this run: ${esc(missing.join(', '))} -- their matrix job(s) likely failed or timed out. These totals are a partial pool.</div>` : ''}
    <h2>Seasons covered</h2>
    <p>${seenSorted.join(', ')}</p>
    <h2>Accuracy by round</h2>
    <table><tr><th>Round</th><th>Graded</th><th>Correct</th><th>Accuracy</th></tr>
    ${rows}
    <tr><td><b>Overall (pooled)</b></td><td><b>${totG.toLocaleString()}</b></td><td><b>${totC.toLocaleString()}</b></td><td><b>${(100 * totC / totG).toFixed(2)}%</b></td></tr>
    </table>
    <h2>Console errors</h2>
    <p>${totalConsoleErrors} console error(s) across all jobs.</p>
  `,
  footer: 'Bracket Baker &middot; ci/aggregate.mjs',
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF}`);

if (totalConsoleErrors > 0) {
  console.error(`FAILING: ${totalConsoleErrors} console error(s) across the matrix run.`);
  process.exit(1);
}
