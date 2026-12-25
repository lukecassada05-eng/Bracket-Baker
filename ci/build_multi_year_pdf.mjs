// "Phase thirty-eight" (revised) report builder. Aggregates the per-
// (year, stack) JSON files produced by ci/multi_year_backtest.mjs -- one
// matrix job per (season, check stack) pair, 11 years x 3 stacks, since a
// real CI run showed one shared-job-per-year design lets a single slow or
// failing stack take the other 2 stacks' good results down with it -- into
// a single PDF, laid out with ONE COLUMN PER CHECK STACK as explicitly
// requested: "format the pdf it makes one column for each check stack
// used, I want to know the accuracy for each year, the round by round
// accuracy, the highest score, and the estimated number possiblities in
// round from sweet 16 to final 4, also the overall total accuracy."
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

const ALL_YEARS = [2015, 2016, 2017, 2018, 2019, 2021, 2022, 2023, 2024, 2025, 2026];
const STACK_ORDER = ['old', 'old_pos_neutral', 'old_all'];
const STACK_HEADERS = {
  // Count verified against ci/build_all_checks_pdf.mjs's own live-computed
  // total (read directly from docs/simulator.html); keep these two in sync
  // if the shipped check set ever changes.
  old: 'OLD<br><span class="stacksub">404 shipped checks</span>',
  old_pos_neutral: '+ Pos &amp; Neutral<br><span class="stacksub">research, +735</span>',
  old_all: '+ ALL qualifying<br><span class="stacksub">research, +1,400 &mdash; see note</span>',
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

// byYear[year][stack] = the parsed per-(year,stack) result object
const byYear = {};
let totalConsoleErrors = 0;
const erroredCombos = []; // { year, stack, error }
for (const f of files) {
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!byYear[data.year]) byYear[data.year] = {};
  byYear[data.year][data.stack] = data;
  totalConsoleErrors += data.consoleErrorCount || 0;
  if (data.error) erroredCombos.push({ year: data.year, stack: data.stack, error: data.error });
}
const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);

function pctCell(v) {
  return v == null ? '<span class="na">n/a</span>' : v.toFixed(1) + '%';
}

function cellContent(s, render) {
  if (!s) return '<span class="na">no result</span>';
  if (s.error) return `<span class="errcell">failed: ${esc(s.error)}</span>`;
  return render(s);
}

// ---- Per-year sections --------------------------------------------------
let yearSections = '';
for (const year of years) {
  const ps = byYear[year];

  let html = `<h2>${year}</h2>`;
  html += '<table><thead><tr><th class="rowlabel">Metric</th>' +
    STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';

  // Overall accuracy
  html += '<tr class="hi"><td class="rowlabel">Overall accuracy (all picks, all rounds)</td>' +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => pctCell(s.overallAccuracyPct))}</td>`).join('') + '</tr>';

  // Round-by-round accuracy
  for (const roundName of ROUND_ORDER) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${roundName} accuracy</td>` +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
        const r = (s.rounds || []).find(x => x.round === roundName);
        return r ? pctCell(r.accuracyPct) + ` <span class="fine">(${r.correct}/${r.graded})</span>` : '<span class="na">n/a</span>';
      })}</td>`).join('') + '</tr>';
  }

  // Highest (best) bracket score
  html += '<tr class="hi"><td class="rowlabel">Highest-scoring bracket (best of the batch)</td>' +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s =>
      s.bestScore == null ? '<span class="na">n/a</span>' : `${s.bestScore} / ${s.maxScore} <span class="fine">(${s.genCountRequested} brackets)</span>`
    )}</td>`).join('') + '</tr>';

  // Estimated number of possibilities, Sweet 16 -> Final Four (Analyze's baseline pass rates)
  html += '<tr><td class="rowlabel" colspan="4"><em>Estimated possibilities, Sweet 16 &rarr; Final Four (Analyze, baseline unconditioned pass rate)</em></td></tr>';
  for (const [key, label] of [['s16', 'Reaches Sweet 16'], ['e8', 'Reaches Elite Eight'], ['ff', 'Reaches Final Four / title game']]) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${label}</td>` +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
        const a = s.analyze && s.analyze[key];
        if (!a) return '<span class="na">n/a</span>';
        const cond = a.conditionedPct != null ? ` <span class="fine">(conditioned: ${a.conditionedPct.toFixed(1)}%)</span>` : '';
        return pctCell(a.baselinePct) + cond;
      })}</td>`).join('') + '</tr>';
  }

  // "Phase thirty-nine" explicit request: "could you estimate the number
  // of possible bracket combinations ... for each year after each check
  // stack". These are literal combinatorial counts (passing / considered)
  // at each stage's own search space -- free byproduct of the same
  // Analyze search above, not an extra workflow step. "Passing" is the
  // count of combinations that clear the stack's checks at that stage;
  // "considered" is the full unconditioned size of that stage's search
  // space. Both are per-stage, not a single whole-bracket total (a true
  // whole-bracket count would need the Round-of-64/R32-stage search that
  // Analyze itself deliberately leaves out -- see the note below).
  html += '<tr><td class="rowlabel" colspan="4"><em>Estimated bracket combinations passing / considered at each stage</em></td></tr>';
  for (const [key, label] of [['s16', 'Sweet 16 stage'], ['e8', 'Elite Eight stage'], ['ff', 'Final Four stage']]) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${label}</td>` +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
        const a = s.analyze && s.analyze[key];
        if (!a || !a.baselineCombinations) return '<span class="na">n/a</span>';
        const b = a.baselineCombinations;
        const cond = a.conditionedCombinations ? ` <span class="fine">(conditioned: ${a.conditionedCombinations.passing.toLocaleString()} / ${a.conditionedCombinations.total.toLocaleString()})</span>` : '';
        return `${b.passing.toLocaleString()} / ${b.total.toLocaleString()}${cond}`;
      })}</td>`).join('') + '</tr>';
  }
  html += '</tbody></table>';

  // "Phase forty" explicit request: "add a histogram of bracket scores to
  // each 3 stack per year". Bins are shared across all 3 stacks for THIS
  // year (same lo/hi, same bin width) so the three panels are visually
  // comparable -- a wider/flatter histogram for one stack actually means a
  // wider spread of scores, not just a differently-scaled x-axis. Built
  // from the full per-trial score list each (year, stack) run exports
  // (Phase forty), not just the single best-score summary already shown
  // above.
  const scoreSets = STACK_ORDER.map(k => (ps[k] && !ps[k].error && Array.isArray(ps[k].scores)) ? ps[k].scores : []);
  const allScores = scoreSets.flat();
  if (allScores.length >= 2) {
    const lo = Math.min(...allScores), hi = Math.max(...allScores);
    const BINS = 12;
    const span = Math.max(hi - lo, 1);
    const binWidth = span / BINS;
    const binIndex = s => Math.min(BINS - 1, Math.max(0, Math.floor((s - lo) / binWidth)));
    html += '<table><thead><tr><th class="rowlabel" style="width:14%;">&nbsp;</th>' +
      STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';
    html += '<tr><td class="rowlabel"><em>Score distribution<br><span class="fine">(shared bins this year)</span></em></td>' +
      STACK_ORDER.map((k, i) => {
        const s = ps[k];
        const scores = scoreSets[i];
        if (!s || s.error) return `<td>${cellContent(s, () => '')}</td>`;
        if (!scores.length) return '<td><span class="na">no score data</span></td>';
        const counts = new Array(BINS).fill(0);
        scores.forEach(v => counts[binIndex(v)]++);
        const maxCount = Math.max(...counts, 1);
        const bestIdx = (s.bestScore != null) ? binIndex(s.bestScore) : -1;
        const bars = counts.map((c, bi) =>
          `<div class="hbar${bi === bestIdx ? ' hbar-best' : ''}" style="height:${Math.max(2, Math.round(100 * c / maxCount))}%;" title="${c} bracket(s), ${Math.round(lo + bi * binWidth)}&ndash;${Math.round(lo + (bi + 1) * binWidth)} pts"></div>`
        ).join('');
        return `<td><div class="histwrap">${bars}</div>` +
          `<div class="fine">${Math.round(lo)}&ndash;${Math.round(hi)} pts &middot; n=${scores.length}` +
          (bestIdx >= 0 ? ' &middot; <span class="hbar-best-label">&#9650;</span> best' : '') + '</div></td>';
      }).join('') + '</tr>';
    html += '</tbody></table>';
  }

  yearSections += html;
}

// ---- Overall totals (pooled across all years, successful combos only) ---
const pooled = {};
for (const k of STACK_ORDER) pooled[k] = { graded: 0, correct: 0, bestSum: 0, maxSum: 0, bestCount: 0 };
for (const year of years) {
  const ps = byYear[year];
  for (const k of STACK_ORDER) {
    const s = ps[k];
    if (!s || s.error) continue;
    for (const r of s.rounds || []) { pooled[k].graded += r.graded; pooled[k].correct += r.correct; }
    if (s.bestScore != null && s.maxScore) { pooled[k].bestSum += s.bestScore; pooled[k].maxSum += s.maxScore; pooled[k].bestCount++; }
  }
}
let totalsHtml = '<h2>Overall totals (pooled across all successful year/stack results)</h2>';
totalsHtml += '<table><thead><tr><th class="rowlabel">Metric</th>' +
  STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';
totalsHtml += '<tr class="hi"><td class="rowlabel">Overall total accuracy (every pick, every round, every successful year)</td>' +
  STACK_ORDER.map(k => {
    const p = pooled[k];
    const pct = p.graded ? 100 * p.correct / p.graded : null;
    return `<td>${pctCell(pct)} <span class="fine">(${p.correct}/${p.graded})</span></td>`;
  }).join('') + '</tr>';
totalsHtml += '<tr><td class="rowlabel">Average best-bracket score (as % of max possible)</td>' +
  STACK_ORDER.map(k => {
    const p = pooled[k];
    const pct = p.maxSum ? 100 * p.bestSum / p.maxSum : null;
    return `<td>${pctCell(pct)} <span class="fine">(avg over ${p.bestCount} year/stack result(s))</span></td>`;
  }).join('') + '</tr>';
totalsHtml += '</tbody></table>';

const missingYears = ALL_YEARS.filter(y => !years.includes(y));
const missingCombos = [];
for (const y of years) for (const k of STACK_ORDER) if (!byYear[y][k]) missingCombos.push(`${y}/${k}`);
let warn = '';
if (missingYears.length) {
  warn += `<div class="warn"><strong>No result at all for:</strong> ${missingYears.join(', ')} -- none of those years' matrix jobs produced a result file yet.</div>`;
}
if (missingCombos.length) {
  warn += `<div class="warn"><strong>Missing (year/stack) combos:</strong> ${missingCombos.join(', ')} -- that matrix job hasn't finished or its artifact didn't upload.</div>`;
}
if (erroredCombos.length) {
  warn += `<div class="warn"><strong>${erroredCombos.length} (year/stack) combo(s) failed with an error</strong> (shown inline in red below): ` +
    erroredCombos.map(c => `${c.year}/${c.stack}: ${esc(c.error)}`).join(' &middot; ') + `</div>`;
}
const errWarn = totalConsoleErrors > 0
  ? `<div class="warn"><strong>${totalConsoleErrors} browser console error(s)</strong> were logged across the runs that produced this report -- see each job's log for detail.</div>`
  : '';

const subtitle = `2015&ndash;2026 (2020 excluded, no tournament that year) &middot; ` +
  `${STACK_ORDER.length} check stacks, each its own job &middot; Analyze run once per year/stack &middot; ` +
  `brackets generated with the exact rejection-free sampler (Phase thirty-four/thirty-seven): up to 1,000 per year/stack`;
const footer = `+ ALL qualifying's own structural checks are the bottleneck for this stack, not the search method -- measured ` +
  `directly (Phase thirty-seven feasibility check), the exact sampler finds a valid bracket for it every time, but still ` +
  `averages roughly 20 seconds/bracket, so 1,000/year can take ~5.5 hours in a slow year. Since each (year, stack) pair is ` +
  `now its own CI job (Phase thirty-eight revision), a slow year for this stack no longer risks the other 2 stacks' or ` +
  `other years' results -- only that one cell can come back missing or marked failed above if it runs past its own job's ` +
  `timeout. "Estimated possibilities, Sweet 16 to Final Four" numbers are Analyze's (Phase thirty-three) own baseline, ` +
  `unconditioned pass rates for each stage -- an exact Round-of-32-stage number was investigated and deliberately left off ` +
  `this report for the same reason it was left off the simulator page itself (measured ~10 hours unconditioned / 80+ ` +
  `minutes per conditioned scenario, with no possible shortcut). "Estimated bracket combinations passing / considered" ` +
  `(Phase thirty-nine) are literal counts from that same Analyze search, not an extra step: passing is how many of a ` +
  `stage's candidate combinations clear this stack's checks, considered is the full unconditioned size of that stage's ` +
  `search space -- each is per-stage (Sweet 16 / Elite Eight / Final Four separately), not one whole-bracket total, since ` +
  `a true whole-bracket count would need the same Round-of-32-stage search Analyze itself leaves out above. "Score ` +
  `distribution" (Phase forty) histograms the full per-trial score list each run exports (not just its best score, ` +
  `already shown above), using the SAME bins for all 3 stacks in a given year -- gold bar marks whichever bin the ` +
  `batch's best score fell into -- so a stack that looks wider here genuinely has a wider spread of outcomes that year, ` +
  `not just a rescaled axis.`;

const css = `
  .stacksub { font-weight: normal; font-size: 8.5px; opacity: 0.85; }
  td.rowlabel, th.rowlabel { text-align: left; white-space: nowrap; }
  tr.hi td { font-weight: 600; background: #eef0f6 !important; }
  .na { color: #aaa; font-style: italic; }
  .fine { color: #777; font-size: 9px; }
  .errcell { color: #a23; font-weight: 600; font-size: 10px; }
  h2 { page-break-before: always; }
  h2:first-of-type { page-break-before: auto; }
  .histwrap { display: flex; align-items: flex-end; gap: 2px; height: 48px; width: 100%; }
  .hbar { flex: 1 1 0; background: #8a93b8; border-radius: 1px 1px 0 0; min-width: 4px; }
  .hbar-best { background: #c9972e; }
  .hbar-best-label { color: #c9972e; font-weight: 700; }
`;

const bodyHtml = `<style>${css}</style>${warn}${errWarn}${totalsHtml}${yearSections}`;

await renderReportPdf({
  title: 'Multi-Year, Multi-Stack Backtest',
  subtitle,
  bodyHtml,
  footer: esc(footer),
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF} (${years.length} year(s) with at least one result: ${years.join(', ')})`);
