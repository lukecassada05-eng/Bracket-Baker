// Prints a JSON array of season indices currently in the simulator's
// #yearSelect -- feeds the matrix-generation step of the backtest workflow
// so the matrix size tracks however many real seasons are loaded, instead
// of a hardcoded "23" that would drift the next time a season is added.
//
// Optional second arg: a comma-separated list of season YEARS to exclude
// (e.g. "2005,2014"), for the workflow's "fast preview" toggle -- see
// backtest.yml's `fast_preview` input. This is for quick iteration only;
// the official/final run always passes no exclusions and covers all real
// seasons, since the whole point of true-by-construction is that every
// check holds against every real season, not just the convenient ones.
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PATH = process.argv[2] || path.join(__dirname, '..', 'docs', 'simulator.html');
const EXCLUDE = (process.argv[3] || '').split(',').map(s => s.trim()).filter(Boolean).map(Number);

(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
  const page = await browser.newPage();
  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#yearSelect');
  const years = await page.locator('#yearSelect option').allTextContents();
  await browser.close();
  const indices = years
    .map((label, i) => ({ i, year: parseInt(label, 10) }))
    .filter(({ year }) => !EXCLUDE.includes(year))
    .map(({ i }) => i);
  console.log(JSON.stringify(indices));
})();
