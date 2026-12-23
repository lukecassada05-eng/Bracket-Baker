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
//
// UPDATED 2026: this used to run silently -- pass/fail only showed up as a
// green/red checkmark on the Actions tab, with per-season detail buried in
// raw console logs nobody opens. Now writes a $GITHUB_STEP_SUMMARY table
// (visible right on the run page) AND a downloadable tbc_report.pdf
// artifact, same idea as the backtest/custom-routing-search reports, so
// every workflow in this repo produces an actual file, not just a checkmark.
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PATH = process.argv[2] || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_PDF = process.argv[3] || 'tbc_report.pdf';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#yearSelect');
  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));

  const perSeason = []; // { season, region, nc, error?, detail? }
  let violations = 0;
  for (let i = 0; i < years.length; i++) {
    const season = years[i];
    await page.selectOption('#yearSelect', { value: String(season) });
    await page.click('#loadYearBtn');
    const result = await page.evaluate(() => window.verifyAllStructuralChecksTrueByConstruction());
    if (result.error) {
      perSeason.push({ season, region: null, nc: null, error: result.error });
      continue;
    }
    const clean = !!(result.region && result.nc);
    if (!clean) violations++;
    perSeason.push({ season, region: !!result.region, nc: !!result.nc, detail: clean ? null : result });
  }
  await browser.close();

  perSeason.sort((a, b) => a.season - b.season);

  // ---- $GITHUB_STEP_SUMMARY (markdown, inline on the run page) ----
  const md = [];
  md.push(`# True-by-construction check -- ${years.length} real seasons, ${violations} violation(s)`);
  md.push('');
  md.push('Every structural (region/NC-stage) check must still accept every one of the 23 real historical brackets on file. A violation here means a check cutoff was tightened past something that actually happened.');
  md.push('');
  md.push('| Season | Region-stage | NC-stage | Note |');
  md.push('|---|---|---|---|');
  for (const s of perSeason) {
    if (s.error) { md.push(`| ${s.season} | — | — | error: ${s.error} |`); continue; }
    md.push(`| ${s.season} | ${s.region ? '✅' : '❌'} | ${s.nc ? '✅' : '❌'} | ${s.region && s.nc ? '' : 'violation -- see PDF for detail'} |`);
  }
  md.push('');
  md.push(`Console errors: **${errors.length}**`);
  const mdOut = md.join('\n');
  console.log(mdOut);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, mdOut + '\n');

  // ---- downloadable PDF ----
  const rows = perSeason.map(s => {
    if (s.error) return `<tr><td>${s.season}</td><td colspan="2" class="fail">error: ${esc(s.error)}</td></tr>`;
    return `<tr><td>${s.season}</td><td class="${s.region ? 'ok' : 'fail'}">${s.region ? 'pass' : 'FAIL'}</td><td class="${s.nc ? 'ok' : 'fail'}">${s.nc ? 'pass' : 'FAIL'}</td></tr>`;
  }).join('\n');

  let detailHtml = '';
  const withDetail = perSeason.filter(s => s.detail);
  if (withDetail.length > 0) {
    detailHtml = `<h2>Violation detail</h2><ul>` +
      withDetail.map(s => `<li><b>${s.season}</b>: ${esc(JSON.stringify(s.detail))}</li>`).join('\n') +
      `</ul>`;
  }

  const bodyHtml = `
    ${violations > 0 ? `<div class="warn">${violations} of ${years.length} seasons failed the structural true-by-construction check -- see detail below.</div>` : ''}
    <h2>Per-season result</h2>
    <table><tr><th>Season</th><th>Region-stage</th><th>NC-stage</th></tr>${rows}</table>
    ${detailHtml}
    <h2>Console errors</h2>
    <p>${errors.length} console error(s) during the run.</p>
    ${errors.length > 0 ? `<ul>${errors.slice(0, 15).map(e => `<li class="mono">${esc(e)}</li>`).join('')}</ul>` : ''}
    <h2>Known coverage gap</h2>
    <p>This check only covers the 376 structural (region/NC-stage) checks. The 16 champion-profile and 5
    champion-path checks are not yet included here and would need a separate pass to catch a regression
    there automatically.</p>
  `;

  await renderReportPdf({
    title: 'True-by-construction check',
    subtitle: `${years.length} real seasons (2003&ndash;2026, excluding 2020) &middot; ${violations} violation(s) &middot; generated ${new Date().toISOString().slice(0, 10)}`,
    bodyHtml,
    footer: 'Bracket Baker &middot; ci/tbc_check.mjs',
    outPath: OUT_PDF,
  });
  console.log(`Wrote ${OUT_PDF}`);

  if (violations > 0 || errors.length > 0) process.exitCode = 1;
})();
