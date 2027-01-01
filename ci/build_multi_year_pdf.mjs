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
// BASE_STACK_ORDER is the 4 real check stacks, unchanged from before.
// "_locked" variants (explicit request: "have it run a copy of the each
// stack with the locks apart of it") are ci/multi_year_backtest.mjs's
// --experimentalLocks runs of that SAME stack with the experimental
// absolute-threshold Sweet-16 locks (elo/adjem/rs -- see
// EXPERIMENTAL_ABS_LOCK_RULES in docs/simulator.html) also active --
// never a real button on the page, just a different `stack` value in the
// output JSON so they group into their own column here. Listed right
// after their unlocked counterpart for easy side-by-side comparison.
// Built dynamically, AFTER parsing the result files below (see
// STACK_ORDER's real assignment near the bottom of the parse loop), so a
// run of the ORIGINAL (non-quick) workflow -- which never produces
// "_locked" files -- still renders exactly 4 columns, unchanged.
const BASE_STACK_ORDER = ['old', 'old_pos', 'old_all', 'extra'];
const STACK_HEADERS = {
  // Count verified against ci/build_all_checks_pdf.mjs's own live-computed
  // total (read directly from docs/simulator.html); keep these two in sync
  // if the shipped check set ever changes.
  old: 'OLD<br><span class="stacksub">404 shipped checks</span>',
  old_pos: '+ Pos &amp; Neutral<br><span class="stacksub">research, +735</span>',
  old_all: '+ ALL qualifying<br><span class="stacksub">research, +1,400 &mdash; see note</span>',
  // "extra" added this phase: old_all + 200 zimbalance research candidates
  // (individually fragile, given real tolerance -- old_all's own live
  // safety threshold plus a 28-failure margin). See docs/simulator.html's
  // CANDGROUP_EXTRA_ZIMBALANCE comment for the full story, including the
  // kind:"imbalance" vs kind:"zimbalance" mix-up found and fixed live.
  extra: '+ ALL qualifying<br>+ 200 extra<br><span class="stacksub">research, zimbalance, tolerant</span>',
};
for (const k of BASE_STACK_ORDER) {
  STACK_HEADERS[`${k}_locked`] = STACK_HEADERS[k] + '<br><span class="stacksub">+ experimental abs-locks (elo/adjem/rs)</span>';
}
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

// "Phase forty-nine" addition: old_all's generation is now sharded across
// multiple parallel CI jobs (see .github/workflows/multi_year_backtest.yml
// and ci/multi_year_backtest.mjs's --shard/--shardCount/--skipAnalyze),
// since a single job's own time budget couldn't get old_all close to its
// requested bracket count in a slow year even with every other fix applied
// (measured live: this stack's ~20-26s/successful-bracket cost means 1,000
// brackets can genuinely take 5.5+ hours -- more wall time than one job
// safely has, but easily covered by N jobs running that same budget in
// PARALLEL). Each shard produces its own partial JSON for the SAME (year,
// stack) pair -- group by (year, stack) first, then merge each group into
// one logical result, before doing anything else with it. A (year, stack)
// with only one file (every non-sharded combo, i.e. old/old_pos,
// and any already-existing single-shard run) merges trivially to itself.
function mergeShardResults(dataList) {
  if (dataList.length === 1) return dataList[0];
  const sorted = dataList.slice().sort((a, b) => (a.shard || 0) - (b.shard || 0));
  // The shard carrying real Analyze data (shard 0, unless --skipAnalyze
  // wasn't set the way the workflow expects) is the source for every
  // field Analyze alone produces -- generation count/seed doesn't change
  // those numbers, so there is nothing to merge there, only something to
  // pick.
  const primary = sorted.find(d => d.analyze && Object.keys(d.analyze).length) || sorted[0];
  const merged = {
    ...primary,
    shard: null, shardCount: sorted.length,
    genCountRequested: sorted.reduce((s, d) => s + (d.genCountRequested || 0), 0),
  };

  // rounds: sum pointsEarned/graded/correct per round across shards (match
  // by round label, same order every shard reports them in), then
  // recompute each round's own accuracyPct and the overall one from the
  // summed totals -- never average the shards' own already-rounded
  // percentages, which would silently misweight a shard that completed
  // fewer brackets than another.
  const roundMap = new Map();
  for (const d of sorted) {
    for (const r of (d.rounds || [])) {
      let acc = roundMap.get(r.round);
      if (!acc) { acc = { round: r.round, pointsEarned: 0, graded: 0, correct: 0 }; roundMap.set(r.round, acc); }
      acc.pointsEarned += r.pointsEarned || 0;
      acc.graded += r.graded || 0;
      acc.correct += r.correct || 0;
    }
  }
  merged.rounds = ROUND_ORDER.filter(r => roundMap.has(r)).map(r => {
    const acc = roundMap.get(r);
    return { ...acc, accuracyPct: acc.graded > 0 ? (100 * acc.correct / acc.graded) : null };
  });
  const totalGraded = merged.rounds.reduce((s, r) => s + r.graded, 0);
  const totalCorrect = merged.rounds.reduce((s, r) => s + r.correct, 0);
  merged.overallAccuracyPct = totalGraded > 0 ? (100 * totalCorrect / totalGraded) : null;

  merged.scores = sorted.flatMap(d => d.scores || []);
  merged.bestScore = sorted.reduce((best, d) => (d.bestScore != null && (best == null || d.bestScore > best)) ? d.bestScore : best, null);
  merged.maxScore = sorted.map(d => d.maxScore).find(v => v != null) ?? null;

  const anyTruncated = sorted.some(d => d.genTruncated);
  const totalCompleted = sorted.reduce((s, d) => {
    const m = /generated\s+([\d,]+)\s*\/\s*([\d,]+)\s*requested/i.exec(d.genStatus || '');
    return s + (m ? parseInt(m[1].replace(/,/g, ''), 10) : (d.genTruncated === false ? (d.genCountRequested || 0) : 0));
  }, 0);
  merged.genTruncated = anyTruncated;
  merged.genStatus = anyTruncated
    ? `Done across ${sorted.length} shards (generated ${totalCompleted.toLocaleString()} / ${merged.genCountRequested.toLocaleString()} requested total -- at least one shard hit its time budget)`
    : `Done across ${sorted.length} shards (generated ${totalCompleted.toLocaleString()} / ${merged.genCountRequested.toLocaleString()} requested total)`;

  merged.consoleErrorCount = sorted.reduce((s, d) => s + (d.consoleErrorCount || 0), 0);
  merged.consoleErrors = sorted.flatMap(d => d.consoleErrors || []).slice(0, 20);
  const shardErrors = sorted.filter(d => d.error).map(d => `shard ${d.shard}: ${d.error}`);
  merged.error = shardErrors.length ? shardErrors.join(' | ') : null;

  return merged;
}

// byYear[year][stack] = the merged per-(year,stack) result object
const byYear = {};
const rawGroups = new Map(); // "year|stack" -> [data, ...]
for (const f of files) {
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  const key = `${data.year}|${data.stack}`;
  if (!rawGroups.has(key)) rawGroups.set(key, []);
  rawGroups.get(key).push(data);
}
let totalConsoleErrors = 0;
const modelsSeen = new Set(); // distinct data.model values across every result file -- should be exactly 1
const erroredCombos = []; // { year, stack, error }
const truncatedCombos = []; // "Phase forty-seven": { year, stack, completed, requested }
const analyzeTruncatedCombos = []; // "Phase fifty-six": { year, stack }
for (const [, dataList] of rawGroups) {
  const data = mergeShardResults(dataList);
  if (!byYear[data.year]) byYear[data.year] = {};
  byYear[data.year][data.stack] = data;
  if (data.model) modelsSeen.add(data.model);
  totalConsoleErrors += data.consoleErrorCount || 0;
  if (data.error) erroredCombos.push({ year: data.year, stack: data.stack, error: data.error });
  if (data.genTruncated) {
    const m = /generated\s+([\d,]+)\s*\/\s*([\d,]+)\s*requested/i.exec(data.genStatus || '');
    truncatedCombos.push({ year: data.year, stack: data.stack, completed: m ? m[1] : '?', requested: m ? m[2] : (data.genCountRequested || '?') });
  }
  if (data.analyzeTruncated) {
    analyzeTruncatedCombos.push({ year: data.year, stack: data.stack });
  }
}
const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);

// Real STACK_ORDER: each base stack, immediately followed by its "_locked"
// variant ONLY if at least one (year, stack_locked) result actually exists
// -- so a run of the original workflow (no --experimentalLocks ever
// passed) still renders exactly the 4 columns it always has.
const seenStacks = new Set();
for (const y of years) for (const k of Object.keys(byYear[y])) seenStacks.add(k);
const STACK_ORDER = BASE_STACK_ORDER.flatMap(k => seenStacks.has(`${k}_locked`) ? [k, `${k}_locked`] : [k]);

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

  // "Phase forty-seven" explicit request: "add natty the 4th round to the
  // report" -- NC (the national championship game) joins S16/E8/FF below,
  // in the user's own restated round order (R32 winners -> Sweet 16;
  // Sweet-16 winners -> Elite Eight; Elite-Eight winners -> Final Four;
  // Final-Four winners -> the championship/"natty" game).
  //
  // Estimated number of possibilities, Sweet 16 -> Championship (Analyze's baseline pass rates)
  html += '<tr><td class="rowlabel" colspan="4"><em>Estimated possibilities, Sweet 16 &rarr; Championship (Analyze, baseline unconditioned pass rate)</em></td></tr>';
  for (const [key, label] of [['s16', 'Reaches Sweet 16'], ['e8', 'Reaches Elite Eight'], ['ff', 'Reaches Final Four'], ['nc', 'Wins the championship ("natty")']]) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${label}</td>` +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
        const a = s.analyze && s.analyze[key];
        if (a && a.skippedByBudget) return '<span class="na">not completed (time budget reached)</span>';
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
  // space. Each is per-stage, not a single whole-bracket total (see the
  // "Estimated whole-bracket count" row below for that).
  //
  // "Phase forty-seven" addition, explicit request: "make sure the
  // ender/feeder mechanic is working properly and report the number of
  // each round was caught" -- "caught N" is how many of a stage's own
  // structurally-possible outcomes (passing JUST the stage's own checks)
  // the Phase forty feeder/ender nesting check went on to rule out as dead
  // ends (no real continuation to the next stage, or no real feeder from
  // the previous one). NC has none of its own (it's the last link in the
  // chain), so it never shows a caught figure.
  html += '<tr><td class="rowlabel" colspan="4"><em>Estimated bracket combinations passing / considered at each stage (and how many the feeder/ender check caught)</em></td></tr>';
  for (const [key, label] of [['s16', 'Sweet 16 stage'], ['e8', 'Elite Eight stage'], ['ff', 'Final Four stage'], ['nc', 'Championship stage']]) {
    html += `<tr><td class="rowlabel">&nbsp;&nbsp;${label}</td>` +
      STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
        const a = s.analyze && s.analyze[key];
        // "Phase fifty-six": a stage the Analyze time budget cut off before
        // it ever started (see ci/multi_year_backtest.mjs's own changelog)
        // comes back with skippedByBudget true and every count null --
        // show that honestly instead of a bare "n/a", which would look
        // identical to "no champion-level checks to condition on."
        if (a && a.skippedByBudget) return '<span class="na">not completed (time budget reached)</span>';
        if (!a || !a.baselineCombinations) return '<span class="na">n/a</span>';
        // Explicit user correction: Final Four (2 games, 4 teams) and the
        // championship game (1 game, 2 teams) cannot share a combination
        // count. baselineGameCombinations (only present for 'nc') is now
        // the PRIMARY number shown for that row -- a distinct count of
        // (sf1Winner, sf2Winner) PAIRINGS, i.e. the actual 2 teams that
        // would play that one game, deduplicated across every Final Four
        // combo that can produce them -- see reverseStageSearchNC's own
        // long comment in docs/simulator.html for why this (not the old
        // FF-combo-unit count, kept below as secondary context) is the
        // right unit for "how many different championship games could
        // happen."
        const b = (key === 'nc' && a.baselineGameCombinations) ? a.baselineGameCombinations : a.baselineCombinations;
        const caught = a.baselineCaughtCount != null
          ? ` <span class="fine">(caught ${a.baselineCaughtCount.toLocaleString()} dead end${a.baselineCaughtCount === 1 ? '' : 's'} of ${a.baselinePreNestPassCount.toLocaleString()})</span>`
          : '';
        const condSrc = (key === 'nc' && a.conditionedGameCombinations) ? a.conditionedGameCombinations : a.conditionedCombinations;
        const cond = condSrc ? ` <span class="fine">(conditioned: ${condSrc.passing.toLocaleString()} / ${condSrc.total.toLocaleString()})</span>` : '';
        // Both the old FF-combo-unit count and the raw per-outcome
        // enumeration are still shown for 'nc' specifically, clearly
        // labeled -- they answer different, still-real questions (how many
        // Final Four combos lead anywhere in the title game; how many of a
        // combo's up to 8 raw semifinal+championship outcomes pass) --
        // just neither is "how many different championship games."
        const distinctUnit = (key === 'nc' && a.baselineGameCombinations && a.baselineDistinctCombinations)
          ? ` <span class="fine">(Final-Four-combo-unit count: ${a.baselineDistinctCombinations.passing.toLocaleString()} / ${a.baselineDistinctCombinations.total.toLocaleString()})</span>`
          : '';
        const raw = (key === 'nc' && a.baselineGameCombinations)
          ? ` <span class="fine">(raw semifinal+championship outcomes, up to 8 per Final Four combo: ${a.baselineCombinations.passing.toLocaleString()} / ${a.baselineCombinations.total.toLocaleString()})</span>`
          : '';
        return `${b.passing.toLocaleString()} / ${b.total.toLocaleString()}${caught}${cond}${distinctUnit}${raw}`;
      })}</td>`).join('') + '</tr>';
  }
  // "Phase fifty-six" explicit request: "natty game should not have more
  // than ff since its less team and 1 team is already always in it" --
  // a visible, per-year sanity-check row confirming the invariant
  // actually holds for every stack that completed both stages this run,
  // rather than asking the reader to compare two rows above by eye. This
  // checks the Final-Four-combo-UNIT count specifically (distinctCombinations,
  // now secondary context in the row above, not the primary game-pairing
  // number) -- that's the metric this particular invariant was ever about;
  // the new game-pairing count is a different unit with no such bound
  // against Final Four's own count (see the row below instead).
  html += '<tr><td class="rowlabel">&nbsp;&nbsp;Championship &le; Final Four (FF-combo-unit count)? (sanity check)</td>' +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
      const ff = s.analyze && s.analyze.ff, nc = s.analyze && s.analyze.nc;
      if (!ff || !nc || nc.skippedByBudget || !nc.baselineDistinctCombinations || !ff.baselineCombinations) return '<span class="na">n/a</span>';
      const ok = nc.baselineDistinctCombinations.total <= ff.baselineCombinations.total && nc.baselineDistinctCombinations.passing <= ff.baselineCombinations.passing;
      return ok ? '<span class="fine">yes</span>' : '<span class="errcell">NO -- invariant violated, see docs/simulator.html</span>';
    })}</td>`).join('') + '</tr>';
  // Companion sanity check for the NEW primary metric: passing game
  // pairings can never exceed total game pairings, by construction (same
  // discipline as every other invariant on this page -- verified live, not
  // just assumed).
  html += '<tr><td class="rowlabel">&nbsp;&nbsp;Championship game pairings: passing &le; total? (sanity check)</td>' +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
      const nc = s.analyze && s.analyze.nc;
      if (!nc || nc.skippedByBudget || !nc.baselineGameCombinations) return '<span class="na">n/a</span>';
      const ok = nc.baselineGameCombinations.passing <= nc.baselineGameCombinations.total;
      return ok ? '<span class="fine">yes</span>' : '<span class="errcell">NO -- invariant violated, see docs/simulator.html</span>';
    })}</td>`).join('') + '</tr>';

  // Follow-up explicit request: "tell me how many combinations we have for
  // each round... surviving the checks and analyse and feeder/ender
  // stage" -- the one round the table above doesn't reach is Round of 64
  // (its true space, conditioned on a specific champion/Elite-Eight/Sweet-
  // 16 draw, is up to 16^4=65,536 combinations PER draw, and there can be
  // well over 100,000 distinct Sweet-16-level draws for a research stack --
  // not tractable to enumerate exactly; see estimateRound64PassRate's own
  // long comment in docs/simulator.html). This row reports the MEASURED
  // replacement for the old flat 20% guess: real (champion, Elite Eight,
  // Sweet Sixteen)-conditioned draws, each one's own Round-of-64-level pass
  // rate measured directly via the same check regionStageOkRoundOf64Remainder
  // uses -- not a literal combination count, an averaged RATE with a
  // reported spread and sample size, clearly distinct from the exact counts
  // above. Falls back to the flat heuristic only for a stack with no
  // champion-level checks to condition a sample on (plain OLD).
  //
  // "Phase sixty-seven" explicit request: "I want the multi year workflow
  // pdf to tell me how many possibilites was saved for each round" --
  // Round of 64 and Round of 32 used to be reported as one combined rate
  // here under this same row's old label ("Round of 64 + Round of 32").
  // estimateRound64PassRate() already drew a PRE-FILTERED Round-of-32-
  // level outcome (which teams reach the Sweet 16) before ever measuring
  // the Round-of-64-level rate below it, so the Round-of-32-stage's own
  // total-considered/passing counts were always being computed -- they
  // just weren't being kept. They're reported now as their own row, same
  // sampling, same cost, nothing new measured.
  html += '<tr><td class="rowlabel" colspan="4"><em>Round of 32 level: measured pass-rate sample (fraction of a Sweet-16-conditioned draw\'s own Round-of-32-winner outcomes -- i.e. who reaches the Sweet 16 -- that also pass the Round-of-32-stage checks)</em></td></tr>';
  html += `<tr><td class="rowlabel">&nbsp;&nbsp;Measured rate (mean, range, sample size)</td>` +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
      const r64 = s.round64Estimate;
      const r32 = r64 && r64.round32Estimate;
      if (!r64) return '<span class="na">n/a</span>';
      if (r64.estimateSource === 'heuristic' || !r32) {
        return `<span class="fine">n/a -- no champion-level checks to condition a sample on</span>`;
      }
      return `${(r32.meanRate * 100).toFixed(1)}% <span class="fine">(range ${(r32.minRate * 100).toFixed(1)}%&ndash;${(r32.maxRate * 100).toFixed(1)}%, n=${r32.sampleSize}, ${r32.totalPassingSampled.toLocaleString()} / ${r32.totalConsideredSampled.toLocaleString()} outcomes sampled)</span>`;
    })}</td>`).join('') + '</tr>';
  html += '<tr><td class="rowlabel" colspan="4"><em>Round of 64 level: measured pass-rate sample (fraction of a Sweet-16-conditioned draw\'s own Round-of-64 completions -- given that draw\'s Round-of-32 outcome already fixed above -- that also pass)</em></td></tr>';
  html += `<tr><td class="rowlabel">&nbsp;&nbsp;Measured rate (mean, range, sample size)</td>` +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
      const r64 = s.round64Estimate;
      if (!r64) return '<span class="na">n/a</span>';
      if (r64.estimateSource === 'heuristic') {
        return `<span class="fine">flat ${(r64.heuristicFraction * 100).toFixed(0)}% heuristic -- no champion-level checks to condition a sample on</span>`;
      }
      const spread = `${(r64.meanRate * 100).toFixed(1)}% <span class="fine">(range ${(r64.minRate * 100).toFixed(1)}%&ndash;${(r64.maxRate * 100).toFixed(1)}%, n=${r64.sampleSize}${r64.timedOut ? ' of ' + r64.requestedSampleSize + ' requested, time-budget-capped' : ''}, ${r64.totalPassingSampled.toLocaleString()} / ${r64.totalConsideredSampled.toLocaleString()} outcomes sampled)</span>`;
      return spread;
    })}</td>`).join('') + '</tr>';

  // "Phase forty-seven" explicit request: "it will estimate the number of
  // possible valid brackets after post each check stack... report an
  // actual number for each stack per year". See runReverseStageAnalysis()'s
  // own long comment (docs/simulator.html) for the full method: Round of 64
  // + Round of 32 (48 games) reduced to the measured rate above when
  // available (falling back to the original flat 20% heuristic only when
  // there's no champion-conditioning to sample from), times the
  // champion-conditioned Championship-stage pass rate for the remaining 15
  // games -- the deepest nested stage alone, not a naive product of all
  // four stages' own rates, since the nesting mechanic already makes a
  // Championship-stage pass imply a consistent chain back through Elite
  // Eight and Sweet 16. This row's own number is unchanged by "Phase
  // sixty-seven" splitting Round 64 from Round 32 above -- it still
  // multiplies the SAME measured Round-of-64-level rate it always has
  // (that rate was already conditional on a passing Round-of-32 outcome
  // before the split; the split just started reporting that Round-32
  // step's own pass rate too, instead of throwing it away unreported).
  html += '<tr><td class="rowlabel" colspan="4"><em>Estimated whole-bracket count (measured Round-of-64 rate, or 20% heuristic where unmeasurable, &times; champion-conditioned Championship-stage rate)</em></td></tr>';
  html += `<tr class="hi"><td class="rowlabel">&nbsp;&nbsp;Estimated valid brackets, this stack/year</td>` +
    STACK_ORDER.map(k => `<td>${cellContent(ps[k], s => {
      const be = s.bracketEstimate;
      if (!be || be.estimate == null) return '<span class="na">n/a</span>';
      const condNote = be.laterRoundsRateIsChampionConditioned ? '' : ' <span class="fine">(UNCONDITIONED -- no champion-level checks active)</span>';
      const srcNote = be.firstRoundFractionSource === 'measured'
        ? ` <span class="fine">(measured Round-of-64 rate, n=${be.firstRoundSampleSize})</span>`
        : ' <span class="fine">(20% heuristic, not measured)</span>';
      return `~${Math.round(be.estimate).toLocaleString()}${condNote}${srcNote}`;
    })}</td>`).join('') + '</tr>';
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
// "Phase forty-seven": a stack that hit its generation time budget still
// completed its job and still produced real results (same honest
// graceful-degrade convention as the rest of this page) -- flagged here,
// not as an error, since nothing actually failed; the bracket count for
// that cell is just smaller than requested.
const truncWarn = truncatedCombos.length
  ? `<div class="warn"><strong>${truncatedCombos.length} (year/stack) combo(s) hit their generation time budget</strong> and completed with fewer brackets than requested (this is the Phase forty-seven fix working as intended -- a bounded, honest result instead of a silently killed job): ` +
    truncatedCombos.map(c => `${c.year}/${c.stack}: ${c.completed} / ${c.requested}`).join(' &middot; ') + `</div>`
  : '';
// "Phase fifty-six": same honest graceful-degrade convention as
// truncWarn above, for Analyze's own new time budget -- real CI failure
// this fixes: 2023/old_all's Analyze call ran past the job's 5-hour hard
// backstop with NO escape valve at all before this phase (see
// ci/multi_year_backtest.mjs's own changelog entry). A combo listed here
// still has real, exact numbers for whichever stage(s) finished -- just
// not all 4 -- see that (year, stack)'s own "not completed" cells below.
const analyzeTruncWarn = analyzeTruncatedCombos.length
  ? `<div class="warn"><strong>${analyzeTruncatedCombos.length} (year/stack) combo(s) hit their Analyze time budget</strong> and completed with one or more stages not run (Sweet Sixteen/Elite Eight, the two most expensive stages, are sacrificed first -- see "not completed" cells below -- Final Four and Championship run first and are the least likely to be cut short): ` +
    analyzeTruncatedCombos.map(c => `${c.year}/${c.stack}`).join(' &middot; ') + `</div>`
  : '';
// Once the workflow started exposing --model as a real choice (previously
// every run silently used whatever MODEL_KEY defaulted to), a stale
// artifact from a differently-configured run accidentally mixed into this
// run's download would silently blend two models' numbers into one report
// with no indication -- this catches that rather than letting it happen
// quietly.
const modelWarn = modelsSeen.size > 1
  ? `<div class="warn"><strong>Multiple models found in this artifact set (${Array.from(modelsSeen).join(', ')})</strong> -- results below are being merged across different win-probability models, which almost certainly means stale or mismatched artifacts got mixed into this run. Re-run with a clean artifacts directory.</div>`
  : '';

const modelLabelSeen = Object.values(byYear).flatMap(stacks => Object.values(stacks)).find(d => d.modelLabel)?.modelLabel;
const subtitle = `${modelLabelSeen ? `${esc(modelLabelSeen)} model &middot; ` : ''}2015&ndash;2026 (2020 excluded, no tournament that year) &middot; ` +
  `${STACK_ORDER.length} check stacks, each its own job &middot; Analyze run once per year/stack &middot; ` +
  `brackets generated with the exact rejection-free sampler (Phase thirty-four/thirty-seven): up to 1,000 per year/stack`;
const footer = `+ ALL qualifying's own structural checks are the bottleneck for this stack, not the search method -- measured ` +
  `directly (Phase thirty-seven feasibility check), the exact sampler finds a valid bracket for it every time, but still ` +
  `averages roughly 20 seconds/bracket, so 1,000/year can take ~5.5 hours in a slow year. Since each (year, stack) pair is ` +
  `now its own CI job (Phase thirty-eight revision), a slow year for this stack no longer risks the other 2 stacks' or ` +
  `other years' results -- only that one cell can come back missing or marked failed above if it runs past its own job's ` +
  `timeout. "Phase forty-seven" fix: generation now stops itself at a 300-minute budget (leaving margin under GitHub's ` +
  `360-minute hard per-job cap) instead of hoping it finishes in time -- a year/stack combo that hits this budget comes ` +
  `back with a smaller, honestly-labeled bracket count (flagged above) instead of a job GitHub silently kills with nothing ` +
  `to show; Analyze itself was also sped up (candidate check ordering + exact memoization, verified ~33% faster on the ` +
  `worst measured case) but was never the dominant cost for this stack. "Estimated possibilities, Sweet 16 to ` +
  `Championship" numbers are Analyze's (Phase thirty-three, extended Phase forty-seven with the 4th/Championship stage) ` +
  `own baseline, unconditioned pass rates for each stage -- an exact Round-of-32-stage number was investigated and ` +
  `deliberately left off ` +
  `this report for the same reason it was left off the simulator page itself (measured ~10 hours unconditioned / 80+ ` +
  `minutes per conditioned scenario, with no possible shortcut). "Estimated bracket combinations passing / considered" ` +
  `(Phase thirty-nine, extended Phase forty-seven) are literal counts from that same Analyze search, not an extra step: ` +
  `passing is how many of a stage's candidate combinations clear this stack's checks, considered is the full ` +
  `unconditioned size of that stage's search space, and "caught N" is how many of the stage's own structurally-possible ` +
  `outcomes the feeder/ender nesting check (Phase forty, tightened Phase forty-seven to also require a Final-Four ` +
  `outcome's OWN national-round continuation, closing the one gap flagged after Phase forty-six shipped) ruled out as ` +
  `dead ends -- each stat is still per-stage (Sweet 16 / Elite Eight / Final Four / Championship separately), not one ` +
  `whole-bracket total. "Estimated whole-bracket count" (Phase forty-seven, explicit request) is that whole-bracket ` +
  `total: Round of 64 + Round of 32's own survival rate (the "Round of 64 level" row directly above -- a MEASURED rate ` +
  `where champion-level checks exist to condition a sample on, since an exact Round-of-32-stage search is the same ` +
  `10-hour/80-minute search noted above; falls back to the original flat 20% heuristic only for a stack with no ` +
  `champion-conditioning available) times the champion-` +
  `conditioned Championship-stage pass rate for the remaining 15 games -- the deepest nested stage alone rather than a ` +
  `naive product of all four stages' own rates, since the nesting mechanic already makes a Championship-stage pass ` +
  `imply a consistent, checks-passing chain back through Elite Eight and Sweet 16. The Round-of-64-level piece is ` +
  `always an estimate with real sampling variance (reported as a range, not a point value), never an exact count. ` +
  `"Phase forty-eight" fix, following a direct user challenge that the Championship row showing a ` +
  `HIGHER pass rate than Final Four was illogical (winning the championship is a strict subset of reaching the Final ` +
  `Four, so its rate can never exceed Final Four's): confirmed as a real bug, not a surprising-but-correct result -- the ` +
  `Championship search's own totalMass/totalCount were computed over an already-FF-filtered population (a smaller ` +
  `denominator) while Final Four's were computed over the full raw search space, so the two rates weren't comparable. ` +
  `Fixed by making Championship's totalMass match Final Four's own convention exactly (confirmed live: now identical to ` +
  `6 decimal places), which guarantees Championship's rate &le; Final Four's rate going forward, not just usually true. ` +
  `The same user message also flagged, correctly, that a plain OLD stack's whole-bracket estimate coming out LOWER than ` +
  `a research stack's (fewer checks should only ever mean MORE valid brackets, never fewer) pointed at the same root ` +
  `cause: OLD has no champion-level research checks, so its Championship-stage rate was being computed completely ` +
  `unconditioned (any possible champion) while a research stack's was conditioned on one single feasible team -- this ` +
  `same denominator fix resolves that comparison too, confirmed live on 2022 (OLD's estimate is now the larger number, ` +
  `as it must be). Separately, Sweet 16's own ender check (flagged as a known, deliberately-deferred gap when Phase ` +
  `forty-seven shipped) didn't itself require the Elite Eight continuation it found to have a real Final-Four/` +
  `Championship continuation -- now it does, fully closing the nesting chain at every link, so every Sweet-16 "pass" ` +
  `has a genuinely completable path to a valid champion. Note this is NOT the same guarantee as Final-Four-vs-` +
  `Championship above: Sweet 16 and Elite Eight each apply their OWN separate structural rule set to a different team ` +
  `cohort, not a pure narrowing of the same event, so Elite Eight's rate CAN legitimately exceed Sweet 16's even with ` +
  `every feeder/ender link closed (confirmed live: it still does, for 2022/"+ Positive & Neutral") -- that is not a bug. ` +
  `A follow-up user suggestion to speed up bracket ` +
  `GENERATION (not Analyze) by pruning dead-end champion/Elite-Eight combinations before drawing them, using the same ` +
  `feeder/ender existence checks, was implemented and measured directly rather than assumed to help: a controlled ` +
  `before/after comparison on 2022/"+ ALL qualifying" showed the extra existence-check itself costs about as much as ` +
  `simply attempting the downstream search and finding it empty, so it was reverted. What was kept is a smaller, ` +
  `risk-free piece of the same idea -- the per-region Sweet-16-stage lookup table is now computed once per champion ` +
  `instead of re-filtered on every sampler attempt that redraws the same champion -- since that is mathematically ` +
  `identical data, just reused instead of recomputed. "Score ` +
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

const bodyHtml = `<style>${css}</style>${modelWarn}${warn}${errWarn}${truncWarn}${analyzeTruncWarn}${totalsHtml}${yearSections}`;

await renderReportPdf({
  title: 'Multi-Year, Multi-Stack Backtest',
  subtitle,
  bodyHtml,
  footer: esc(footer),
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF} (${years.length} year(s) with at least one result: ${years.join(', ')})`);
