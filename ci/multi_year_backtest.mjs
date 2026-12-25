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
// Usage: node ci/multi_year_backtest.mjs --year=2026 --stack=old_all [--model=golden] [--out=ci/output/results_2026_old_all.json] [--count=1000] [page.html]
//
// "Phase forty-three" addition: --model lets this same driver run any of
// the page's 12 shipped win-probability models, not just Golden (the
// implicit default every prior run used, since no model button was ever
// clicked and the page loads with Golden selected). Added per explicit
// request, following up on the already-completed "which model best
// complements the checks" research (182/186_build_model_comparison_report):
// that work ran under the OLD-era structural stack only, before the
// research-candidate stacks (+ Pos & Neutral / + ALL qualifying) existed,
// so it has never actually been measured against them -- this is the
// multi-year, multi-stack, multi-model matrix that closes that gap.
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
const STACK_KEY = args.stack || null;
// Default 'golden' preserves exact prior behavior for any caller (e.g. the
// original multi_year_backtest.yml workflow) that doesn't pass --model.
const MODEL_KEY = args.model || 'golden';
if (!YEAR || !STACK_KEY) {
  console.error('Usage: node multi_year_backtest.mjs --year=2026 --stack=old_all [--model=golden] [--out=path.json] [--count=1000] [page.html]');
  process.exit(2);
}
const PAGE_PATH = positional || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_PATH = args.out || path.join(__dirname, 'output', `results_${YEAR}_${STACK_KEY}_${MODEL_KEY}.json`);

// The page's own 12 model buttons (data-model="..."), labels as shown live
// -- "custom" (a 13th button, a user-fittable model) is deliberately
// excluded: it has no fixed coefficients, so there's nothing stable for a
// CI matrix to reproduce.
const MODEL_LABELS = {
  baseline: 'Baseline', threeway: '3-way', hybrid: 'Hybrid 1.0', hybrid2: 'Hybrid 2.0',
  hybrid2recal: 'Hybrid 2.0 Recalibrated', roundopt: 'Round-Optimized',
  search1: 'Search 1', search2: 'Search 2', search3: 'Search 3', search4: 'Search 4', search5: 'Search 5',
  golden: 'Golden',
};
if (!MODEL_LABELS[MODEL_KEY]) { console.error(`Unknown model "${MODEL_KEY}". Expected one of: ${Object.keys(MODEL_LABELS).join(', ')}`); process.exit(2); }

const STACK_LABELS = {
  old: 'OLD (404 shipped checks only)',
  old_pos_neutral: '+ Positive & Neutral (research, +735)',
  old_all: '+ ALL qualifying (research, +1,400, negative included)',
};
// All 3 stacks now run the SAME 1,000-bracket count. Each (year, stack)
// pair is its own job with its own full timeout, so + ALL qualifying no
// longer needs the smaller count that sharing a job with the other 2
// stacks used to force (Phase thirty-seven feasibility check: it still
// averages ~20s/bracket, so 1,000 can genuinely take ~5.5 hours in a slow
// year -- that's now an isolated risk to THIS ONE job, not the whole
// year's results, and --count can be overridden per invocation if a
// specific year needs a smaller number).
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

function emptyResult(extra) {
  return {
    year: YEAR, stack: STACK_KEY, label: STACK_LABELS[STACK_KEY],
    model: MODEL_KEY, modelLabel: MODEL_LABELS[MODEL_KEY], genCountRequested: GEN_COUNT,
    feasibilityText: null, genStatus: null, analyze: {}, rounds: [], overallAccuracyPct: null,
    bestScore: null, maxScore: null, scores: null, error: null, ...extra,
  };
}

(async () => {
  let browser;
  const result = emptyResult({});
  try {
    browser = await chromium.launch();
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

    console.log(`[${YEAR}/${STACK_KEY}/${MODEL_KEY}] starting (${GEN_COUNT} brackets)...`);
    await page.click(`button[data-stack="${STACK_KEY}"]`, { noWaitAfter: true });
    await page.waitForTimeout(400); // let the feasibility hint recompute

    result.feasibilityText = (await page.textContent('#checkStackFeasibility').catch(() => '')) || '';

    // --- 1. Analyze -------------------------------------------------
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
    await page.click('#reverseAnalyzeBtn', { noWaitAfter: true });
    await page.waitForFunction(() => {
      const b = document.getElementById('reverseAnalyzeBtn');
      return b && !b.disabled;
    }, null, { timeout: 5 * 60 * 60 * 1000 });
    // NOTE: must be the FIRST <table> in document order specifically, not
    // `table:first-of-type` -- when champion-conditioned scenarios exist,
    // renderReverseAnalysisResults() appends a SECOND per-scenario detail
    // table wrapped in its own <div>, and `:first-of-type` matches once
    // per parent, so it silently matched BOTH tables' rows (discovered via
    // a real 3-stack smoke test: old_pos_neutral/old_all came back with
    // every analyze.*.{baseline,conditioned}Pct null, clobbered by the
    // second table's Team/Region columns having no "%" to parse).
    const analyzeRows = await page.$$eval('#reverseAnalyzeResults table', tables =>
      Array.from(tables[0].querySelectorAll('tbody tr')).map(tr =>
        Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim())));
    for (const row of analyzeRows) {
      const [stageLabel, baseline, conditioned] = row;
      let key = null;
      if (/sweet 16/i.test(stageLabel)) key = 's16';
      else if (/elite eight/i.test(stageLabel)) key = 'e8';
      else if (/final four/i.test(stageLabel)) key = 'ff';
      if (key) {
        result.analyze[key] = {
          baselinePct: pctToNum(baseline), conditionedPct: pctToNum(conditioned),
          baselineCombinations: combinationsToNum(baseline), conditionedCombinations: combinationsToNum(conditioned),
        };
      }
    }

    // --- 2. Generate brackets (exact) --------------------------------
    await page.fill('#exactGenCountInput', String(GEN_COUNT));
    await page.click('#exactGenBtn', { noWaitAfter: true });
    await page.waitForFunction(() => {
      const el = document.getElementById('exactGenStatus');
      return el && (/^done/i.test(el.textContent || '') || /^generation failed/i.test(el.textContent || ''));
    }, null, { timeout: 5 * 60 * 60 * 1000 }); // generous -- this job now owns its own full timeout budget
    result.genStatus = (await page.textContent('#exactGenStatus').catch(() => '')) || '';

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
    console.log(`[${YEAR}/${STACK_KEY}/${MODEL_KEY}] done. overallAccuracy=${result.overallAccuracyPct}% bestScore=${result.bestScore}/${result.maxScore}`);
  } catch (err) {
    // The whole point of this revision: never let an exception vanish as a
    // bare "exit code 1" with no detail. Log the full stack trace (shows
    // up directly in the Actions step log) AND carry it into the JSON so
    // the PDF/aggregation step can report exactly what failed, instead of
    // silently treating this (year, stack) as just "missing."
    console.error(`[${YEAR}/${STACK_KEY}/${MODEL_KEY}] FAILED:`, err && err.stack ? err.stack : err);
    result.error = (err && err.message) ? err.message : String(err);
  } finally {
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));
    console.log(`[${YEAR}/${STACK_KEY}/${MODEL_KEY}] wrote ${OUT_PATH}`);
    if (browser) await browser.close().catch(() => {});
  }
  if (result.error) process.exitCode = 1;
})();
