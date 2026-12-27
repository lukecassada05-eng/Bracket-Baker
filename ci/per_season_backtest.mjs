// Per-season live backtest, meant to run as ONE matrix job in GitHub Actions
// (one job per real season, run in parallel -- see
// .github/workflows/backtest.yml). Each job gets a fresh browser / fresh
// page load, so the live page's own running-cumulative "Accuracy by round"
// table is, for this one job, exactly this one season's own trial count --
// no cross-season contamination, nothing to subtract out.
//
// FIXED "Phase twenty-six bugfix" 2026: this script used to call
// `page.selectOption('#yearSelect', {index})` without ever clicking
// `#loadYearBtn` -- the ONLY thing that actually calls `loadHistoricalYear()`
// and swaps in that season's teams/stats/results (`#yearSelect` has no
// `change` listener at all). That meant EVERY matrix job, regardless of
// which season index it was assigned, silently tested whichever single
// season loads by default at page startup -- not a cross-contamination bug
// (each job's own fresh page load means its own stats are internally
// consistent), but every job across the whole matrix was unknowingly
// measuring the same one season. Fixed by selecting the dropdown's real
// VALUE (not just index) and then clicking the real "Load year" button,
// exactly what a real user does.
//
// Usage: node ci/per_season_backtest.mjs <season-index> <trials: 1000|10000|100000|1000000> <output.json> [page.html] [model]
// <model> is any of the 12 button[data-model="..."] ids this page ships
// (baseline/3way/hybrid/hybrid2/hybrid2recal/roundopt/search1..search5/golden)
// -- defaults to "golden", the shipped model. Drives the REAL page UI
// (click the model button, load the season, run the batch) rather than any
// scratch __harness shortcut, so there is exactly one code path for every
// job in the matrix and nothing to drift out of sync between copies -- the
// problem that bit the project's own sandbox runs repeatedly before this
// moved to GitHub Actions.
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEASON_INDEX = parseInt(process.argv[2], 10);
const TRIALS = process.argv[3] || '10000';
const OUT_PATH = process.argv[4] || `./result_season_${SEASON_INDEX}.json`;
const PAGE_PATH = process.argv[5] || path.join(__dirname, '..', 'docs', 'simulator.html');
const MODEL = process.argv[6] || 'golden';

async function readRoundTable(page) {
  return page.$$eval('#roundAccTableWrap table tbody tr', trs => trs.map(tr => {
    const tds = Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim());
    return { label: tds[1], gradedPicks: tds[3], correct: tds[4] };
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
  const modelBtn = `button[data-model="${MODEL}"]`;
  if (await page.locator(modelBtn).count() === 0) {
    throw new Error(`no button[data-model="${MODEL}"] on this page -- check the id against the page's model picker`);
  }
  await page.click(modelBtn);
  await page.selectOption('#batchSize', TRIALS);

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));
  if (SEASON_INDEX < 0 || SEASON_INDEX >= years.length) {
    throw new Error(`season index ${SEASON_INDEX} out of range (0..${years.length - 1})`);
  }
  const seasonLabel = years[SEASON_INDEX];

  await page.selectOption('#yearSelect', { value: String(seasonLabel) });
  await page.click('#loadYearBtn');
  await page.check('#profileFilterToggle');
  await page.click('#runBatchBtn');
  // 2003, 2005, and 2014 are known to have a much higher champion-profile
  // give-up rate under the full realism filter than every other season (the
  // project's own "3-5x slower" retry-cost finding -- see CHECK_INVENTORY.md
  // and the fast_preview toggle in this same repo), so a flat timeout cap
  // that's fine for most seasons at 10,000+ trials can time out specifically
  // on those three. A first bump from 5 to 30 minutes fixed 2005 and 2014 at
  // 10,000 trials/season, but a real run still timed out on 2003 alone at 30
  // minutes -- it's apparently the worst of the three. GitHub Actions' own
  // per-job cap defaults to 6 hours on hosted runners (no `timeout-minutes`
  // override in backtest.yml, and this script only ever covers ONE season
  // per job here), so there is a lot more headroom available.
  await page.waitForFunction(() => {
    const b = document.getElementById('runBatchBtn');
    return b && !b.disabled;
  }, null, { timeout: 5400000 }); // 90 minutes (was 30, was 5)

  const rows = await readRoundTable(page);
  const result = {
    season: seasonLabel,
    seasonIndex: SEASON_INDEX,
    model: MODEL,
    trials: TRIALS,
    rounds: rows.map(r => ({
      label: r.label,
      graded: parseInt(r.gradedPicks.replace(/,/g, ''), 10),
      correct: parseInt(r.correct.replace(/,/g, ''), 10),
    })),
    consoleErrors,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));
  console.log(`[season ${seasonLabel}] wrote ${OUT_PATH}`, JSON.stringify(result.rounds));
  console.log(`[season ${seasonLabel}] consoleErrors: ${consoleErrors.length}`);
  await browser.close();
  if (consoleErrors.length > 0) process.exitCode = 1;
})();
