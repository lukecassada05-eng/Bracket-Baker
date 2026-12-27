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
// CLOSED "Phase forty-four" 2026, explicit audit request: this check used to
// call region/NC-stage structural checks only, not the champion-profile or
// champion-path checks -- a real coverage gap (Phase twenty-six/-seven found
// genuine violations at the champion level that this script's own CI run
// never would have caught, since it never looked there). Phase twenty-seven
// already fixed those specific historical violations by recomputing every
// champion-level cutoff from the corrected data (0 violations as of that
// phase), but the automated check here was never extended to keep re-
// verifying that layer on every future push -- so a later regression there
// would only ever be caught by another manual re-run. window.
// verifyAllStructuralChecksTrueByConstruction() now also returns .profile/
// .path (same hook, additive), and this script asserts on them below.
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
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
  const page = await browser.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#yearSelect');
  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));

  const perSeason = []; // { season, region, nc, profile, path, error?, detail? }
  let violations = 0;
  for (let i = 0; i < years.length; i++) {
    const season = years[i];
    await page.selectOption('#yearSelect', { value: String(season) });
    await page.click('#loadYearBtn');
    const result = await page.evaluate(() => window.verifyAllStructuralChecksTrueByConstruction());
    if (result.error) {
      perSeason.push({ season, region: null, nc: null, profile: null, path: null, error: result.error });
      continue;
    }
    // profile/path can be `null` (champion/runner-up team object couldn't be
    // resolved) as well as `false` -- both are falsy and both count as a
    // violation here, deliberately: an unresolvable season should never
    // silently read as clean.
    const clean = !!(result.region && result.nc && result.profile && result.path);
    if (!clean) violations++;
    perSeason.push({ season, region: !!result.region, nc: !!result.nc, profile: !!result.profile, path: !!result.path, detail: clean ? null : result });
  }
  await browser.close();

  perSeason.sort((a, b) => a.season - b.season);

  // ---- $GITHUB_STEP_SUMMARY (markdown, inline on the run page) ----
  const md = [];
  md.push(`# True-by-construction check -- ${years.length} real seasons, ${violations} violation(s)`);
  md.push('');
  md.push('Every one of the 404 shipped checks (384 structural region/NC-stage + 15 champion-profile + 5 champion-path) must still accept every one of the 23 real historical brackets on file. A violation here means a check cutoff was tightened past something that actually happened.');
  md.push('');
  md.push('| Season | Region-stage | NC-stage | Champion-profile | Champion-path | Note |');
  md.push('|---|---|---|---|---|---|');
  for (const s of perSeason) {
    if (s.error) { md.push(`| ${s.season} | — | — | — | — | error: ${s.error} |`); continue; }
    const allOk = s.region && s.nc && s.profile && s.path;
    md.push(`| ${s.season} | ${s.region ? '✅' : '❌'} | ${s.nc ? '✅' : '❌'} | ${s.profile ? '✅' : '❌'} | ${s.path ? '✅' : '❌'} | ${allOk ? '' : 'violation -- see PDF for detail'} |`);
  }
  md.push('');
  md.push(`Console errors: **${errors.length}**`);
  const mdOut = md.join('\n');
  console.log(mdOut);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, mdOut + '\n');

  // ---- downloadable PDF ----
  const cell = (ok) => `<td class="${ok ? 'ok' : 'fail'}">${ok ? 'pass' : 'FAIL'}</td>`;
  const rows = perSeason.map(s => {
    if (s.error) return `<tr><td>${s.season}</td><td colspan="4" class="fail">error: ${esc(s.error)}</td></tr>`;
    return `<tr><td>${s.season}</td>${cell(s.region)}${cell(s.nc)}${cell(s.profile)}${cell(s.path)}</tr>`;
  }).join('\n');

  let detailHtml = '';
  const withDetail = perSeason.filter(s => s.detail);
  if (withDetail.length > 0) {
    detailHtml = `<h2>Violation detail</h2><ul>` +
      withDetail.map(s => `<li><b>${s.season}</b>: ${esc(JSON.stringify(s.detail))}</li>`).join('\n') +
      `</ul>`;
  }

  const bodyHtml = `
    ${violations > 0 ? `<div class="warn">${violations} of ${years.length} seasons failed at least one layer of the true-by-construction check -- see detail below.</div>` : ''}
    <h2>Per-season result</h2>
    <table><tr><th>Season</th><th>Region-stage</th><th>NC-stage</th><th>Champion-profile</th><th>Champion-path</th></tr>${rows}</table>
    ${detailHtml}
    <h2>Console errors</h2>
    <p>${errors.length} console error(s) during the run.</p>
    ${errors.length > 0 ? `<ul>${errors.slice(0, 15).map(e => `<li class="mono">${esc(e)}</li>`).join('')}</ul>` : ''}
    <h2>Coverage</h2>
    <p>"Phase forty-four" closed a real, previously-documented gap here: this check used to cover only the
    384 structural (region/NC-stage) checks, not the 15 champion-profile or 5 champion-path checks -- a
    regression at the champion level would only have been caught by a manual re-run, not by CI on every
    push. All 404 shipped checks are now re-verified against all 23 real seasons on every run.</p>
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
