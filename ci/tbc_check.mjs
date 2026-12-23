// Fast true-by-construction check, meant to run on every push (unlike the
// big matrix backtest, which is manual/scheduled). Loads the simulator
// once, walks every real season, and calls the permanent
// window.verifyAllStructuralChecksTrueByConstruction() hook (added in
// research/173_add_ci_self_test_hook.py) -- confirms every one of the
// region/NC-stage structural checks still accepts every real historical
// bracket. Takes a couple of seconds; catches "I tightened a cutoff and now
// it rejects a real season" before it ships.
//
// FIXED "Phase twenty-six bugfix" 2026: used to call
// `page.selectOption('#yearSelect', {index})` without ever clicking
// `#loadYearBtn` -- the only thing that actually calls `loadHistoricalYear()`
// (`#yearSelect` has no `change` listener). This check was silently
// re-verifying the same single default-loaded season on every "iteration,"
// never actually exercising the other 22 real seasons. Fixed to select by
// real dropdown VALUE and click the real "Load year" button.
//
// KNOWN COVERAGE GAP (found while fixing the above, not fixed here): this
// check only calls region/NC-stage structural checks, not the 16
// champion-profile or 5 champion-path checks. A proper re-run across all 23
// DISTINCT real seasons (done manually during this bugfix pass) found the
// structural layer clean (0 violations) but found real, as-yet-unresolved
// violations at the champion-profile layer (seasons 2003, 2004, 2005, 2014,
// 2023) and the champion-path layer (seasons 2007, 2021, 2023) -- reported
// separately, pending a decision on how to handle them. Extending this
// script to also cover those two layers would be a reasonable follow-up so
// CI catches a future regression there too.
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PATH = process.argv[2] || path.join(__dirname, '..', 'docs', 'simulator.html');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#yearSelect');
  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));

  let violations = 0;
  const details = [];
  for (let i = 0; i < years.length; i++) {
    const season = years[i];
    await page.selectOption('#yearSelect', { value: String(season) });
    await page.click('#loadYearBtn');
    const result = await page.evaluate(() => window.verifyAllStructuralChecksTrueByConstruction());
    if (result.error) {
      console.log(`  ${season}: ${result.error}`);
      continue;
    }
    if (!result.region || !result.nc) {
      violations++;
      details.push({ season, ...result });
    }
  }

  console.log(`True-by-construction check: ${years.length} real seasons, ${violations} violation(s).`);
  if (violations > 0) {
    console.log(JSON.stringify(details, null, 2));
  }
  console.log(`Console errors: ${errors.length}`);
  if (errors.length > 0) console.log(JSON.stringify(errors.slice(0, 10), null, 2));

  await browser.close();
  if (violations > 0 || errors.length > 0) process.exitCode = 1;
})();
