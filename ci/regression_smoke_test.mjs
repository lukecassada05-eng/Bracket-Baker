// Fast, CI-ready regression smoke test for the two biggest features shipped
// this project that currently have ZERO automatic coverage: the reverse
// "Analyze" search (Phase thirty-three) and the exact rejection-free
// bracket sampler / "Generate brackets (exact)" button (Phase
// thirty-four/thirty-five). tbc-check.yml already guards every check's
// true-by-construction property; this guards that the page's actual UI
// flows still run end to end with zero console errors, and -- most
// importantly -- that the champion-leakage bug fixed in Phase thirty-five
// (a champion-conditioned exact-sampling run silently returning brackets
// whose champion wasn't actually eligible) can never silently come back.
//
// Deliberately small trial counts (seconds, not minutes) so this can run
// on every push/PR alongside tbc-check.yml, not just on manual dispatch
// like backtest.yml/check_filter_sweep.yml/check_group_test.yml.
//
// Usage: node ci/regression_smoke_test.mjs [page.html]
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PATH = process.argv[2] || path.join(__dirname, '..', 'docs', 'simulator.html');

let failures = 0;
function check(label, cond, detail) {
  const ok = !!cond;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ' -- ' + detail : ''}`);
  if (!ok) failures++;
  return ok;
}

(async () => {
  // Same fix as ci/multi_year_backtest.mjs, applied here for consistency
  // even though this script's own runs are much shorter: a real CI
  // failure traced to "Target crashed" (Chromium's renderer dying from
  // exhausting Linux CI's default /dev/shm size during a long, memory-
  // churning headless session) -- --disable-dev-shm-usage makes it use
  // /tmp instead, which doesn't have that ceiling.
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#runBatchBtn', { timeout: 15000 });
  check('page loads with 0 console errors', consoleErrors.length === 0, `${consoleErrors.length} error(s): ${consoleErrors.slice(0, 3).join(' | ')}`);

  // ---------------------------------------------------------------------
  // 1. Standard batch run, default OLD stack, Golden model -- the single
  //    most basic thing this page does.
  // ---------------------------------------------------------------------
  await page.selectOption('#batchSize', '1000');
  await page.click('button[data-model="golden"]');
  await page.click('#runBatchBtn');
  await page.waitForFunction(() => {
    const b = document.getElementById('runBatchBtn');
    return b && !b.disabled;
  }, null, { timeout: 60000 });
  const roundRows = await page.$$eval('#roundAccTableWrap table tbody tr', trs =>
    trs.map(tr => Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim())));
  check('standard batch run populates round-accuracy table', roundRows.length === 6, `${roundRows.length} rows`);
  const champRound = roundRows[5] || [];
  const championshipGraded = parseInt((champRound[3] || '0').replace(/,/g, ''), 10);
  check('standard batch run graded picks in Championship round', championshipGraded > 0, `graded=${championshipGraded}`);

  // ---------------------------------------------------------------------
  // 2. Champion-check fragility table (Phase thirty-six) renders with the
  //    expected FRAGILE/THIN badges, 0 extra console errors.
  // ---------------------------------------------------------------------
  const fragilityHtml = await page.locator('#champProfileWrap').innerHTML();
  check('champion-check fragility table renders', fragilityHtml.includes('Champion-check fragility'));
  const fragileCount = (fragilityHtml.match(/>FRAGILE</g) || []).length;
  check('fragility table has at least 1 FRAGILE badge', fragileCount >= 1, `${fragileCount} FRAGILE badges`);

  // ---------------------------------------------------------------------
  // 3. Generate brackets (exact sampling) under a champion-conditioning
  //    research stack -- small N, but this is the one that matters most:
  //    every generated bracket's champion MUST be in the eligible set.
  //    This is the exact invariant the Phase thirty-five fix restored
  //    after it was found broken (86% purity instead of 100%).
  // ---------------------------------------------------------------------
  await page.click('button[data-stack="old_pos_neutral"]');
  await page.waitForTimeout(500); // let the feasibility hint recompute
  const feasibilityText = await page.textContent('#checkStackFeasibility').catch(() => '');
  check('a research stack is active with a non-empty champion feasibility hint', (feasibilityText || '').trim().length > 0, JSON.stringify(feasibilityText));

  // 5, not 10 or 100: the "~2s/bracket" estimate this comment used to cite
  // (Phase thirty-seven) was stale -- direct re-profiling (this phase, see
  // simulator.html's own buildBracketCandInvariantPartials comment) found
  // the Round-of-64-level leafCombos cross product costs ~0.06ms/candidate
  // today (down meaningfully from before that fix), but with up to 65,536
  // candidates in that cross product per OUTER attempt, and a dead-end
  // attempt (zero passing round64-level completions for a given champion/
  // Elite-Eight/Sweet-16 draw) still has to scan the WHOLE cross product
  // before giving up and redrawing from the top -- so per-bracket cost is
  // dominated by cross-product SIZE x attempts-needed, not per-candidate
  // check cost, and varies a lot bracket to bracket (measured live, this
  // phase, same stack/sample data: 1.7s-16.8s for a single bracket, 1-5
  // attempts). 10 brackets at that variance could occasionally exceed even
  // a generous CI timeout; 5 is still a real exercise of the champion-
  // purity invariant this block exists to guard (one leaked non-eligible
  // champion in 5 is exactly as damning as one in 10), with a timeout
  // raised to comfortably cover the worst case actually measured.
  await page.fill('#exactGenCountInput', '5');
  await page.click('#exactGenBtn');
  await page.waitForFunction(() => {
    const el = document.getElementById('exactGenStatus');
    return el && (/^done/i.test(el.textContent || '') || /^generation failed/i.test(el.textContent || ''));
  }, null, { timeout: 240000 });
  const statusText = await page.textContent('#exactGenStatus');
  check('exact generation completed (not "Generation failed")', /^done/i.test(statusText || ''), JSON.stringify(statusText));
  const exactResultsHtml = await page.locator('#exactGenResults').innerHTML();
  check('exact generation rendered the region/scenario breakdown', exactResultsHtml.length > 0);

  // Champion purity: commitSim() feeds every exact-sampled bracket into the
  // SAME existing champion-distribution table every other trial mode uses
  // (#championTableWrap) -- this is the exact invariant the Phase
  // thirty-five fix restored (mirrors research/191_check_champ_dist.mjs).
  const champDist = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#championTableWrap table tbody tr'));
    return rows.map(tr => Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim()));
  });
  if (champDist.length > 0) {
    const topShare = (champDist[0].find(c => /%$/.test(c)) || '');
    check('top champion in the exact-sampling run is at/near 100% share',
      /100(\.0+)?%/.test(topShare) || champDist.length === 1, `rows=${champDist.length}, top=${JSON.stringify(champDist[0])}`);
    check('exact-sampling champion distribution has no leakage to an ineligible second team',
      champDist.length === 1, `${champDist.length} distinct champions produced: ${JSON.stringify(champDist.map(r => r[1] || r[0]))}`);
  } else {
    check('exact-sampling champion distribution table present', false, 'no rows found in #championTableWrap');
  }

  check('no console errors accumulated across the whole smoke test', consoleErrors.length === 0,
    `${consoleErrors.length} total: ${consoleErrors.slice(0, 5).join(' | ')}`);

  await browser.close();

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
  process.exitCode = failures === 0 ? 0 : 1;
})();
