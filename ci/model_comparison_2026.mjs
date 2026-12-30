// RESEARCH SCRIPT (not wired into any shipped stack) -- "lets see if there
// is a better model than the golden now we have another year in the
// space" per explicit request. Backtests every one of the page's named,
// shipped whole-models (not a new routing search -- see
// ci/custom_routing_backtest.mjs/combos_lib.mjs for that, which is a much
// bigger, GitHub-Actions-only job) across all 24 real seasons now on the
// page (2026 included), round-by-round, and ranks them against Golden.
//
// Deliberately run WITHOUT the bracket-realism filter
// (#profileFilterToggle left unchecked): that filter's accept/reject
// behavior depends on team-stat checks, not on which model's win
// probabilities picked the winner, so filtering here would conflate "is
// this model's own predictive accuracy better" with "does this model's
// output happen to clear the check stack more or less often" -- two
// different questions. This script answers the first one, cleanly and
// fast (no rejection retries).
//
// Usage: node ci/model_comparison_2026.mjs <trialsPerSeason> <outJson> [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIALS = process.argv[2] || '10000';
const OUT_PATH = process.argv[3] || 'model_comparison_2026_results.json';
const PAGE_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');

const MODELS = ['baseline', 'threeway', 'hybrid', 'hybrid2', 'hybrid2recal', 'roundopt',
  'search1', 'search2', 'search3', 'search4', 'search5', 'golden', 'golden_v2', 'diamond'];

async function readRoundTable(page) {
  return page.$$eval('#roundAccTableWrap table tbody tr', trs => trs.map(tr => {
    const tds = Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim());
    return { label: tds[1], graded: tds[3], correct: tds[4] };
  }));
}

(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#runBatchBtn');
  await page.selectOption('#batchSize', TRIALS);
  // profileFilterToggle left UNCHECKED deliberately -- see header comment.

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => o.value));

  const results = [];
  for (const model of MODELS) {
    const modelBtn = `button[data-model="${model}"]`;
    if (await page.locator(modelBtn).count() === 0) {
      console.log(`SKIP ${model}: no button on page`);
      continue;
    }
    await page.click(modelBtn);
    const perSeason = [];
    for (const yearVal of years) {
      await page.selectOption('#yearSelect', { value: yearVal });
      await page.click('#loadYearBtn');
      await page.click('#resetBtn');
      await page.click('#runBatchBtn');
      await page.waitForFunction(() => {
        const b = document.getElementById('runBatchBtn');
        return b && !b.disabled;
      }, null, { timeout: 600000 });
      const rows = await readRoundTable(page);
      perSeason.push({ season: yearVal, rounds: rows.map(r => ({ label: r.label, graded: parseInt(r.graded.replace(/,/g, ''), 10), correct: parseInt(r.correct.replace(/,/g, ''), 10) })) });
    }
    const totals = {};
    for (const s of perSeason) for (const r of s.rounds) {
      if (!totals[r.label]) totals[r.label] = { graded: 0, correct: 0 };
      totals[r.label].graded += r.graded;
      totals[r.label].correct += r.correct;
    }
    const tc = Object.values(totals).reduce((a, b) => a + b.correct, 0);
    const tt = Object.values(totals).reduce((a, b) => a + b.graded, 0);
    const overallAcc = tt > 0 ? 100 * tc / tt : null;
    console.log(`[${model}] overall=${overallAcc?.toFixed(3)}%  ` + Object.entries(totals).map(([k, v]) => `${k}=${(100 * v.correct / v.graded).toFixed(2)}%`).join(' '));
    results.push({ model, perSeason, totals, overallAcc });
  }
  await browser.close();

  fs.writeFileSync(OUT_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), trials: TRIALS, seasonsCount: years.length, results, consoleErrors }, null, 1));
  console.log(`\nWrote ${OUT_PATH}`);
  console.log('\n=== RANKED BY OVERALL ACCURACY ===');
  results.slice().sort((a, b) => b.overallAcc - a.overallAcc).forEach((r, i) => console.log(`${i + 1}. ${r.model}: ${r.overallAcc.toFixed(3)}%`));
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
