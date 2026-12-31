// "Phase sixty-four" follow-up workflow, explicit request: "make me a
// workflow just looking at the reduction of each round by each stack" --
// clarified as: for each of the 3 shipped check stacks (OLD /
// OLD+Positive&Neutral / OLD+ALL), how much does that stack's checks
// actually reduce the space of POSSIBLE bracket outcomes at each round
// (Sweet 16 / Elite Eight / Final Four / Championship), right now, as
// currently shipped -- not a pre/post comparison.
//
// This reuses the simulator's own EXISTING "Analyze" feature
// (runReverseStageAnalysis(), shipped Phase thirty-three/thirty-nine/
// forty-six/fifty-six) rather than reinventing a reduction metric: that
// function already computes, EXACTLY (not sampled), how many distinct
// team-set combinations are structurally possible at each stage vs. how
// many survive the active stack's real shipped checks (with the
// feeder/ender nesting requirement so a stage's "pass" always has a real
// continuation both directions). This script drives that same real
// function once per stack via a harness-injected headless page -- no UI
// clicking, no screen-scraping -- and reports the three stacks side by
// side.
//
// IMPORTANT, read before running with a large budget: Sweet 16/Elite
// Eight's own collapsed combination tables run from the thousands to
// (per the engine's own Phase fifty-six comment) 181M-764M raw
// combinations for Sweet 16 depending on season/stack, before the
// feeder/ender nesting check even runs -- a real run WITHOUT a time
// budget can take minutes to multiple hours per stack (the engine's own
// comment notes a 2023/old_all Sweet-16 Analyze call that ran past its
// 5-hour backstop). window.__analyzeTimeBudgetMs (the same mechanism the
// live "Analyze" button's own backstop uses) bounds each stack's run here
// -- a stage that doesn't finish in budget comes back with
// skippedByBudget:true (never fully started) or a partial, truncated:true
// result (partially searched, rate still exact over what WAS searched,
// just not the full space) rather than hanging. Defaults to a modest
// budget suitable for a first look; pass a larger one for the full exact
// numbers.
//
// Usage: node ci/round_reduction_by_stack.mjs [season] [budgetMsPerStack] [simulatorPath] [outJson]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEASON = parseInt(process.argv[2] || '2024', 10);
const BUDGET_MS = parseInt(process.argv[3] || String(2 * 60 * 1000), 10); // default 2 min/stack
const SIM_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_JSON = process.argv[5] || '/tmp/round_reduction_by_stack.json';

const STACKS = ['old', 'old_pos_neutral', 'old_all'];
const STACK_LABELS = { old: 'OLD', old_pos_neutral: 'OLD + Pos&Neutral', old_all: 'OLD + ALL' };

const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';

function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const escaped = CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const count = (html.match(new RegExp(escaped, 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor in ${pagePath}, found ${count}`);
  const inject = `\n  window.__harness = { loadHistoricalYear, setCheckStack, runReverseStageAnalysis };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `round_reduction_harness_${Date.now()}_${Math.random().toString(36).slice(2)}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

async function runOneStack(pagePath, stackKey, season, budgetMs) {
  const harnessPath = buildHarnessCopy(pagePath);
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));
  page.setDefaultTimeout(Math.max(budgetMs * 1.5, 60000) + 60000);
  await page.goto('file://' + harnessPath);
  await page.waitForFunction(() => window.__harness);
  await page.evaluate(({ season, stackKey, budgetMs }) => {
    window.__analyzeTimeBudgetMs = budgetMs;
    window.__harness.loadHistoricalYear(season, false);
    window.__harness.setCheckStack(stackKey);
  }, { season, stackKey, budgetMs });
  const result = await page.evaluate(async () => window.__harness.runReverseStageAnalysis());
  await browser.close();
  fs.unlinkSync(harnessPath);
  return { result, consoleErrors };
}

(async () => {
  const report = { season: SEASON, budgetMsPerStack: BUDGET_MS, generatedAt: new Date().toISOString(), stacks: {} };
  for (const stackKey of STACKS) {
    console.log(`Running reverse-stage analysis: stack=${stackKey} season=${SEASON} budget=${(BUDGET_MS / 1000).toFixed(0)}s ...`);
    const t0 = Date.now();
    const { result, consoleErrors } = await runOneStack(SIM_PATH, stackKey, SEASON, BUDGET_MS);
    const elapsedMs = Date.now() - t0;
    report.stacks[stackKey] = { result, consoleErrors, elapsedMs };
    console.log(`  done in ${(elapsedMs / 1000).toFixed(1)}s -- console errors: ${consoleErrors.length}`);
    if (consoleErrors.length) console.log('  errors:', consoleErrors.slice(0, 5));
  }

  const roundOrder = ['s16', 'e8', 'ff', 'nc'];
  console.log(`\n=== Round-by-round reduction in possible bracket outcomes, by stack (season ${SEASON}, baseline/unconditioned) ===`);
  for (const key of roundOrder) {
    const stage0 = report.stacks.old.result.stages[key];
    console.log(`\n${stage0 ? stage0.label : key}:`);
    for (const stackKey of STACKS) {
      const stage = report.stacks[stackKey].result.stages[key];
      if (!stage || stage.skippedByBudget || !stage.baseline) {
        console.log(`  ${STACK_LABELS[stackKey]}: skipped -- time budget ran out before this stage started`);
        continue;
      }
      const b = stage.baseline;
      const pct = b.totalCount ? (100 * b.passCount / b.totalCount) : null;
      console.log(`  ${STACK_LABELS[stackKey]}: ${b.passCount}/${b.totalCount} outcomes survive (${pct != null ? pct.toFixed(4) + '%' : 'n/a'})${b.truncated ? '  [TRUNCATED -- partial search only]' : ''}`);
    }
  }

  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  console.log(`\nWrote ${OUT_JSON}`);
})();
