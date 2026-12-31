// "Phase forty-three" report builder. Aggregates the per-(year, stack,
// model) JSON files produced by ci/multi_year_backtest.mjs --model=... into
// a single PDF, answering the explicit follow-up question this project's
// own model-comparison research (182/186_build_model_comparison_report, in
// pretourney_v2) never actually tested: that work measured which win-
// probability model best complements the checks under the OLD-era
// structural stack ONLY, before the research-candidate stacks (+ Pos &
// Neutral / + ALL qualifying) existed. This report is the 11-year x
// 3-stack x N-model matrix that closes that gap for real.
//
// Layout: a headline MODEL x STACK summary (pooled overall accuracy, and
// pooled best-bracket-score-as-%-of-max) first -- the direct answer to
// "which model pairs best with which stack" -- followed by full per-model
// detail sections, each using the exact per-year/per-stack table+histogram
// layout ci/build_multi_year_pdf.mjs already established, just repeated
// once per model.
//
// Usage: node ci/build_multi_model_pdf.mjs <artifacts-dir> [out.pdf]
import fs from 'fs';
import path from 'path';
import { renderReportPdf, esc } from './report_pdf.mjs';

const ARTIFACTS_DIR = process.argv[2] || './ci-artifacts';
const OUT_PDF = process.argv[3] || 'multi_model_backtest_report.pdf';

const ALL_YEARS = [2015, 2016, 2017, 2018, 2019, 2021, 2022, 2023, 2024, 2025, 2026];
const STACK_ORDER = ['old', 'old_pos', 'old_all', 'extra'];
const STACK_HEADERS = {
  // Count verified against ci/build_all_checks_pdf.mjs's own live-computed
  // total (read directly from docs/simulator.html); keep these two in sync
  // if the shipped check set ever changes.
  old: 'OLD<br><span class="stacksub">404 shipped checks</span>',
  old_pos: '+ Pos &amp; Neutral<br><span class="stacksub">research, +735</span>',
  old_all: '+ ALL qualifying<br><span class="stacksub">research, +1,400 &mdash; see note</span>',
  extra: '+ ALL qualifying<br>+ 200 extra<br><span class="stacksub">research, zimbalance, tolerant</span>',
};
const ROUND_ORDER = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'];
// Golden first (the long-standing default/reference), then the rest in the
// same order the page's own model selector lists them.
const MODEL_ORDER = ['golden', 'golden_v2', 'diamond', 'hybrid2', 'hybrid2recal', 'roundopt', 'hybrid', 'baseline', 'threeway', 'search1', 'search2', 'search3', 'search4', 'search5'];
const MODEL_LABELS = {
  baseline: 'Baseline', threeway: '3-way', hybrid: 'Hybrid 1.0', hybrid2: 'Hybrid 2.0',
  hybrid2recal: 'Hybrid 2.0 Recalibrated', roundopt: 'Round-Optimized',
  search1: 'Search 1', search2: 'Search 2', search3: 'Search 3', search4: 'Search 4', search5: 'Search 5',
  golden: 'Golden', golden_v2: 'Golden v2', diamond: 'Diamond',
};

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

// byModel[model][year][stack] = the parsed per-(year,stack,model) result
const byModel = {};
let totalConsoleErrors = 0;
const erroredCombos = []; // { year, stack, model, error }
for (const f of files) {
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  const model = data.model || 'golden'; // older artifacts from before --model existed
  if (!byModel[model]) byModel[model] = {};
  if (!byModel[model][data.year]) byModel[model][data.year] = {};
  byModel[model][data.year][data.stack] = data;
  totalConsoleErrors += data.consoleErrorCount || 0;
  if (data.error) erroredCombos.push({ year: data.year, stack: data.stack, model, error: data.error });
}
const modelsSeen = Object.keys(byModel);
const models = MODEL_ORDER.filter(m => modelsSeen.includes(m)).concat(modelsSeen.filter(m => !MODEL_ORDER.includes(m)));

function pctCell(v) {
  return v == null ? '<span class="na">n/a</span>' : v.toFixed(1) + '%';
}
function cellContent(s, render) {
  if (!s) return '<span class="na">no result</span>';
  if (s.error) return `<span class="errcell">failed: ${esc(s.error)}</span>`;
  return render(s);
}

// ---- Headline summary: pooled overall accuracy, MODEL x STACK -----------
function pool(model) {
  const byYear = byModel[model] || {};
  const p = {};
  for (const k of STACK_ORDER) p[k] = { graded: 0, correct: 0, bestSum: 0, maxSum: 0, bestCount: 0, nYears: 0, nErr: 0, nMissing: 0 };
  for (const year of ALL_YEARS) {
    const ps = byYear[year] || {};
    for (const k of STACK_ORDER) {
      const s = ps[k];
      if (!s) { p[k].nMissing++; continue; }
      if (s.error) { p[k].nErr++; continue; }
      p[k].nYears++;
      for (const r of s.rounds || []) { p[k].graded += r.graded; p[k].correct += r.correct; }
      if (s.bestScore != null && s.maxScore) { p[k].bestSum += s.bestScore; p[k].maxSum += s.maxScore; p[k].bestCount++; }
    }
  }
  return p;
}
const pooledByModel = Object.fromEntries(models.map(m => [m, pool(m)]));

// rawValFn is optional: a (pooled-stack-object) -> number|null extractor
// sharing cellFn's underlying metric but without its display formatting.
// When exactly 2 models are present (the model_a/model_b picker workflow's
// normal case, Phase forty-three's later addition), it's used to add one
// more row: model_b minus model_a, in percentage points, per stack -- the
// same delta-row idea ci/check_group_test.mjs already uses for its own
// 2-model comparisons.
function summaryTable(title, cellFn, note, rawValFn) {
  let html = `<h2>${title}</h2>`;
  if (note) html += `<p class="section-note">${note}</p>`;
  html += '<table><thead><tr><th class="rowlabel">Model</th>' +
    STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';
  for (const m of models) {
    const p = pooledByModel[m];
    html += `<tr${(m === 'golden' || m === 'diamond') ? ' class="hi"' : ''}><td class="rowlabel">${esc(MODEL_LABELS[m] || m)}</td>` +
      STACK_ORDER.map(k => `<td>${cellFn(p[k])}</td>`).join('') + '</tr>';
  }
  if (rawValFn && models.length === 2) {
    const [mA, mB] = models;
    html += `<tr class="deltarow"><td class="rowlabel"><em>&Delta; (${esc(MODEL_LABELS[mB] || mB)} &minus; ${esc(MODEL_LABELS[mA] || mA)})</em></td>` +
      STACK_ORDER.map(k => {
        const a = rawValFn(pooledByModel[mA][k]);
        const b = rawValFn(pooledByModel[mB][k]);
        if (a == null || b == null) return '<td class="na">n/a</td>';
        const d = b - a;
        return `<td>${d >= 0 ? '+' : ''}${d.toFixed(2)}pp</td>`;
      }).join('') + '</tr>';
  }
  html += '</tbody></table>';
  return html;
}

const accPct = p => (p.graded ? 100 * p.correct / p.graded : null);
const bestPct = p => (p.maxSum ? 100 * p.bestSum / p.maxSum : null);

const accSummary = summaryTable(
  'Headline: overall accuracy by model &times; check stack (pooled across all successful years)',
  p => {
    const pct = accPct(p);
    return pct == null ? '<span class="na">no data</span>' : `${pct.toFixed(2)}% <span class="fine">(${p.nYears}/${ALL_YEARS.length} yr${p.nErr ? `, ${p.nErr} failed` : ''}${p.nMissing ? `, ${p.nMissing} missing` : ''})</span>`;
  },
  'Golden and Diamond\u2019s rows are highlighted -- Golden is the long-standing default this project has always run with, Diamond is its later re-searched successor and the page\u2019s current shipped default; every other row is the same (year, stack) matrix with a different win-probability model selected instead, nothing else changed.',
  accPct
);

const bestSummary = summaryTable(
  'Headline: average best-bracket score (as % of max possible) by model &times; check stack',
  p => {
    const pct = bestPct(p);
    return pct == null ? '<span class="na">no data</span>' : `${pct.toFixed(2)}% <span class="fine">(avg over ${p.bestCount} yr)</span>`;
  },
  null,
  bestPct
);

// ---- Per-model detail sections (reuses the original per-year layout) ----
function buildModelDetail(model) {
  const byYear = byModel[model] || {};
  const years = ALL_YEARS.filter(y => byYear[y]);
  let out = `<h1 class="modelhead">Model: ${esc(MODEL_LABELS[model] || model)}</h1>`;
  for (const year of years) {
    const ps = byYear[year];
    let html = `<h2>${year}</h2>`;
    html += '<table><thead><tr><th class="rowlabel">Metric</th>' +
      STACK_ORDER.map(k => `<th>${STACK_HEADERS[k]}</th>`).join('') + '</tr></thead><tbody>';

    html += '<tr class="hi"><td class="rowlabel">Overall accuracy (all picks, all rounds)</td>' +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => pctCell(s.overallAccuracyPct))}</td>`).join('') + '</tr>';

    for (const roundName of ROUND_ORDER) {
      html += `<tr><td class="rowlabel">&nbsp;&nbsp;${roundName} accuracy</td>` +
        STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
          const r = (s.rounds || []).find(x => x.round === roundName);
          return r ? pctCell(r.accuracyPct) + ` <span class="fine">(${r.correct}/${r.graded})</span>` : '<span class="na">n/a</span>';
        })}</td>`).join('') + '</tr>';
    }

    html += '<tr class="hi"><td class="rowlabel">Highest-scoring bracket (best of the batch)</td>' +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s =>
        s.bestScore == null ? '<span class="na">n/a</span>' : `${s.bestScore} / ${s.maxScore} <span class="fine">(${s.genCountRequested} brackets)</span>`
      )}</td>`).join('') + '</tr>';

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
    html += '</tbody></table>';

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
    out += html;
  }
  return out;
}

let detailSections = '';
for (const m of models) detailSections += buildModelDetail(m);

// ---- Warnings -------------------------------------------------------------
const expectedCombos = models.length * ALL_YEARS.length * STACK_ORDER.length;
let actualCombos = 0;
for (const m of models) for (const y of ALL_YEARS) for (const k of STACK_ORDER) if (byModel[m] && byModel[m][y] && byModel[m][y][k]) actualCombos++;
const missingCount = expectedCombos - actualCombos - erroredCombos.length;

let warn = '';
warn += `<div class="warn"><strong>${models.length} model(s) &times; ${ALL_YEARS.length} year(s) &times; ${STACK_ORDER.length} stack(s) = ${expectedCombos} possible combos.</strong> ` +
  `${actualCombos} succeeded, ${erroredCombos.length} errored, ${Math.max(0, missingCount)} missing (no result file at all -- that matrix job hasn't finished or its artifact didn't upload).</div>`;
if (erroredCombos.length) {
  warn += `<div class="warn"><strong>${erroredCombos.length} combo(s) failed with an error</strong> (shown inline in red in the per-model sections below): ` +
    erroredCombos.slice(0, 40).map(c => `${c.year}/${c.stack}/${c.model}: ${esc(c.error)}`).join(' &middot; ') +
    (erroredCombos.length > 40 ? ` &middot; (+${erroredCombos.length - 40} more)` : '') + `</div>`;
}
const errWarn = totalConsoleErrors > 0
  ? `<div class="warn"><strong>${totalConsoleErrors} browser console error(s)</strong> were logged across the runs that produced this report -- see each job's log for detail.</div>`
  : '';

const subtitle = `2015&ndash;2026 (2020 excluded) &middot; ${models.length} model(s) &times; ${STACK_ORDER.length} check stacks &times; ${ALL_YEARS.length} years, each its own job &middot; ` +
  `brackets generated with the exact rejection-free sampler: up to 1,000 per (year, stack, model)`;
const footer = `This report exists to close a gap in this project's own earlier model-comparison research (182/186_build_model_comparison_report.py, ` +
  `pretourney_v2): that work measured which win-probability model best complements the checks, but only ever against the OLD-era structural stack -- ` +
  `it predates the + Positive &amp; Neutral and + ALL qualifying research-candidate stacks entirely and was never re-run against them. This is that ` +
  `re-run, for real, across all 3 stacks. "Golden" (highlighted) is the long-standing default that every other report in this project has used; ` +
  `"Diamond" (also highlighted) is Golden's own later re-searched successor and the page's current shipped default. Every ` +
  `other row/section here is the exact same (year, stack) matrix with nothing changed except which model drives the simulation. + ALL qualifying used to ` +
  `remain the slow stack (~20s/bracket, up to ~5.5 hours/year in a slow year); "Phase sixty-six" replaced the exact sampler's slow Round-of-64-level ` +
  `exhaustive scan with a forced-pick draw-and-retry, measured at ~0.9s/bracket on this project's own hardest documented combo -- that speed difference ` +
  `comes from the SAMPLER, not from which model is selected, so swapping models here still does not materially change any one job's own timeout risk, ` +
  `it's just a much smaller risk than it used to be.`;

const css = `
  .stacksub { font-weight: normal; font-size: 8.5px; opacity: 0.85; }
  td.rowlabel, th.rowlabel { text-align: left; white-space: nowrap; }
  tr.hi td { font-weight: 600; background: #eef0f6 !important; }
  tr.deltarow td { font-weight: 600; border-top: 1.5px solid #888; }
  .na { color: #aaa; font-style: italic; }
  .fine { color: #777; font-size: 9px; }
  .errcell { color: #a23; font-weight: 600; font-size: 10px; }
  h2 { page-break-before: always; }
  h1.modelhead { page-break-before: always; margin-top: 0; font-size: 20px; border-top: 3px solid #2a2a60; padding-top: 10px; }
  h2:first-of-type { page-break-before: auto; }
  .histwrap { display: flex; align-items: flex-end; gap: 2px; height: 48px; width: 100%; }
  .hbar { flex: 1 1 0; background: #8a93b8; border-radius: 1px 1px 0 0; min-width: 4px; }
  .hbar-best { background: #c9972e; }
  .hbar-best-label { color: #c9972e; font-weight: 700; }
  .section-note { color: #555; font-size: 9.5px; margin: 2px 0 8px; }
`;

const bodyHtml = `<style>${css}</style>${warn}${errWarn}${accSummary}${bestSummary}${detailSections}`;

await renderReportPdf({
  title: 'Multi-Model, Multi-Year, Multi-Stack Backtest',
  subtitle,
  bodyHtml,
  footer: esc(footer),
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF} (${models.length} model(s): ${models.join(', ')})`);
