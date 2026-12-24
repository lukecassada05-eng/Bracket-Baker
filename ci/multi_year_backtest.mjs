// "Phase thirty-eight" multi-year, multi-stack backtest driver.
// Explicit request: "I want it to run this analyze and bracket making
// method for 2015-2026 3 times with each stack of checks once 1000 times
// each... format the pdf it makes one column for each check stack used, I
// want to know the accuracy for each year, the round by round accuracy,
// the highest score, and the estimated number possiblities in round from
// sweet 16 to final 4, also the overall total accuracy."
//
// For ONE historical season (passed via --year), drives the real page
// through all 3 check stacks (OLD, + Positive & Neutral, + ALL qualifying)
// and for each one:
//   1. Runs Analyze (Phase 33) once -- its Sweet 16/Elite Eight/Final Four
//      baseline pass-rate numbers ARE the "estimated number of
//      possibilities, sweet 16 to final 4" the user asked for.
//   2. Runs "Generate brackets (exact)" (Phase 34/37) for N brackets --
//      1,000 for OLD and + Positive & Neutral, but only 50 for + ALL
//      qualifying. That reduction is a deliberate, explicit user decision:
//      + ALL qualifying's own structural checks are the bottleneck, not
//      the search method (measured live, Phase thirty-seven: the exact
//      sampler DOES find valid brackets for this stack, every time, but
//      still averages ~20s/bracket because of how restrictive the checks
//      themselves are) -- 1,000 of them would be ~5.5 hours for this ONE
//      stack alone, which does not fit safely inside a single GitHub
//      Actions job's timeout even before the other 2 stacks' and 3
//      Analyze runs' time is added. 50 keeps the whole per-year job to
//      roughly an hour, so all years can run as parallel matrix jobs
//      instead of one long sequential one.
//
// Usage: node ci/multi_year_backtest.mjs --year=2026 [--out=ci/output/results_2026.json] [page.html]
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
if (!YEAR) { console.error('Usage: node multi_year_backtest.mjs --year=2026 [--out=path.json] [page.html]'); process.exit(2); }
const PAGE_PATH = positional || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_PATH = args.out || path.join(__dirname, 'output', `results_${YEAR}.json`);

const STACKS = [
  { key: 'old', label: 'OLD (405 shipped checks only)', genCount: 1000 },
  { key: 'old_pos_neutral', label: '+ Positive & Neutral (research, +735)', genCount: 1000 },
  { key: 'old_all', label: '+ ALL qualifying (research, +1,400, negative included)', genCount: 50 },
];

function pctToNum(s) {
  if (s == null) return null;
  const m = /([\d.]+)%/.exec(s);
  return m ? parseFloat(m[1]) : null;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#runBatchBtn', { timeout: 15000 });

  // Load the requested historical season -- MUST click #loadYearBtn after
  // selectOption, per the Phase twenty-seven lesson (yearSelect has no
  // change-event listener; every prior test script that skipped this only
  // ever exercised the page's default season, repeatedly).
  const yearOk = await page.selectOption('#yearSelect', String(YEAR)).then(() => true).catch(() => false);
  if (!yearOk) { console.error(`Year ${YEAR} not available in #yearSelect.`); process.exitCode = 1; await browser.close(); return; }
  await page.click('#loadYearBtn');
  await page.waitForTimeout(300);

  const perStack = {};

  for (const stack of STACKS) {
    console.log(`[${YEAR}] stack=${stack.key} starting...`);
    await page.click(`button[data-stack="${stack.key}"]`);
    await page.waitForTimeout(400); // let the feasibility hint recompute

    const feasibilityText = (await page.textContent('#checkStackFeasibility').catch(() => '')) || '';

    // --- 1. Analyze -------------------------------------------------
    await page.click('#reverseAnalyzeBtn');
    await page.waitForFunction(() => {
      const b = document.getElementById('reverseAnalyzeBtn');
      return b && !b.disabled;
    }, null, { timeout: 15 * 60 * 1000 });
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
    // Rows are [Stage, Baseline, Conditioned] for Final Four/title game, Elite Eight, Sweet 16.
    const analyze = {};
    for (const row of analyzeRows) {
      const [stageLabel, baseline, conditioned] = row;
      let key = null;
      if (/sweet 16/i.test(stageLabel)) key = 's16';
      else if (/elite eight/i.test(stageLabel)) key = 'e8';
      else if (/final four/i.test(stageLabel)) key = 'ff';
      if (key) analyze[key] = { baselinePct: pctToNum(baseline), conditionedPct: pctToNum(conditioned) };
    }

    // --- 2. Generate brackets (exact) --------------------------------
    await page.fill('#exactGenCountInput', String(stack.genCount));
    await page.click('#exactGenBtn');
    await page.waitForFunction(() => {
      const el = document.getElementById('exactGenStatus');
      return el && (/^done/i.test(el.textContent || '') || /^generation failed/i.test(el.textContent || ''));
    }, null, { timeout: 4 * 60 * 60 * 1000 }); // generous -- old_all can still be slow in the worst case
    const genStatus = (await page.textContent('#exactGenStatus').catch(() => '')) || '';

    const roundRows = await page.$$eval('#roundAccTableWrap table tbody tr', trs =>
      trs.map(tr => Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim())));
    // Columns: [points label, round, points earned, picks graded, correct, accuracy%]
    const rounds = roundRows.map(r => ({
      round: r[1], pointsEarned: parseInt((r[2] || '0').replace(/,/g, ''), 10) || 0,
      graded: parseInt((r[3] || '0').replace(/,/g, ''), 10) || 0,
      correct: parseInt((r[4] || '0').replace(/,/g, ''), 10) || 0,
      accuracyPct: pctToNum(r[5]),
    }));
    const totalGraded = rounds.reduce((s, r) => s + r.graded, 0);
    const totalCorrect = rounds.reduce((s, r) => s + r.correct, 0);
    const overallAccuracyPct = totalGraded > 0 ? (100 * totalCorrect / totalGraded) : null;

    const bestScoreText = (await page.textContent('#tileBestScore').catch(() => '')) || '';
    const bestScoreSubText = (await page.textContent('#tileBestScoreSub').catch(() => '')) || '';
    const maxScoreText = (await page.textContent('#tileMaxScore').catch(() => '')) || '';
    const bestScore = parseInt((bestScoreText || '').replace(/,/g, ''), 10);
    const maxScoreMatch = /out of ([\d,]+) possible/.exec(maxScoreText || bestScoreSubText || '');
    const maxScore = maxScoreMatch ? parseInt(maxScoreMatch[1].replace(/,/g, ''), 10) : null;

    perStack[stack.key] = {
      label: stack.label,
      feasibilityText,
      genCountRequested: stack.genCount,
      genStatus,
      analyze,
      rounds,
      overallAccuracyPct,
      bestScore: isNaN(bestScore) ? null : bestScore,
      maxScore,
    };
    console.log(`[${YEAR}] stack=${stack.key} done. overallAccuracy=${overallAccuracyPct}% bestScore=${bestScore}/${maxScore}`);
  }

  const result = { year: YEAR, perStack, consoleErrorCount: consoleErrors.length, consoleErrors: consoleErrors.slice(0, 20) };
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));
  console.log(`[${YEAR}] wrote ${OUT_PATH}`);

  await browser.close();
})();
