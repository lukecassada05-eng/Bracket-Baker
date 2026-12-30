// Greedy, HANG-SAFE generation-feasibility tester for the zimbalance research
// backlog (ci/imbalance_zscore_research.mjs's output).
//
// WHY THIS EXISTS: ci/imbalance_zscore_tolerance_check.mjs already answers
// "would a new real season likely still pass" -- a pure statistical check,
// computed directly from each real historical season's field values, with
// NO live bracket generation involved at all. It found the properly-
// filtered 742-candidate shortlist (positive-delta only, <=15% individual
// incrementalRejectPct, <90% overlap with anything shipped) tolerance-safe
// for old_pos_neutral (24/24 after a feature re-fit) but not old_all (best
// 23/24, missing 2019 by a wide margin).
//
// Direct live testing (this session, informal/throwaway harnesses, not
// committed) found tolerance-safety is NOT sufficient: even the full
// tolerance-passing 742-candidate shortlist collapses old_pos_neutral's
// *generation* feasibility outright (champFeasibleChampionNames() comes back
// empty -- every trial silently falls back to plain random generation),
// and this can happen with as few as a handful of the shortlist's own best-
// ranked candidates. Worse, a bad interaction isn't always a fast "no" --
// a Final-Four-stage candidate can make buildExactSamplingContext()'s own
// one-time precompute (which evaluates cross-region FF-stage combinations
// up front, not through a bounded retry loop) take a very long time before
// giving up, which can hang a naive live-probing script outright.
//
// This script tests generation-feasibility directly (not a statistical
// proxy) while staying safe against that hang: each candidate is tested on
// its OWN fresh page, wrapped in Promise.race against a hard per-candidate
// wall-clock budget (DEFAULT_CANDIDATE_BUDGET_MS) -- if the budget is hit,
// the page is force-closed (killing whatever the browser's main thread was
// doing) and the candidate is rejected, rather than letting one bad
// candidate stall the whole run. Builds a batch greedily, in the SAME
// priority order (by overallAccDelta, descending) as the tolerance
// checker's own shortlist, against a small set of the hardest documented
// year/stack combos from this session's own profiling -- keeps a candidate
// only if every tested combo still produces at least one real
// (non-fallback) exact-sampled bracket within the budget. Accepted
// candidates accumulate and are re-tested on every subsequent page, so
// the final accepted list reflects their JOINT survivability, not just
// each one's survivability against today's shipped stack alone.
//
// Usage: node ci/imbalance_zscore_feasibility_check.mjs <imbalanceResultsJson> [maxCandidatesToTest] [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMBALANCE_JSON = process.argv[2] || path.join(__dirname, '..', 'imbalance_zscore_research_results.json');
const MAX_CANDIDATES = parseInt(process.argv[3] || '742', 10);
const PAGE_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');

const DEFAULT_CANDIDATE_BUDGET_MS = 12000; // hard wall-clock cap per candidate, across ALL test combos
const EXACT_GEN_TIME_BUDGET_MS = 8000;      // window.__exactGenTimeBudgetMs -- bounds the trial loop itself once it starts
const TRIAL_COUNT = 15;

// Same "hardest documented combo" years surfaced by this session's own
// direct profiling (ci/_tmp_profile_exact_sampler.mjs, ci/_tmp_fast_
// sampler_compare.mjs, deleted after use per this project's convention --
// the findings live on in docs/simulator.html's Phase sixty-six changelog
// entry). old_all is tested too even though the tolerance checker already
// ruled out the full 742 for it -- a smaller accepted subset may still be
// jointly safe for old_all even where the full shortlist isn't.
const TEST_COMBOS = [
  { year: '2024', stack: 'old_pos_neutral' },
  { year: '2018', stack: 'old_pos_neutral' },
  { year: '2023', stack: 'old_pos_neutral' },
  { year: '2023', stack: 'old_all' },
];

const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';

function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count}`);
  const inject = `\n  window.__feasHarness = { CHECK_STACKS };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `imbalance_feasibility_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

function maxOverlap(c) {
  const r = c.redundancy;
  if (!r || !r.length) return 0;
  return Math.max(...r.map(e => e.overlapPct));
}

function buildShortlist(research) {
  const nv = research.candidates.filter(c => !c.vacuous);
  const novelOrLowOverlap = nv.filter(c => maxOverlap(c) < 90);
  return novelOrLowOverlap
    .filter(c => (c.overallAccDelta || 0) > 0 && c.incrementalRejectPct <= 15)
    .sort((a, b) => b.overallAccDelta - a.overallAccDelta);
}

// Tests `accepted` (already-confirmed-safe candidates) PLUS `candidate` on a
// fresh page, pushed into BOTH old_pos_neutral's and old_all's live
// candidate arrays (matching reality -- a shipped positive-category
// candidate flows into both stacks). Wrapped in Promise.race against
// budgetMs; on timeout the page is force-closed, which is the only way to
// actually recover from a hung synchronous in-page computation (a Node-
// side timeout alone would stop WAITING but leave the browser tab's main
// thread still spinning).
async function testCandidate(browser, harnessPath, accepted, candidate, budgetMs) {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push('PAGEERROR: ' + err.message));

  const run = (async () => {
    await page.goto('file://' + harnessPath, { waitUntil: 'networkidle' });
    await page.evaluate((cands) => {
      for (const cand of cands) {
        const target = cand.stage === 'CHAMP' ? 'champCandidates' : 'regionCandidates';
        for (const stack of ['old_pos_neutral', 'old_all']) {
          window.__feasHarness.CHECK_STACKS[stack][target].push(cand);
        }
      }
    }, accepted.concat([candidate]));

    const results = [];
    for (const { year, stack } of TEST_COMBOS) {
      await page.evaluate((ms) => { window.__exactGenTimeBudgetMs = ms; }, EXACT_GEN_TIME_BUDGET_MS);
      await page.selectOption('#yearSelect', year);
      await page.click('#loadYearBtn');
      await page.waitForTimeout(200);
      await page.click(`button[data-stack="${stack}"]`);
      await page.waitForTimeout(200);
      await page.fill('#exactGenCountInput', String(TRIAL_COUNT));
      await page.click('#exactGenBtn');
      await page.waitForFunction(() => {
        const el = document.querySelector('#exactGenStatus');
        return el && /done|complete|generated|finished|fail/i.test(el.textContent || '');
      }, { timeout: budgetMs });
      const text = await page.textContent('#exactGenResults').catch(() => '');
      const usedFallback = (text || '').includes('fell back to standard random generation');
      results.push({ year, stack, usedFallback });
      if (usedFallback) break; // no point testing further combos once one has already failed
    }
    return { ok: results.every(r => !r.usedFallback), results, errors };
  })();

  const timeout = new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), budgetMs));
  const outcome = await Promise.race([run, timeout]);
  await page.close().catch(() => {}); // force-closes even if `run` is still executing inside the page
  if (outcome.timedOut) return { ok: false, timedOut: true, results: [], errors: [] };
  return outcome;
}

(async () => {
  const research = JSON.parse(fs.readFileSync(IMBALANCE_JSON, 'utf8'));
  const shortlist = buildShortlist(research).slice(0, MAX_CANDIDATES);
  console.log(`Testing up to ${shortlist.length} shortlisted candidates (of ${research.candidates.length} raw, same filter as ci/imbalance_zscore_tolerance_check.mjs) against ${TEST_COMBOS.length} combos, ${DEFAULT_CANDIDATE_BUDGET_MS}ms budget each.`);

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  const browser = await chromium.launch();
  const accepted = [];
  const rejected = [];

  for (let i = 0; i < shortlist.length; i++) {
    const c = shortlist[i];
    const candidate = { ...c, kind: 'imbalance', category: 'positive', alreadyShipped: false };
    const outcome = await testCandidate(browser, harnessPath, accepted, candidate, DEFAULT_CANDIDATE_BUDGET_MS);

    const label = `[${i + 1}/${shortlist.length}] stage=${c.stage} a=${c.a} b=${c.b} mode=${c.mode} accDelta=${c.overallAccDelta.toFixed(3)} rejectPct=${c.incrementalRejectPct.toFixed(1)}`;
    if (outcome.ok) {
      accepted.push(candidate);
      console.log(`ACCEPT ${label}  (${accepted.length} accepted so far)`);
    } else {
      rejected.push({ ...c, reason: outcome.timedOut ? 'timeout' : 'fallback', results: outcome.results });
      console.log(`REJECT ${label} -- ${outcome.timedOut ? 'TIMED OUT (candidate force-killed)' : 'fallback on ' + JSON.stringify(outcome.results.filter(r => r.usedFallback))}`);
    }

    if ((i + 1) % 10 === 0) {
      fs.writeFileSync(
        path.join(__dirname, '..', 'imbalance_feasibility_check_partial.json'),
        JSON.stringify({ tested: i + 1, acceptedCount: accepted.length, rejectedCount: rejected.length, accepted, rejected }, null, 2),
      );
    }
  }

  await browser.close();
  fs.unlinkSync(harnessPath);

  const out = {
    generatedAt: new Date().toISOString(),
    shortlistSize: shortlist.length,
    tested: accepted.length + rejected.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    accepted,
    rejected,
  };
  fs.writeFileSync(path.join(__dirname, '..', 'imbalance_feasibility_check_results.json'), JSON.stringify(out, null, 2));
  console.log(`\nDone. Accepted ${accepted.length} of ${shortlist.length} tested. Wrote imbalance_feasibility_check_results.json`);
})();
