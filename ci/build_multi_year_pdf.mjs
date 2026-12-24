// "Phase thirty-eight" report builder. Aggregates the per-year JSON files
// produced by ci/multi_year_backtest.mjs (one matrix job per season, 2015-
// 2026 excluding 2020 -- no tournament that year) into a single PDF, laid
// out with ONE COLUMN PER CHECK STACK as explicitly requested: "format the
// pdf it makes one column for each check stack used, I want to know the
// accuracy for each year, the round by round accuracy, the highest score,
// and the estimated number possiblities in round from sweet 16 to final 4,
// also the overall total accuracy."
//
// Reuses the project's existing ci/report_pdf.mjs helper (Playwright/
// chromium page.pdf() from a built-up HTML string) -- same convention every
// other workflow's PDF uses (backtest.yml's aggregate job, tbc-check,
// custom_routing_search) -- rather than introducing a new PDF library.
//
// Usage: node ci/build_multi_year_pdf.mjs <artifacts-dir> [out.pdf]
import fs from 'fs';
import path from 'path';
import { renderReportPdf, esc } from './report_pdf.mjs';

const ARTIFACTS_DIR = process.argv[2] || './ci-artifacts';
const OUT_PDF = process.argv[3] || 'multi_year_backtest_report.pdf';

const STACK_ORDER = ['old', 'old_pos_neutral', 'old_all'];
const STACK_HEADERS = {
  old: 'OLD<br><span class="stacksub">405 shipped checks</span>',
  old_pos_neutral: '+ Pos &amp; Neutral<br><span class="stacksub">research, +735, 1,000 brackets</span>',
  old_all: '+ ALL qualifying<br><span class="stacksub">research, +1,400, 50 brackets &mdash; see note</span>',
};
const ROUND_ORDER = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'];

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

const byYear = {};
let totalConsoleErrors = 0;
for (const f of files) {
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  byYear[data.year] = data;
  totalConsoleErrors += data.consoleErrorCount || 0;
}
const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);

function pctCell(v) {
  return v == null ? '<span class="na">n/a</span>' : v.toFixed(1) + '%';
}

// ---- Per-year sections --------------------------------------------------
let yearSections = '';
for (const year of years) {
  const data = byYear[year];
  const ps = data.perStack;

  let html = `<h2>${year}</h2>`;
  html += '<table><thead><tr><th class="rowlabel">Metric</th>' +
    STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';

  // Overall accuracy
  html += '<tr class="hi"><td class="rowlabel">Overall accuracy (all picks, all rounds)</td>' +
    STACK_ORDER.map(k => `<td>${pctCell(ps[k] && ps[k].overallAccuracyPct)}</td>`).join('') + '</tr>';

  // Round-by-round accuracy
  for (const roundName of ROUND_ORDER) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${roundName} accuracy</td>` +
      STACK_ORDER.map(k => {
        const r = ps[k] && ps[k].rounds && ps[k].rounds.find(x => x.round === roundName);
        return `<td>${r ? pctCell(r.accuracyPct) + ` <span class="fine">(${r.correct}/${r.graded})</span>` : '<span class="na">n/a</span>'}</td>`;
      }).join('') + '</tr>';
  }

  // Highest (best) bracket score
  html += '<tr class="hi"><td class="rowlabel">Highest-scoring bracket (best of the batch)</td>' +
    STACK_ORDER.map(k => {
      const s = ps[k];
      if (!s || s.bestScore == null) return '<td><span class="na">n/a</span></td>';
      return `<td>${s.bestScore} / ${s.maxScore} <span class="fine">(${s.genCountRequested} brackets)</span></td>`;
    }).join('') + '</tr>';

  // Estimated number of possibilities, Sweet 16 -> Final Four (Analyze's baseline pass rates)
  html += '<tr><td class="rowlabel" colspan="4"><em>Estimated possibilities, Sweet 16 &rarr; Final Four (Analyze, baseline unconditioned pass rate)</em></td></tr>';
  for (const [key, label] of [['s16', 'Reaches Sweet 16'], ['e8', 'Reaches Elite Eight'], ['ff', 'Reaches Final Four / title game']]) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${label}</td>` +
      STACK_ORDER.map(k => {
        const a = ps[k] && ps[k].analyze && ps[k].analyze[key];
        if (!a) return '<td><span class="na">n/a</span></td>';
        const cond = a.conditionedPct != null ? ` <span class="fine">(conditioned: ${a.conditionedPct.toFixed(1)}%)</span>` : '';
        return `<td>${pctCell(a.baselinePct)}${cond}</td>`;
      }).join('') + '</tr>';
  }
  html += '</tbody></table>';
  yearSections += html;
}

// ---- Overall totals (pooled across all years) ----------------------------
const pooled = {}; // stack -> { graded, correct, bestScoreFraction: [ (best/max) per year ] }
for (const k of STACK_ORDER) pooled[k] = { graded: 0, correct: 0, bestSum: 0, maxSum: 0, bestCount: 0 };
for (const year of years) {
  const ps = byYear[year].perStack;
  for (const k of STACK_ORDER) {
    const s = ps[k];
    if (!s) continue;
    for (const r of s.rounds || []) { pooled[k].graded += r.graded; pooled[k].correct += r.correct; }
    if (s.bestScore != null && s.maxScore) { pooled[k].bestSum += s.bestScore; pooled[k].maxSum += s.maxScore; pooled[k].bestCount++; }
  }
}
let totalsHtml = '<h2>Overall totals (pooled across all ' + years.length + ' years)</h2>';
totalsHtml += '<table><thead><tr><th class="rowlabel">Metric</th>' +
  STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';
totalsHtml += '<tr class="hi"><td class="rowlabel">Overall total accuracy (every pick, every round, every year)</td>' +
  STACK_ORDER.map(k => {
    const p = pooled[k];
    const pct = p.graded ? 100 * p.correct / p.graded : null;
    return `<td>${pctCell(pct)} <span class="fine">(${p.correct}/${p.graded})</span></td>`;
  }).join('') + '</tr>';
totalsHtml += '<tr><td class="rowlabel">Average best-bracket score (as % of max possible)</td>' +
  STACK_ORDER.map(k => {
    const p = pooled[k];
    const pct = p.maxSum ? 100 * p.bestSum / p.maxSum : null;
    return `<td>${pctCell(pct)} <span class="fine">(avg over ${p.bestCount} years)</span></td>`;
  }).join('') + '</tr>';
totalsHtml += '</tbody></table>';

const missingYears = [2015, 2016, 2017, 2018, 2019, 2021, 2022, 2023, 2024, 2025, 2026].filter(y => !years.includes(y));
const warn = missingYears.length
  ? `<div class="warn"><strong>Incomplete run:</strong> no result found for ${missingYears.join(', ')} -- that matrix job either hasn't finished, failed, or timed out. Totals above only include the ${years.length} year(s) actually present.</div>`
  : '';
const errWarn = totalConsoleErrors > 0
  ? `<div class="warn"><strong>${totalConsoleErrors} browser console error(s)</strong> were logged across the runs that produced this report -- see each year's job log for detail.</div>`
  : '';

const subtitle = `2015&ndash;2026 (2020 excluded, no tournament that year) &middot; ` +
  `${STACK_ORDER.length} check stacks &middot; Analyze run once per year/stack &middot; ` +
  `brackets generated with the exact rejection-free sampler (Phase thirty-four/thirty-seven): ` +
  `1,000 for OLD and + Positive &amp; Neutral, 50 for + ALL qualifying`;
const footer = `+ ALL qualifying is capped at 50 brackets/year, not 1,000, by explicit agreement: measured directly ` +
  `(Phase thirty-seven old_all feasibility check), the exact sampler finds a valid bracket for this stack every ` +
  `time -- it never silently falls back to unconditioned random generation -- but still averages roughly 20 ` +
  `seconds/bracket, because this stack's own checks are the bottleneck, not the search method. 1,000/year for ` +
  `this one stack alone would be roughly 5.5 hours, which does not fit safely inside a single CI job alongside ` +
  `the other 2 stacks and the 3 Analyze runs for the same year. "Estimated possibilities, Sweet 16 to Final ` +
  `Four" numbers are Analyze's (Phase thirty-three) own baseline, unconditioned pass rates for each stage -- an ` +
  `exact Round-of-32-stage number was investigated and deliberately left off this report for the same reason ` +
  `it was left off the simulator page itself (measured ~10 hours unconditioned / 80+ minutes per conditioned ` +
  `scenario, with no possible shortcut).`;

const css = `
  .stacksub { font-weight: normal; font-size: 8.5px; opacity: 0.85; }
  td.rowlabel, th.rowlabel { text-align: left; white-space: nowrap; }
  tr.hi td { font-weight: 600; background: #eef0f6 !important; }
  .na { color: #aaa; font-style: italic; }
  .fine { color: #777; font-size: 9px; }
  h2 { page-break-before: always; }
  h2:first-of-type { page-break-before: auto; }
`;

const bodyHtml = `<style>${css}</style>${warn}${errWarn}${totalsHtml}${yearSections}`;

await renderReportPdf({
  title: 'Multi-Year, Multi-Stack Backtest',
  subtitle,
  bodyHtml,
  footer: esc(footer),
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF} (${years.length} year(s): ${years.join(', ')})`);
