// "Phase thirty-eight" (revised after the first real CI run) multi-year,
// multi-stack backtest driver. Explicit request: "I want it to run this
// analyze and bracket making method for 2015-2026 3 times with each stack
// of checks once 1000 times each... format the pdf it makes one column
// for each check stack used, I want to know the accuracy for each year,
// the round by round accuracy, the highest score, and the estimated
// number possiblities in round from sweet 16 to final 4, also the
// overall total accuracy."
//
// REVISION HISTORY: the first version of this script ran all 3 stacks for
// one year in a single process/job. A real GitHub Actions run (11-year
// matrix) came back with 7/11 years clean, 2023 killed by the job's
// 180-minute timeout, and 2018/2021/2022 dead with a bare "exit code 1"
// and no detail -- because the script had no top-level error handling, so
// ANY failure in ANY one of the 3 stacks (a Playwright timeout, a page
// crash, anything) took the other 2 stacks' already-good results down
// with it, and logged nothing useful about what actually broke.
//
// Two changes fix both problems and let + ALL qualifying go back up to the
// full 1,000 brackets (the user's original ask, and the reason this file
// was revised again): (1) this script now does exactly ONE (year, stack)
// pair per process -- the workflow runs it as an 11x3 matrix instead of
// 11, so a slow or failing stack in one year can't sink the other 2
// stacks for that year, and each stack gets the FULL per-job timeout
// budget instead of splitting it 3 ways (which is what made + ALL
// qualifying's 50-bracket cap necessary in the first place -- that
// constraint is gone now that it has its own job). (2) every major step is
// wrapped so a failure is caught, logged in full (console.error(err.stack)
// -- so the next failure actually SHOWS what broke in the Actions log
// instead of a bare "exit code 1"), and written into the output JSON as an
// `error` field -- the job still exits non-zero so it's visibly red in the
// Actions UI, but the PDF step can see exactly which (year, stack) failed
// and why instead of a silent gap.
//
// Usage: node ci/multi_year_backtest.mjs --year=2026 --stack=old_all [--model=golden] [--out=ci/output/results_2026_old_all.json] [--count=1000] [--genTimeBudgetMinutes=N] [--analyzeTimeBudgetMinutes=N] [--shard=0 --shardCount=4] [--skipAnalyze] [page.html]
//
// "Phase forty-three" addition: --model lets this same driver run any of
// the page's 14 shipped win-probability models, not just Golden (the
// implicit default every prior run used, since no model button was ever
// clicked and the page loads with Golden selected). Added per explicit
// request, following up on the already-completed "which model best
// complements the checks" research (182/186_build_model_comparison_report):
// that work ran under the OLD-era structural stack only, before the
// research-candidate stacks (+ Pos & Neutral / + ALL qualifying) existed,
// so it has never actually been measured against them -- this is the
// multi-year, multi-stack, multi-model matrix that closes that gap.
//
// Later addition: multi_year_backtest.yml used to call this with no
// --model at all (every run silently used this default, even though the
// flag already existed) -- the workflow now exposes --model as a real
// workflow_dispatch choice input, and golden_v2/diamond were added to
// MODEL_LABELS below once those models shipped, so this is no longer a
// Golden-only report unless Golden is what's actually chosen.
import { chromium } from 'playwright';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const args = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v === undefined ? true : v];
}));
const positional = process.argv.slice(2).find(a => !a.startsWith('--'));
const YEAR = args.year ? parseInt(args.year, 10) : null;
// STACK_KEY is the REAL check-stack button this run clicks on the page --
// always one of the 4 shipped stacks, never a "_locked" name (there is no
// such button; see EXPERIMENTAL_LOCKS below for how that variant is made).
const STACK_KEY = args.stack || null;
// Default 'golden' preserves exact prior behavior for any caller (e.g. the
// original multi_year_backtest.yml workflow) that doesn't pass --model.
const MODEL_KEY = args.model || 'golden';
if (!YEAR || !STACK_KEY) {
  console.error('Usage: node multi_year_backtest.mjs --year=2026 --stack=old_all [--model=golden] [--out=path.json] [--count=1000] [--experimentalLocks] [page.html]');
  process.exit(2);
}
// "Experimental abs-locks" addition, explicit request: run a COPY of the
// requested stack with the experimental absolute-threshold Sweet-16 locks
// (see EXPERIMENTAL_ABS_LOCK_RULES in docs/simulator.html) also active --
// not a new check-stack button (there isn't one; the live page's default
// behavior is untouched), just window.__experimentalAbsLocksEnabled set
// before Analyze/Generate run, same mechanism __analyzeTimeBudgetMs
// already uses. STACK_KEY itself still names the real button to click;
// RESULT_STACK_KEY is what gets written into the output JSON's own
// `stack` field (and so what ci/build_multi_year_pdf.mjs groups by) --
// suffixed so the locked run lands in its own column/artifact instead of
// silently overwriting the unlocked one.
const EXPERIMENTAL_LOCKS = !!args.experimentalLocks;
const RESULT_STACK_KEY = EXPERIMENTAL_LOCKS ? `${STACK_KEY}_locked` : STACK_KEY;
const PAGE_PATH = positional || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_PATH = args.out || path.join(__dirname, 'output', `results_${YEAR}_${RESULT_STACK_KEY}_${MODEL_KEY}.json`);

// The page's own 14 model buttons (data-model="..."), labels as shown live
// -- "custom" (a 15th button, a user-fittable model) is deliberately
// excluded: it has no fixed coefficients, so there's nothing stable for a
// CI matrix to reproduce. golden_v2/diamond added once those models shipped.
const MODEL_LABELS = {
  baseline: 'Baseline', threeway: '3-way', hybrid: 'Hybrid 1.0', hybrid2: 'Hybrid 2.0',
  hybrid2recal: 'Hybrid 2.0 Recalibrated', roundopt: 'Round-Optimized',
  search1: 'Search 1', search2: 'Search 2', search3: 'Search 3', search4: 'Search 4', search5: 'Search 5',
  golden: 'Golden', golden_v2: 'Golden v2', diamond: 'Diamond',
};
if (!MODEL_LABELS[MODEL_KEY]) { console.error(`Unknown model "${MODEL_KEY}". Expected one of: ${Object.keys(MODEL_LABELS).join(', ')}`); process.exit(2); }

const STACK_LABELS = {
  old: 'OLD (404 shipped checks only)',
  old_pos: '+ Positive & Neutral (research, +735)',
  old_all: '+ ALL qualifying (research, +1,400, negative included)',
  extra: '+ ALL qualifying + 200 extra (research, zimbalance, tolerant)',
};
// All 3 stacks now run the SAME 1,000-bracket count. Each (year, stack)
// pair is its own job with its own full timeout, so + ALL qualifying no
// longer needs the smaller count that sharing a job with the other 2
// stacks used to force. It used to average ~20s/bracket (so 1,000 could
// genuinely take ~5.5 hours in a slow year); "Phase sixty-six" replaced
// the exact sampler's slow Round-of-64-level exhaustive scan with a
// forced-pick draw-and-retry, measured at ~0.9s/bracket on this project's
// own hardest documented combo (2023/"+ ALL qualifying") -- 1,000 brackets
// is now on the order of 15 minutes even in a slow year, well inside a
// single job's budget. --count can still be overridden per invocation if
// a specific year ever needs a smaller number.
const GEN_COUNT = args.count ? parseInt(args.count, 10) : 1000;
if (!STACK_LABELS[STACK_KEY]) { console.error(`Unknown stack "${STACK_KEY}". Expected one of: ${Object.keys(STACK_LABELS).join(', ')}`); process.exit(2); }

function pctToNum(s) {
  if (s == null) return null;
  const m = /([\d.]+)%/.exec(s);
  return m ? parseFloat(m[1]) : null;
}

// "Phase thirty-nine": renderReverseAnalysisResults() now appends, e.g.,
// "72.9% (123,456 / 654,321 combinations)" to each stage cell -- the raw
// literal count of candidate combinations this stack's checks let through
// out of the total considered at that stage, free from the same Analyze
// search already being run. Parses the "(passing / total combinations)"
// part out of that same cell text.
function combinationsToNum(s) {
  if (s == null) return null;
  const m = /\(([\d,]+)\s*\/\s*([\d,]+)\s*combinations\)/.exec(s);
  if (!m) return null;
  return { passing: parseInt(m[1].replace(/,/g, ''), 10), total: parseInt(m[2].replace(/,/g, ''), 10) };
}

// "Phase forty-nine": shard/shardCount let ci/build_multi_year_pdf.mjs
// recognize and merge multiple partial results for the SAME (year, stack)
// -- see .github/workflows/multi_year_backtest.yml's old_all sharding and
// that script's own merge-step comment. Omit --shard entirely (the
// default, shard=0/shardCount=1) for byte-identical behavior to every
// prior single-job (year, stack) run.
const SHARD = args.shard ? parseInt(args.shard, 10) : 0;
const SHARD_COUNT = args.shardCount ? parseInt(args.shardCount, 10) : 1;

function emptyResult(extra) {
  return {
    year: YEAR, stack: RESULT_STACK_KEY,
    label: STACK_LABELS[STACK_KEY] + (EXPERIMENTAL_LOCKS ? ' + experimental abs-locks (elo/adjem/rs)' : ''),
    model: MODEL_KEY, modelLabel: MODEL_LABELS[MODEL_KEY], genCountRequested: GEN_COUNT,
    shard: SHARD, shardCount: SHARD_COUNT,
    feasibilityText: null, genStatus: null, genTimeBudgetMs: null, genTruncated: null,
    analyze: {}, bracketEstimate: null, round64Estimate: null, rounds: [], overallAccuracyPct: null,
    bestScore: null, maxScore: null, scores: null, error: null,
    analyzeTruncated: null, analyzeTimeBudgetMs: null, analyzeElapsedMs: null, // "Phase fifty-six"
    ...extra,
  };
}

(async () => {
  let browser;
  const result = emptyResult({});
  // "Phase forty-eight" fix, following up on Phase forty-seven's own fixed
  // 300-minute generation budget: that number assumed Analyze was
  // "negligible" next to generation's cost, which was true before this
  // phase's Sweet-16-to-Elite-Eight nesting closure -- measured live, a
  // research stack's Analyze call now genuinely costs several minutes
  // (~7-8 min for old_pos/old_all on this sandbox, vs under a
  // minute pre-Phase-forty-eight), and a slower/busier GitHub-hosted
  // runner could cost more. A FIXED 300-minute generation budget on top of
  // that no longer leaves the originally-intended margin in every case --
  // so the budget is now DYNAMIC: tracked from this process's own start
  // (jobStartMs), it allocates whatever time remains under a safe total
  // ceiling, after subtracting Analyze's own real measured cost THIS run,
  // rather than assuming Analyze costs nothing. --genTimeBudgetMinutes
  // still works as a manual override when passed explicitly.
  const jobStartMs = Date.now();
  try {
    // Real CI failure, explicit request to fix: "page.waitForFunction:
    // Target crashed" during the long exact-generation wait, for
    // old_pos (full 1,000-bracket count) and old_all shards --
    // "Target crashed" is Playwright's own signal that the Chromium
    // renderer process itself died, not a JS exception (the script's own
    // try/catch/finally still ran and wrote a real error to the JSON, but
    // the browser was already gone by then). --disable-dev-shm-usage is
    // the standard, well-documented fix for exactly this failure mode on
    // Linux CI runners: Chromium uses /dev/shm for its shared-memory
    // needs by default, which defaults to a size that a long, memory-
    // churning headless session (this one builds and discards thousands
    // of candidate objects per bracket, over hundreds to a thousand
    // brackets) can exhaust, crashing the renderer outright; this flag
    // makes Chromium fall back to /tmp instead, which doesn't have that
    // ceiling. Doesn't change anything about how the simulator itself
    // computes -- it only changes how the browser manages its own memory.
    browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    const consoleErrors = [];
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

    await page.goto('file://' + path.resolve(PAGE_PATH));
    await page.waitForSelector('#runBatchBtn', { timeout: 15000 });

    // Select the requested win-probability model. The page loads with
    // Golden selected by default -- every prior (year, stack)-only run of
    // this script relied on that default implicitly rather than clicking
    // it, which is why MODEL_KEY defaults to 'golden' above (byte-identical
    // behavior for any caller that omits --model). noWaitAfter for the same
    // reason as every other click here: single-page app, no navigation to
    // wait for.
    await page.click(`button[data-model="${MODEL_KEY}"]`, { noWaitAfter: true });

    // Load the requested historical season -- MUST click #loadYearBtn after
    // selectOption, per the Phase twenty-seven lesson (yearSelect has no
    // change-event listener).
    const yearOk = await page.selectOption('#yearSelect', String(YEAR)).then(() => true).catch(() => false);
    if (!yearOk) {
      result.error = `Year ${YEAR} not available in #yearSelect.`;
      console.error(result.error);
      fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
      fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));
      process.exitCode = 1;
      await browser.close();
      return;
    }
    // noWaitAfter on every click below: this is a single-page app, no
    // click here ever triggers a real navigation, so Playwright's default
    // post-click "wait for scheduled navigations to finish" phase has
    // nothing to actually wait for. That phase polls the renderer over
    // CDP, which needs the page's JS thread to come up for air to answer
    // -- and some of these clicks (exactGenBtn above all) kick off a
    // synchronous precompute (buildExactSamplingContext(), before its
    // first yield) that can legitimately run for many seconds for a big
    // stack like + ALL qualifying, especially on a slower CI runner than
    // whatever this was developed against. A real run hit exactly this:
    // "page.click: Timeout 30000ms exceeded... waiting for scheduled
    // navigations to finish" on the + ALL qualifying click, every time,
    // right after the other 2 (cheaper) stacks had already succeeded in
    // the same run -- the busy main thread, not a real navigation, is
    // what Playwright was stuck waiting on. noWaitAfter skips that wait
    // entirely; nothing here depends on it since every following step
    // already waits on the actual page state it needs (waitForFunction on
    // a status element, not on Playwright's own navigation heuristic).
    await page.click('#loadYearBtn', { noWaitAfter: true });
    await page.waitForTimeout(300);

    console.log(`[${YEAR}/${RESULT_STACK_KEY}/${MODEL_KEY}] starting (${GEN_COUNT} brackets)...`);
    await page.click(`button[data-stack="${STACK_KEY}"]`, { noWaitAfter: true });
    await page.waitForTimeout(400); // let the feasibility hint recompute
    // Set BEFORE Analyze/Generate run (same convention as
    // __analyzeTimeBudgetMs below) -- inert unless --experimentalLocks was
    // passed; the live page itself never sets this.
    await page.evaluate((on) => { window.__experimentalAbsLocksEnabled = on; }, EXPERIMENTAL_LOCKS);

    result.feasibilityText = (await page.textContent('#checkStackFeasibility').catch(() => '')) || '';

    // --- 1. Analyze -------------------------------------------------
    // "Phase forty-nine" addition, part of sharding old_all's generation
    // across multiple parallel CI jobs (see this script's header and
    // .github/workflows/multi_year_backtest.yml): Analyze's own numbers
    // are identical regardless of which generation shard this is (it
    // doesn't depend on --count or any random seed), so running it fresh
    // in every shard would waste real CI minutes repeating an identical
    // ~7-8 minute call (measured live, post-Phase-forty-eight) 1 time per
    // shard for no benefit. --skipAnalyze lets shards other than shard 0
    // skip it entirely; ci/build_multi_year_pdf.mjs's shard-merge step
    // expects exactly one shard per (year, stack) to carry the real
    // analyze/bracketEstimate/feasibilityText data.
    const SKIP_ANALYZE = !!args.skipAnalyze;
    if (!SKIP_ANALYZE) {
      // "Phase forty-one" fix, found from a real CI failure: a 2016/old_all
      // run hit this wait's old 15-minute cap and died with "Timeout 900000ms
      // exceeded" -- that cap was left over from before the Phase-thirty-eight
      // revision gave this job its own full per-(year,stack) timeout budget;
      // the exact-gen wait right below got widened to match (5 hours) but
      // this one was missed. Not a CI fluke: timed live in this sandbox for
      // the exact failing case (2016/old_all) and Analyze alone took 910.4s --
      // already past the old 900s cap even here, so a slightly slower CI
      // runner was always going to trip it. Matched to the same 5-hour
      // constant as the exact-gen wait below for the same reason: this job
      // now owns its own full timeout budget, so there's no shared pool to
      // protect by keeping this tight.
      //
      // "Phase fifty-six" fix, real CI failure: 2023/old_all hit this same
      // 5-hour constant head-on -- "page.waitForFunction: Timeout
      // 18000000ms exceeded" -- because Analyze itself (not generation)
      // had no self-stop mechanism at all, unlike runExactGeneration()
      // below (which has had window.__exactGenTimeBudgetMs since Phase
      // forty-seven). Root-caused by direct measurement (ci/diag_s16_tmp.mjs
      // and ci/analyze_diag.mjs, both deleted after use): 2023/old_all's
      // Sweet-16-stage baseline search alone was still only ~20% done after
      // 4+ minutes, where every other year/stack checked (2015-2026)
      // finished its ENTIRE Analyze run (all 4 stages) in under 11 minutes
      // post-Phase-forty-seven -- Sweet 16 and Elite Eight's own region
      // tables are collapsed by COHORT (not by champion), which measured
      // 2-3 orders of magnitude larger than Final Four/Championship's
      // champion-collapsed tables for every year checked (181M-764M raw
      // Sweet-16-level combinations vs low thousands for Final Four) -- a
      // season where this stage's early structural checks screen out
      // unusually few combinations (2023 specifically, this stack) makes
      // that already-huge cross product pay its full per-combination cost
      // instead of mostly early-exiting, with no bound on how long that
      // can run. docs/simulator.html's runReverseStageAnalysis() now takes
      // the exact same self-stop treatment as runExactGeneration() already
      // has: window.__analyzeTimeBudgetMs, checked between every stage/
      // scenario call (and inside each one's own per-slice yield point),
      // stopping with whatever stages it has completed instead of running
      // unbounded -- and (same phase) Final Four and Championship, the two
      // stages explicitly asked for by name below, now run FIRST (cheap,
      // measured in the thousands of combinations) so a tight budget
      // sacrifices Sweet 16/Elite Eight (already-shipped, more expensive)
      // before ever touching the ones this report actually highlights.
      //
      // ANALYZE_TIME_BUDGET_MS is a flat cap (not dynamic like generation's
      // own budget below, since Analyze runs FIRST with no prior elapsed
      // time of its own to adapt from): 90 minutes is ~9x the worst
      // documented NORMAL case (2016/old_all, 611.8s total, Phase
      // forty-seven) with a wide safety margin, while still guaranteeing
      // generation (below) keeps at least 330 - 90 = 240 minutes even if
      // Analyze maxes out completely -- comfortably above its own 30-minute
      // floor. --analyzeTimeBudgetMinutes overrides it manually, mirroring
      // --genTimeBudgetMinutes below.
      const ANALYZE_TIME_BUDGET_MS = args.analyzeTimeBudgetMinutes ? parseInt(args.analyzeTimeBudgetMinutes, 10) * 60 * 1000 : 90 * 60 * 1000;
      await page.evaluate((ms) => { window.__analyzeTimeBudgetMs = ms; }, ANALYZE_TIME_BUDGET_MS);
      await page.click('#reverseAnalyzeBtn', { noWaitAfter: true });
      await page.waitForFunction(() => {
        const b = document.getElementById('reverseAnalyzeBtn');
        return b && !b.disabled;
      }, null, { timeout: 5 * 60 * 60 * 1000 }); // generous -- ANALYZE_TIME_BUDGET_MS above is the real bound now, this is just a backstop
      // "Phase forty-seven": read the raw (pre-render) analysis object
      // directly off window.__lastReverseAnalysis instead of DOM-scraping
      // rendered table text. The old approach (still noted above for
      // history) had already hit one real bug from table text ambiguity, and
      // the Phase forty-seven render additionally packs a 4th stage (NC/
      // "natty") and a caught-count clause into the SAME table cell as the
      // pct+combinations text -- reading the structured object the page
      // itself already builds (stashed right before rendering) is far more
      // robust than adding yet another regex to parse that out of prose.
      const rawAnalysis = await page.evaluate(() => window.__lastReverseAnalysis || null);
      if (rawAnalysis) {
        for (const key of ['s16', 'e8', 'ff', 'nc']) {
          const s = rawAnalysis.stages && rawAnalysis.stages[key];
          if (!s) continue;
          result.analyze[key] = {
            baselinePct: s.baseline && s.baseline.rate != null ? s.baseline.rate * 100 : null,
            conditionedPct: s.conditioned && s.conditioned.rate != null ? s.conditioned.rate * 100 : null,
            baselineCombinations: s.baseline ? { passing: s.baseline.passCount, total: s.baseline.totalCount } : null,
            conditionedCombinations: s.conditioned ? { passing: s.conditioned.passCount, total: s.conditioned.totalCount } : null,
            // "Phase fifty-six" addition: 'nc''s own distinct-FF-combo count
            // (<= ff's own count by construction -- see
            // reverseStageSearchNC's long comment in docs/simulator.html),
            // null for every other stage (they have no such field).
            baselineDistinctCombinations: s.baseline && s.baseline.distinctTotalCount != null ? { passing: s.baseline.distinctPassCount, total: s.baseline.distinctTotalCount } : null,
            conditionedDistinctCombinations: s.conditioned && s.conditioned.distinctTotalCount != null ? { passing: s.conditioned.distinctPassCount, total: s.conditioned.distinctTotalCount } : null,
            // Explicit user correction: Final Four and the championship
            // game are 2 different units (2 games/4 teams vs 1 game/2
            // teams) and cannot share a combination count -- the
            // distinctCombinations fields above count FF-combo instances
            // (always == ff's own count by construction, not a genuine
            // championship-game count). baselineGameCombinations/
            // conditionedGameCombinations are the real fix: a distinct
            // count of (sf1Winner, sf2Winner) PAIRINGS -- the actual 2
            // teams that would play that one game -- see
            // reverseStageSearchNC's own long comment in docs/simulator.html.
            // null for every stage but 'nc' (they have no such field).
            baselineGameCombinations: s.baseline && s.baseline.gameTotalCount != null ? { passing: s.baseline.gamePassCount, total: s.baseline.gameTotalCount } : null,
            conditionedGameCombinations: s.conditioned && s.conditioned.gameTotalCount != null ? { passing: s.conditioned.gamePassCount, total: s.conditioned.gameTotalCount } : null,
            baselineCaughtCount: s.baseline ? s.baseline.caughtCount : null,
            baselinePreNestPassCount: s.baseline ? s.baseline.preNestPassCount : null,
            conditionedCaughtCount: s.conditioned ? s.conditioned.caughtCount : null,
            conditionedPreNestPassCount: s.conditioned ? s.conditioned.preNestPassCount : null,
            skippedByBudget: !!s.skippedByBudget,
          };
        }
        result.bracketEstimate = rawAnalysis.bracketEstimate || null;
        // New this phase: the measured (or, for a plain stack with no
        // champion-level checks to condition on, heuristic-fallback)
        // Round-of-64-level pass-rate sample that now backs
        // bracketEstimate.firstRoundFraction -- carried through separately,
        // not just folded into bracketEstimate, so ci/build_multi_year_pdf.mjs
        // can report its own sample size/min/max spread on its own row
        // rather than just the single number bracketEstimate already has.
        result.round64Estimate = rawAnalysis.round64Estimate || null;
        // "Phase fifty-six" addition.
        result.analyzeTruncated = !!rawAnalysis.analyzeTruncated;
        result.analyzeTimeBudgetMs = ANALYZE_TIME_BUDGET_MS;
        result.analyzeElapsedMs = rawAnalysis.analyzeElapsedMs || null;
      }
    }

    // --- 2. Generate brackets (exact) --------------------------------
    // "Phase forty-seven" fix, explicit request: "I want it so the all
    // check stack will not time out for any years". Direct profiling
    // (scratch_perf_tmp.mjs, deleted after use) confirmed bracket
    // generation, not Analyze, is the dominant cost for old_all -- this
    // file's own long-standing "~20s/bracket" estimate means the requested
    // 1,000 brackets can genuinely take ~5.5 hours in a slow year, which is
    // exactly what pushed 4 of 11 old_all years past GitHub's 360-minute
    // hard per-job ceiling even with full job isolation (see this script's
    // own header comment and .github/workflows/multi_year_backtest.yml's
    // "Phase forty-two" entry). GEN_TIME_BUDGET_MS makes the job ALWAYS
    // finish within budget instead of hoping it does: runExactGeneration()
    // (docs/simulator.html) now checks window.__exactGenTimeBudgetMs
    // between brackets and stops early with whatever it has, the same
    // honest graceful-degrade convention used everywhere else on this page
    // -- so a slow year comes back with a smaller-than-requested but REAL
    // bracket count and a note, not a silently killed job with nothing.
    // 300 minutes restores this project's own original intended margin --
    // "300 min left 60 min of margin under GitHub's hard per-job cap on
    // purpose" (the comment that got overridden by real-world runs still
    // exceeding it) -- now enforced as a hard guarantee instead of a hope.
    // --count can still ask for however many brackets; this just bounds
    // how long the ask is allowed to take.
    //
    // "Phase sixty-six" follow-up: the "~20s/bracket"/"~5.5 hours in a slow
    // year" numbers above are history, not current reality -- the exact
    // sampler's slow Round-of-64-level layer was replaced with a forced-
    // pick draw-and-retry, measured at ~0.9s/bracket on this project's own
    // hardest documented combo. This time-budget mechanism is kept exactly
    // as-is regardless -- it is cheap insurance against a future, much
    // heavier check stack reintroducing the same problem, and now simply
    // finishes with room to spare rather than being load-bearing.
    //
    // "Phase forty-eight": the budget below is now DYNAMIC by default
    // instead of a flat 300 minutes (see jobStartMs comment above for why).
    // GITHUB_JOB_CEILING_MS is GitHub's actual hard per-job maximum (360
    // min, confirmed against GitHub's own docs, not extendable). Reserved
    // time comes off the top for things this script can't measure from
    // inside itself: PRE_SCRIPT_OVERHEAD_MS is a conservative estimate for
    // checkout + npm install + playwright install + page load (steps that
    // happen before jobStartMs is captured, so their real cost never shows
    // up in Date.now() - jobStartMs); POST_GEN_SAFETY_MARGIN_MS covers the
    // JSON write + artifact upload steps plus general variance on a slower
    // or busier runner than this sandbox. What's left, minus however long
    // Analyze itself already took THIS run (elapsedBeforeGenMs), is what
    // generation gets -- floored at GEN_TIME_BUDGET_FLOOR_MS so a
    // pathologically slow Analyze still leaves generation a real chance to
    // produce something rather than being handed zero or negative time.
    const GITHUB_JOB_CEILING_MS = 360 * 60 * 1000;
    const PRE_SCRIPT_OVERHEAD_MS = 5 * 60 * 1000;
    const POST_GEN_SAFETY_MARGIN_MS = 25 * 60 * 1000;
    const GEN_TIME_BUDGET_FLOOR_MS = 30 * 60 * 1000;
    const elapsedBeforeGenMs = Date.now() - jobStartMs;
    const dynamicBudgetMs = Math.max(
      GEN_TIME_BUDGET_FLOOR_MS,
      GITHUB_JOB_CEILING_MS - PRE_SCRIPT_OVERHEAD_MS - POST_GEN_SAFETY_MARGIN_MS - elapsedBeforeGenMs
    );
    const GEN_TIME_BUDGET_MS = args.genTimeBudgetMinutes ? parseInt(args.genTimeBudgetMinutes, 10) * 60 * 1000 : dynamicBudgetMs;
    await page.evaluate((ms) => { window.__exactGenTimeBudgetMs = ms; }, GEN_TIME_BUDGET_MS);
    await page.fill('#exactGenCountInput', String(GEN_COUNT));
    await page.click('#exactGenBtn', { noWaitAfter: true });
    await page.waitForFunction(() => {
      const el = document.getElementById('exactGenStatus');
      return el && (/^done/i.test(el.textContent || '') || /^generation failed/i.test(el.textContent || ''));
    }, null, { timeout: 5 * 60 * 60 * 1000 }); // generous -- GEN_TIME_BUDGET_MS above is the real bound now, this is just a backstop
    result.genStatus = (await page.textContent('#exactGenStatus').catch(() => '')) || '';
    result.genTimeBudgetMs = GEN_TIME_BUDGET_MS;
    result.genTruncated = /time budget reached/i.test(result.genStatus);

    const roundRows = await page.$$eval('#roundAccTableWrap table tbody tr', trs =>
      trs.map(tr => Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim())));
    result.rounds = roundRows.map(r => ({
      round: r[1], pointsEarned: parseInt((r[2] || '0').replace(/,/g, ''), 10) || 0,
      graded: parseInt((r[3] || '0').replace(/,/g, ''), 10) || 0,
      correct: parseInt((r[4] || '0').replace(/,/g, ''), 10) || 0,
      accuracyPct: pctToNum(r[5]),
    }));
    const totalGraded = result.rounds.reduce((s, r) => s + r.graded, 0);
    const totalCorrect = result.rounds.reduce((s, r) => s + r.correct, 0);
    result.overallAccuracyPct = totalGraded > 0 ? (100 * totalCorrect / totalGraded) : null;

    const bestScoreText = (await page.textContent('#tileBestScore').catch(() => '')) || '';
    const bestScoreSubText = (await page.textContent('#tileBestScoreSub').catch(() => '')) || '';
    const maxScoreText = (await page.textContent('#tileMaxScore').catch(() => '')) || '';
    const bestScore = parseInt((bestScoreText || '').replace(/,/g, ''), 10);
    const maxScoreMatch = /out of ([\d,]+) possible/.exec(maxScoreText || bestScoreSubText || '');
    result.bestScore = isNaN(bestScore) ? null : bestScore;
    result.maxScore = maxScoreMatch ? parseInt(maxScoreMatch[1].replace(/,/g, ''), 10) : null;

    // Phase forty, explicit request: "add a histogram of bracket scores to
    // each 3 stack per year". The page exports the full per-trial score
    // list (one entry per generated bracket) into a hidden <pre> -- read it
    // the same way every other value here gets scraped (DOM text, not a
    // page.evaluate() hook into the page's closure-scoped internals, which
    // this page's IIFE wrapper doesn't expose anyway), then drop any null
    // entries (a trial that somehow had no historical actual to score
    // against -- shouldn't happen once a year is loaded, but don't let one
    // bad entry corrupt the array).
    const scoresText = (await page.textContent('#trialScoresExport').catch(() => '')) || '';
    try {
      const parsed = JSON.parse(scoresText || '[]');
      result.scores = Array.isArray(parsed) ? parsed.filter(s => typeof s === 'number' && !isNaN(s)) : null;
    } catch {
      result.scores = null;
    }

    result.consoleErrorCount = consoleErrors.length;
    result.consoleErrors = consoleErrors.slice(0, 20);
    console.log(`[${YEAR}/${RESULT_STACK_KEY}/${MODEL_KEY}] done. overallAccuracy=${result.overallAccuracyPct}% bestScore=${result.bestScore}/${result.maxScore}`);
  } catch (err) {
    // The whole point of this revision: never let an exception vanish as a
    // bare "exit code 1" with no detail. Log the full stack trace (shows
    // up directly in the Actions step log) AND carry it into the JSON so
    // the PDF/aggregation step can report exactly what failed, instead of
    // silently treating this (year, stack) as just "missing."
    console.error(`[${YEAR}/${RESULT_STACK_KEY}/${MODEL_KEY}] FAILED:`, err && err.stack ? err.stack : err);
    result.error = (err && err.message) ? err.message : String(err);
  } finally {
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));
    console.log(`[${YEAR}/${RESULT_STACK_KEY}/${MODEL_KEY}] wrote ${OUT_PATH}`);
    if (browser) await browser.close().catch(() => {});
  }
  if (result.error) process.exitCode = 1;
})();
