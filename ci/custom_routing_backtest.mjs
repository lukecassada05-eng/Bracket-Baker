// Runs ONE routing combination across every season in one browser session
// (one page load, one setCustomRouting() call, then loop seasons -- much
// cheaper than relaunching the browser per season, and loadHistoricalYear()
// never touches bracketModel/CUSTOM_ROUTING, so this is safe). Meant as one
// matrix job in custom_routing_search.yml, matrixed over COMBO index (not
// season) -- each job does its own one routing, across all seasons,
// sequentially.
//
// Drives the real page UI end to end (click "custom" model button, set the
// routing via the real window.setCustomRouting() hook the simulator ships,
// load each season, run each batch) -- the same one code path every other
// CI backtest script in this repo uses, nothing scratch, nothing to drift.
//
// Usage:
//   node ci/custom_routing_backtest.mjs <mode> <round_a> <round_b> <combo_index> <trials> <output.json> [page.html] [seasons-json]
// <round_a>/<round_b> are ignored (pass "-") when mode is "neighborhood".
// <seasons-json> is a JSON array of season INDICES (e.g. from
// ci/list_seasons.mjs); omit or pass "all" to use every season on the page.
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { generateCombos } from './combos_lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODE = process.argv[2];
const ROUND_A = process.argv[3];
const ROUND_B = process.argv[4];
const COMBO_INDEX = parseInt(process.argv[5], 10);
const TRIALS = process.argv[6] || '1000';
const OUT_PATH = process.argv[7] || `./result_combo_${COMBO_INDEX}.json`;
const PAGE_PATH = process.argv[8] || path.join(__dirname, '..', 'docs', 'simulator.html');
const SEASONS_ARG = process.argv[9];

const combos = generateCombos(MODE, ROUND_A === '-' ? undefined : ROUND_A, ROUND_B === '-' ? undefined : ROUND_B);
if (COMBO_INDEX < 0 || COMBO_INDEX >= combos.length) {
  throw new Error(`combo index ${COMBO_INDEX} out of range (0..${combos.length - 1}) for mode=${MODE}`);
}
const { label, routing } = combos[COMBO_INDEX];

async function readRoundTable(page) {
  return page.$$eval('#roundAccTableWrap table tbody tr', trs => trs.map(tr => {
    const tds = Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim());
    return { label: tds[1], graded: tds[3], correct: tds[4] };
  }));
}

(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#runBatchBtn');

  // Fail loudly if the routing/custom-model hooks this script depends on
  // aren't actually on this page (e.g. an older docs/simulator.html that
  // predates Phase twenty-eight) -- better than silently falling back to
  // whatever model was last selected and mislabeling every result.
  const hasHook = await page.evaluate(() => typeof window.setCustomRouting === 'function');
  if (!hasHook) {
    throw new Error('window.setCustomRouting is not on this page -- docs/simulator.html needs the Phase twenty-eight custom-routing hook');
  }
  if (await page.locator('button[data-model="custom"]').count() === 0) {
    throw new Error('no button[data-model="custom"] on this page');
  }

  await page.evaluate((r) => window.setCustomRouting(r), routing);
  await page.click('button[data-model="custom"]');
  await page.selectOption('#batchSize', TRIALS);
  await page.check('#profileFilterToggle');

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));
  let seasonIndices;
  if (!SEASONS_ARG || SEASONS_ARG === 'all') {
    seasonIndices = years.map((_, i) => i);
  } else {
    seasonIndices = JSON.parse(SEASONS_ARG);
  }

  const perSeason = [];
  for (const idx of seasonIndices) {
    if (idx < 0 || idx >= years.length) throw new Error(`season index ${idx} out of range (0..${years.length - 1})`);
    const seasonLabel = years[idx];
    await page.selectOption('#yearSelect', { value: String(seasonLabel) });
    await page.click('#loadYearBtn');
    await page.click('#runBatchBtn');
    // Same reasoning as ci/per_season_backtest.mjs: 2003/2005/2014 are known
    // to run much slower under the full realism filter than other seasons,
    // and 2003 specifically still timed out at 30 minutes in a real 10,000-
    // trial run even after the first bump (30 min was fine for 2005/2014).
    // This job loops EVERY season in one browser session, so the cumulative
    // worst case across all three slow seasons is worth watching at high
    // trial counts, but GitHub's own per-job cap (6h default, no override in
    // this workflow) still leaves plenty of room per individual season wait.
    await page.waitForFunction(() => {
      const b = document.getElementById('runBatchBtn');
      return b && !b.disabled;
    }, null, { timeout: 5400000 }); // 90 minutes (was 30, was 5)
    const rows = await readRoundTable(page);
    perSeason.push({
      season: seasonLabel,
      seasonIndex: idx,
      rounds: rows.map(r => ({
        label: r.label,
        graded: parseInt(r.graded.replace(/,/g, ''), 10),
        correct: parseInt(r.correct.replace(/,/g, ''), 10),
      })),
    });
  }

  const totals = {};
  for (const s of perSeason) {
    for (const r of s.rounds) {
      if (!totals[r.label]) totals[r.label] = { graded: 0, correct: 0 };
      totals[r.label].graded += r.graded;
      totals[r.label].correct += r.correct;
    }
  }

  const result = {
    comboIndex: COMBO_INDEX,
    label,
    routing,
    mode: MODE,
    trials: TRIALS,
    seasonsCovered: perSeason.map(s => s.season),
    totals,
    consoleErrors,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));
  console.log(`[combo ${COMBO_INDEX}: ${label}] wrote ${OUT_PATH}`);
  console.log(`[combo ${COMBO_INDEX}: ${label}] consoleErrors: ${consoleErrors.length}`);
  await browser.close();
  if (consoleErrors.length > 0) process.exitCode = 1;
})();
