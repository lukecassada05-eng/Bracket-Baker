// Exhaustive bracket-realism check/filter sweep.
//
// Explicit request: "find every possible checks or filters anti-chalk,
// pro-chalk, or other, find every possible cutoffs, every way of looking at
// it and then tests every single check/filter" -- followed by "use golden as
// the model to test how checks affect the round by round and overall
// accuracy."
//
// VOCABULARY (established by this project's own 186_anti_chalk_audit.mjs):
// the 397 checks already shipped in docs/simulator.html mostly work by
// CAPPING how much upset/chaos a cohort can show, or FLOORING how many
// protected/favorite seeds must survive -- both shapes require a MINIMUM
// level of chalk (favorite-survival) to pass. This script calls that
// direction PRO-CHALK. The complementary, much-less-explored direction --a
// check that REQUIRES at least some minimum upset presence, i.e. caps how
// chalky a cohort can be-- is ANTI-CHALK. Anything that doesn't cleanly fit
// either (the bidirectional seed-count "envelope" shape the page already
// ships, e.g.) is OTHER.
//
// METHOD (matches this project's own established screening practice --
// 155/156/157/166_*.py -- generalized and run against the REAL, current
// docs/simulator.html instead of a separately-maintained Python port, which
// this project's own history shows drifts out of sync with the live page --
// see models_lib.py still pointing at the stale bracket_engine2_data_v3.json
// while the live page is on v5):
//
//  1. For every one of the 16 raw team stats (seed + 15 performance stats),
//     every pooled cohort stage (R32-entry/S16-entry/E8-entry/FF-entry/
//     champion), both a rank transform and a z-score transform, and BOTH
//     directions (ceiling/floor) -- compute the TIGHTEST cutoff that is
//     still TRUE BY CONSTRUCTION against all 23 real seasons (0 violations).
//     This is a closed-form order-statistic (the real distribution's own
//     max or min), not a sweep -- exactly how every cutoff on this page's
//     existing 397 checks was derived (see checks_lib.py's margin-push-floor
//     method), just generalized to every stat/stage/direction instead of the
//     ~10 stats already covered.
//  2. Also generates single-seed-count floor/ceiling candidates (every seed
//     1-16, every pooled region-stage) and the explicit "N+ double-digit
//     seeds reach this round" anti-chalk ideas this project already
//     hand-explored once (186/187_anti_chalk_*.mjs) but never swept
//     exhaustively or wired into an automated report.
//  3. Generates ONE bank of real Golden-model Monte Carlo trials (full
//     current 397-check realism filter ON, exactly what "Run batch" does),
//     by calling the page's OWN simulateFilteredSim()/buildTrialRecord()/
//     computeTrialScore() functions directly via page.evaluate() -- same
//     production code the live UI uses, just without its 16ms-tick-loop
//     throttle, so one bank can be built once and every candidate scored
//     against it instead of needing a separate live re-run per candidate.
//  4. For every candidate, filters that SAME bank to the trials that would
//     ALSO have passed the new candidate (on top of the current stack) and
//     recomputes round-by-round + overall accuracy on the filtered subset,
//     Golden model only, exactly the "how do checks affect round-by-round
//     and overall accuracy" ask. This is a DISCARD-only approximation (a
//     rejected trial is dropped, not re-rolled to a fresh replacement) --
//     the same approximation 157_zscore_full_sweep.py's "incr_fail" measure
//     already used project-wide; documented plainly in the report, not
//     hidden.
//
// Usage: node ci/check_filter_sweep.mjs <trialsPerSeason> <outJson> <outPdf> [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIALS_PER_SEASON = parseInt(process.argv[2] || '2000', 10);
const OUT_JSON = process.argv[3] || 'check_filter_sweep_results.json';
const OUT_PDF = process.argv[4] || 'check_filter_sweep_report.pdf';
const PAGE_PATH = process.argv[5] || path.join(__dirname, '..', 'docs', 'simulator.html');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo'];
// Best-effort orientation for LABELING only (pro-chalk vs anti-chalk) --
// both the ceiling and the floor cutoff are computed and tested for every
// stat regardless of this table, so a wrong guess here only mislabels which
// column a result lands in, never which candidates get run.
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true,
};
const STAGES = ['R32', 'S16', 'E8', 'FF', 'CHAMP'];
// Already-shipped pooled-cohort-average rank cutoffs (R32/S16/E8/FF groups),
// ported from checks_lib.py / the live page's own R32_GROUP_CUTOFFS etc., so
// the report can flag "already shipped, re-derived" vs "brand new".
const SHIPPED_RANK_CEILING = {
  R32: { seed: 6.78, adjem: 25.69, elo: 26.97, adjoe: 30.16, adjde: 28.28, rs: 28.03, sos: 27.38, momentum: 38.25, adjtempo: 36.56, luck: 37.75 },
  S16: { seed: 6.12, adjem: 21.88, elo: 27.00, adjoe: 24.19, adjde: 30.44, rs: 21.38, sos: 31.31, momentum: 41.50, adjtempo: 41.56, luck: 39.00 },
  E8: { seed: 6.12, adjem: 27.50, elo: 22.62, adjoe: 22.50, adjde: 30.62, rs: 19.88, sos: 29.12, momentum: 40.75, adjtempo: 51.12, luck: 41.38 },
  FF: { seed: 7.25, adjem: 33.75, elo: 28.50, adjoe: 26.25, adjde: 37.75, rs: 28.00, sos: 38.00, momentum: 54.75, adjtempo: 49.50, luck: 44.75 },
};

function mean(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }
function stdev(arr) { const m = mean(arr); return Math.sqrt(mean(arr.map(x => (x - m) ** 2))); }

function rankMap(teams, stat, higherBetter) {
  const finite = teams.filter(t => typeof t[stat] === 'number' && isFinite(t[stat]));
  const sorted = finite.slice().sort((a, b) => higherBetter ? b[stat] - a[stat] : a[stat] - b[stat]);
  const m = new Map();
  sorted.forEach((t, i) => m.set(t.name, i + 1));
  return m;
}

function cohortMean(teams, rankOrZ) {
  const vals = teams.map(t => rankOrZ.get(t.name)).filter(v => v != null);
  if (!vals.length) return null;
  return mean(vals);
}

// The page's entire script is one `(function(){ "use strict"; ... })();` IIFE
// -- nothing inside it (not `const DATA`, not any `function` declaration) is
// reachable from page.evaluate(), which injects code into the page's global
// scope, outside that closure. Rather than depend on the separate, easily-
// stale research/test_harness_sim.html (a static file that can silently drift
// from docs/simulator.html the same way models_lib.py drifted from the real
// page's data), this writes a scratch copy of the CURRENT docs/simulator.html
// with one purely-additive line inserted right before the IIFE's closing
// `})();`, exposing only the handful of internals this script needs. Nothing
// about docs/simulator.html itself is ever touched -- the patched copy is
// scratch, written under the OS temp dir, and this is re-derived fresh from
// the real page every run, so it can't go stale.
const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';
function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count} -- docs/simulator.html's structure changed, update CLOSER in check_filter_sweep.mjs`);
  const inject = `\n  window.__sweepHarness = { currentProbFn, simulateFilteredSim, buildTrialRecord, computeTrialScore };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `sweep_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  await page.goto('file://' + path.resolve(harnessPath));
  await page.waitForSelector('#runBatchBtn');
  await page.click('button[data-model="golden"]');
  await page.check('#profileFilterToggle');

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => o.value));

  // realInstances[stage][stat] -> array of { value, season, scope } for every
  // real pooled-cohort instance (one per season, "scope":"national") PLUS,
  // separately, per-region instances (for a future per-region pass -- kept
  // here but the report currently only uses the pooled ones, see the
  // methodology note in the PDF).
  const realRank = {}, realZ = {};
  STAGES.forEach(s => { realRank[s] = {}; realZ[s] = {}; STATS.forEach(st => { realRank[s][st] = []; realZ[s][st] = []; }); });
  const realSeedCounts = {}; // stage -> seed(1-16) -> array of {season,count}
  STAGES.filter(s => s !== 'CHAMP').forEach(s => { realSeedCounts[s] = {}; for (let sd = 1; sd <= 16; sd++) realSeedCounts[s][sd] = []; });
  const realAntiChalkPooled = []; // {season, count} -- double-digit seeds reaching S16+E8+FF, pooled across those 3 rounds (186/187's idea)

  // MC bank: per season, array of compact trial records.
  const bank = []; // { season, score:{correct[6],total[6]}, cohorts:{R32,S16,E8,FF: [{seed,...stats}]}, champion:{...} }
  // Per-season rank maps (name -> rank within that season's own 64-team
  // field), stat -> Map. A trial's cohort composition changes who WINS each
  // game, never who's IN the 64-team field for that season, so the same
  // season-level rank map scores every banked trial from that season -- no
  // need to reconstruct a 64-team field per trial.
  const rankMapsBySeason = {};
  const zMapsBySeason = {}; // stat -> Map(name -> oriented z), same reuse logic as rank maps above

  for (const yearVal of years) {
    await page.selectOption('#yearSelect', { value: yearVal });
    await page.click('#loadYearBtn');

    const { seasonData, trials } = await page.evaluate(({ N, STATS, HIGHER_IS_BETTER }) => {
      // Top-level `const DATA` in the page's own inline <script> is scoped to
      // that script's own lexical environment, not `window` -- invisible to a
      // function injected via page.evaluate() even though it runs in the same
      // page. Re-parse the same JSON the page itself parsed, straight from
      // the DOM, instead of relying on DATA being reachable.
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const season = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const field = season.regions.flatMap(r => r.teams);
      const pick = (t) => { const o = { name: t.name }; STATS.forEach(s => { o[s] = t[s]; }); return o; };

      // --- real cohorts for this season ---
      const cohortsByStage = {
        R32: season.regions.flatMap(r => r.actual.round64_winners.map(n => field.find(t => t.name === n))),
        S16: season.regions.flatMap(r => r.actual.round32_winners.map(n => field.find(t => t.name === n))),
        E8: season.regions.flatMap(r => r.actual.sweet16_winners.map(n => field.find(t => t.name === n))),
        FF: season.regions.map(r => field.find(t => t.name === r.actual.elite8_winner)),
        CHAMP: [field.find(t => t.name === season.champion)],
      };
      const seedCounts = {};
      ['R32', 'S16', 'E8', 'FF'].forEach(stage => {
        seedCounts[stage] = {};
        for (let sd = 1; sd <= 16; sd++) seedCounts[stage][sd] = cohortsByStage[stage].filter(t => t && t.seed === sd).length;
      });
      const antiChalkPooled = ['S16', 'E8', 'FF'].reduce((acc, stage) => acc + cohortsByStage[stage].filter(t => t && t.seed >= 10).length, 0);

      const seasonOut = { cohortsByStage: Object.fromEntries(Object.entries(cohortsByStage).map(([k, v]) => [k, v.filter(Boolean).map(pick)])), field: field.map(pick), seedCounts, antiChalkPooled };

      // --- Golden-model MC bank for this season ---
      const h = window.__sweepHarness;
      const probFn = h.currentProbFn();
      const trialsOut = [];
      for (let i = 0; i < N; i++) {
        const sim = h.simulateFilteredSim(probFn);
        const record = h.buildTrialRecord(0, sim.regionOut, sim.ffTeams, sim.sf1Winner, sim.sf2Winner, sim.champion, null, null, probFn);
        const score = h.computeTrialScore(record);
        if (!score) continue;
        trialsOut.push({
          score,
          cohorts: {
            R32: sim.regionOut.flatMap(r => r.round64.map(pick)),
            S16: sim.regionOut.flatMap(r => r.round32.map(pick)),
            E8: sim.regionOut.flatMap(r => r.sweet16.map(pick)),
            FF: sim.regionOut.map(r => pick(r.finalFourTeam)),
          },
          champion: pick(sim.champion),
        });
      }
      return { seasonData: seasonOut, trials: trialsOut };
    }, { N: TRIALS_PER_SEASON, STATS, HIGHER_IS_BETTER });

    // --- fold this season's real cohorts into the real-instance pools ---
    const fullField = seasonData.field;
    rankMapsBySeason[yearVal] = {};
    zMapsBySeason[yearVal] = {};
    STATS.forEach(stat => {
      const rk = rankMap(fullField, stat, HIGHER_IS_BETTER[stat]);
      rankMapsBySeason[yearVal][stat] = rk;
      const m = mean(fullField.filter(t => isFinite(t[stat])).map(t => t[stat]));
      const sd = stdev(fullField.filter(t => isFinite(t[stat])).map(t => t[stat])) || 1e-9;
      const zOf = (v) => HIGHER_IS_BETTER[stat] ? (v - m) / sd : -(v - m) / sd; // oriented so higher-z == better
      const zMap = new Map();
      fullField.forEach(t => { if (isFinite(t[stat])) zMap.set(t.name, zOf(t[stat])); });
      zMapsBySeason[yearVal][stat] = zMap;
      STAGES.forEach(stage => {
        const cohort = seasonData.cohortsByStage[stage];
        const rVal = cohortMean(cohort, rk);
        if (rVal != null) realRank[stage][stat].push(rVal);
        const zvals = cohort.map(t => isFinite(t[stat]) ? zOf(t[stat]) : null).filter(v => v != null);
        if (zvals.length) realZ[stage][stat].push(mean(zvals));
      });
    });
    ['R32', 'S16', 'E8', 'FF'].forEach(stage => {
      for (let sd = 1; sd <= 16; sd++) realSeedCounts[stage][sd].push(seasonData.seedCounts[stage][sd]);
    });
    realAntiChalkPooled.push(seasonData.antiChalkPooled);

    trials.forEach(t => { t.season = yearVal; bank.push(t); });
    console.log(`season ${yearVal}: ${trials.length} trials banked`);
  }

  // ============================================================ candidates
  const candidates = [];

  function addCandidate(c) { candidates.push(c); }

  // --- single-stat cohort-average candidates (rank + z, ceiling + floor) ---
  STAGES.forEach(stage => {
    STATS.forEach(stat => {
      [['rank', realRank], ['z', realZ]].forEach(([transform, pool]) => {
        const vals = pool[stage][stat];
        if (!vals.length) return;
        const ceilingCutoff = Math.max(...vals); // tightest ceiling that still admits every real instance
        const floorCutoff = Math.min(...vals); // tightest floor that still admits every real instance
        // rank: ceiling=pro-chalk, floor=anti-chalk. z (oriented higher=better): floor=pro-chalk, ceiling=anti-chalk.
        const ceilCategory = transform === 'rank' ? 'pro-chalk' : 'anti-chalk';
        const floorCategory = transform === 'rank' ? 'anti-chalk' : 'pro-chalk';
        const shipped = transform === 'rank' && SHIPPED_RANK_CEILING[stage] && SHIPPED_RANK_CEILING[stage][stat] != null;
        addCandidate({
          id: `${stage}|${stat}|${transform}|ceiling`, stage, stat, transform, direction: 'ceiling',
          category: ceilCategory, cutoff: ceilingCutoff, support: vals.length,
          alreadyShipped: shipped, shippedCutoff: shipped ? SHIPPED_RANK_CEILING[stage][stat] : null,
          evaluate: (cohortMeanVal) => cohortMeanVal <= ceilingCutoff,
        });
        addCandidate({
          id: `${stage}|${stat}|${transform}|floor`, stage, stat, transform, direction: 'floor',
          category: floorCategory, cutoff: floorCutoff, support: vals.length,
          alreadyShipped: false, shippedCutoff: null,
          evaluate: (cohortMeanVal) => cohortMeanVal >= floorCutoff,
        });
      });
    });
  });

  // --- single-seed-count floor/ceiling candidates ---
  ['R32', 'S16', 'E8', 'FF'].forEach(stage => {
    for (let sd = 1; sd <= 16; sd++) {
      const counts = realSeedCounts[stage][sd];
      const floorCutoff = Math.min(...counts);
      const ceilingCutoff = Math.max(...counts);
      const category = sd <= 4 ? (['floor'].map(() => null), 'pro-chalk-or-anti-chalk') : 'pro-chalk-or-anti-chalk';
      addCandidate({
        id: `${stage}|seedcount${sd}|floor`, stage, stat: `seed==${sd} count`, transform: 'count', direction: 'floor',
        category: sd <= 4 ? 'pro-chalk' : 'anti-chalk', cutoff: floorCutoff, support: counts.length,
        alreadyShipped: false, shippedCutoff: null, isSeedCount: true, seed: sd,
        evaluate: (cohort) => cohort.filter(t => t.seed === sd).length >= floorCutoff,
      });
      addCandidate({
        id: `${stage}|seedcount${sd}|ceiling`, stage, stat: `seed==${sd} count`, transform: 'count', direction: 'ceiling',
        category: sd <= 4 ? 'anti-chalk' : 'pro-chalk', cutoff: ceilingCutoff, support: counts.length,
        alreadyShipped: false, shippedCutoff: null, isSeedCount: true, seed: sd,
        evaluate: (cohort) => cohort.filter(t => t.seed === sd).length <= ceilingCutoff,
      });
    }
  });

  // --- explicit anti-chalk floor ideas already hand-explored once (186/187) ---
  {
    const floorCutoff = Math.min(...realAntiChalkPooled);
    addCandidate({
      id: 'POOLED|doubledigit_s16e8ff|floor', stage: 'S16+E8+FF pooled', stat: 'seed>=10 count', transform: 'count', direction: 'floor',
      category: 'anti-chalk', cutoff: floorCutoff, support: realAntiChalkPooled.length,
      alreadyShipped: false, shippedCutoff: null, isPooledAntiChalk: true,
      evaluate: (trial) => {
        const count = ['S16', 'E8', 'FF'].reduce((acc, st) => acc + trial.cohorts[st].filter(t => t.seed >= 10).length, 0);
        return count >= floorCutoff;
      },
    });
  }

  // =================================================== score vs the MC bank
  const BASE = { correct: [0, 0, 0, 0, 0, 0], total: [0, 0, 0, 0, 0, 0] };
  bank.forEach(t => { for (let i = 0; i < 6; i++) { BASE.correct[i] += t.score.correct[i]; BASE.total[i] += t.score.total[i]; } });
  const ROUND_LABELS = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite 8', 'Final Four', 'Championship'];
  function acc(correct, total) { return total > 0 ? 100 * correct / total : null; }
  function overallAcc(c) { const tc = c.correct.reduce((a, b) => a + b, 0), tt = c.total.reduce((a, b) => a + b, 0); return tt > 0 ? 100 * tc / tt : null; }
  const baseRoundAcc = ROUND_LABELS.map((l, i) => acc(BASE.correct[i], BASE.total[i]));
  const baseOverall = overallAcc(BASE);

  candidates.forEach(c => {
    let kept = 0;
    const filt = { correct: [0, 0, 0, 0, 0, 0], total: [0, 0, 0, 0, 0, 0] };
    bank.forEach(t => {
      let passes;
      if (c.isPooledAntiChalk) {
        passes = c.evaluate(t);
      } else if (c.isSeedCount) {
        passes = c.evaluate(t.cohorts[c.stage]);
      } else {
        const cohort = c.stage === 'CHAMP' ? [t.champion] : t.cohorts[c.stage];
        // A trial's cohort COMPOSITION changes (who won which game), but the
        // season's own 64-team field -- and therefore every team's rank/z for
        // a given stat -- does not. Reuse the per-season lookup maps built
        // above instead of recomputing anything from just this trial's
        // cohort (which would be the wrong population for a rank/z-score).
        const lookup = c.transform === 'rank' ? rankMapsBySeason[t.season][c.stat] : zMapsBySeason[t.season][c.stat];
        const vals = cohort.map(x => lookup.get(x.name)).filter(v => v != null);
        if (!vals.length) { passes = true; } else {
          const m2 = mean(vals);
          passes = c.direction === 'ceiling' ? m2 <= c.cutoff : m2 >= c.cutoff;
        }
      }
      if (passes === null) return; // rank candidates: skip MC scoring, TBC-only
      if (passes) {
        kept++;
        for (let i = 0; i < 6; i++) { filt.correct[i] += t.score.correct[i]; filt.total[i] += t.score.total[i]; }
      }
    });
    c.mcEvaluated = kept > 0 || candidates.some(x => x.id === c.id);
    c.nKeptOfBank = kept;
    c.bankSize = bank.length;
    c.incrementalRejectPct = bank.length ? 100 * (bank.length - kept) / bank.length : null;
    c.vacuous = kept === bank.length; // rejects nothing
    c.roundAccDelta = kept > 0 ? ROUND_LABELS.map((l, i) => {
      const a = acc(filt.correct[i], filt.total[i]);
      return a != null && baseRoundAcc[i] != null ? +(a - baseRoundAcc[i]).toFixed(3) : null;
    }) : null;
    c.overallAccAfter = kept > 0 ? overallAcc(filt) : null;
    c.overallAccDelta = c.overallAccAfter != null && baseOverall != null ? +(c.overallAccAfter - baseOverall).toFixed(3) : null;
  });

  // Drop function references before serializing.
  const serializable = candidates.map(({ evaluate, ...rest }) => rest);
  const results = {
    generatedAt: new Date().toISOString(),
    trialsPerSeason: TRIALS_PER_SEASON,
    bankSize: bank.length,
    baseline: { roundAcc: baseRoundAcc, overall: baseOverall, correct: BASE.correct, total: BASE.total },
    candidateCount: candidates.length,
    candidates: serializable,
    consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 1));
  console.log(`Wrote ${OUT_JSON} (${candidates.length} candidates, bank of ${bank.length} trials)`);

  // =================================================================== PDF
  const scored = serializable.filter(c => c.roundAccDelta != null && !c.vacuous);
  scored.sort((a, b) => Math.abs(b.overallAccDelta || 0) - Math.abs(a.overallAccDelta || 0));
  const top = scored.slice(0, 60);

  const byCategory = {};
  serializable.forEach(c => { byCategory[c.category] = (byCategory[c.category] || 0) + 1; });
  const nVacuous = serializable.filter(c => c.vacuous).length;
  const nRankSkipped = serializable.filter(c => c.roundAccDelta == null && !c.vacuous).length;
  const nShipped = serializable.filter(c => c.alreadyShipped).length;

  const summaryHtml = `
    <p class="section-note">Candidate universe: <strong>${serializable.length}</strong> single-stat/seed-count checks across
    every one of the 16 raw team stats &times; 5 cohort stages (Round-of-32-entry, Sweet-16-entry, Elite-Eight-entry,
    Final-Four-entry, Champion) &times; rank and z-score transforms &times; both directions, plus every single-seed-count
    floor/ceiling at every stage, plus the pooled double-digit-seed anti-chalk idea from this project's own
    186/187_anti_chalk_*.mjs research. ${nShipped} candidates re-derive a cutoff this page already ships (flagged "shipped"
    in the full data, not duplicated here as a "new" finding).</p>
    <table><tr><th>Category</th><th>Count</th></tr>
      ${Object.entries(byCategory).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}
    </table>
    <p class="section-note">${nVacuous} candidates are <strong>vacuous</strong> (reject 0% of the Golden-model Monte Carlo
    bank even though they're true-by-construction against real seasons -- i.e. real brackets already always satisfy them,
    so shipping them would change nothing).${nRankSkipped ? ` ${nRankSkipped} candidates had no real-season instance to
    derive a cutoff from (a stat missing for every team in that cohort across all 23 seasons) and are excluded entirely.` : ''}</p>
    <p class="section-note">Baseline (current 397-check stack, Golden model, ${bank.length.toLocaleString()} banked trials
    across ${TRIALS_PER_SEASON}/season &times; 23 seasons): ${ROUND_LABELS.map((l, i) => `${esc(l)} ${baseRoundAcc[i] != null ? baseRoundAcc[i].toFixed(2) : 'n/a'}%`).join(', ')},
    overall ${baseOverall != null ? baseOverall.toFixed(2) : 'n/a'}%.</p>
  `;

  const topRows = top.map(c => `<tr>
    <td>${esc(c.stage)}</td><td>${esc(c.stat)}</td><td>${esc(c.transform)}</td><td>${esc(c.direction)}</td>
    <td>${esc(c.category)}</td><td>${c.cutoff.toFixed(3)}</td><td>${c.incrementalRejectPct.toFixed(2)}%</td>
    <td class="${(c.overallAccDelta || 0) >= 0 ? 'ok' : 'fail'}">${c.overallAccDelta != null ? (c.overallAccDelta >= 0 ? '+' : '') + c.overallAccDelta.toFixed(3) + 'pp' : 'n/a'}</td>
    <td>${c.alreadyShipped ? 'shipped' : 'new'}</td>
  </tr>`).join('');

  const methodologyHtml = `
    <p class="section-note">1. For every (stat, stage, transform) pair, the tightest ceiling/floor cutoff that stays
    true-by-construction against all 23 real seasons is a closed-form order statistic (the real distribution's own max
    or min) -- the same method every cutoff on this page's existing 397 checks already used, generalized to all 16 stats
    (6 of which -- volatility, volatility_pos, volatility_neg, quality_elo, clutch_elo, recent_quality_elo -- are not yet
    covered by any single-stat ceiling/floor check on the live page, only buried inside a few multi-stat "triple"
    interactions).</p>
    <p class="section-note">2. "Anti-chalk" vs "pro-chalk" follows this project's own 186_anti_chalk_audit.mjs
    terminology: pro-chalk requires a MINIMUM level of favorite-survival (the shape every shipped check already uses);
    anti-chalk requires a MINIMUM level of upset presence (caps how chalky a cohort can look). Rank-transform direction
    labels assume lower rank = better; z-transform direction labels assume the table above's higher-is-better guess per
    stat -- both directions are tested regardless of the guess, so a wrong guess only mislabels a result, never skips it.</p>
    <p class="section-note">3. Round-by-round / overall accuracy impact is a DISCARD-only approximation: the SAME bank
    of Golden-model Monte Carlo trials (generated once, under the full current 397-check stack) is re-filtered per
    candidate and round accuracy is recomputed on the surviving subset -- a rejected trial is dropped, not re-rolled to a
    fresh replacement the way a live "Run batch" with the check actually shipped would behave. This is the exact same
    approximation this project's own 157_zscore_full_sweep.py ("incr_fail") used throughout its screening history --
    documented here, not hidden. Any candidate this report recommends shipping should get a live re-roll confirmation
    (this project's established pattern: 147_candidate_ee_backtest.mjs / 159_verify_tbc_live.mjs) before it goes in.</p>
    <p class="section-note">4. Scope of this pass: single-stat cohort averages, single-seed-count floors/ceilings, and
    the pooled anti-chalk idea. NOT yet covered: per-region (vs. pooled) cohort checks, cross-region comparisons,
    pairwise stat&times;stat or triple interactions, and champion-path (game-log) checks -- all real additional surface
    this project's own 397-check inventory already covers in part; left for a future pass, same as this project's own
    documented backlog items (CHECK_INVENTORY.md's "left on the shelf").</p>
  `;

  await renderReportPdf({
    title: 'Exhaustive Check/Filter Sweep',
    subtitle: `Golden model &middot; ${bank.length.toLocaleString()} Monte Carlo trials across 23 real seasons &middot; generated ${new Date().toISOString()}`,
    bodyHtml: `
      <h2>Summary</h2>${summaryHtml}
      <h2>Top ${top.length} candidates by |overall accuracy impact| (non-vacuous)</h2>
      <table><tr><th>Stage</th><th>Stat</th><th>Transform</th><th>Direction</th><th>Category</th><th>Cutoff</th><th>Incr. reject %</th><th>Overall &Delta;</th><th>Status</th></tr>
      ${topRows}</table>
      <h2>Methodology &amp; scope</h2>${methodologyHtml}
    `,
    footer: `Full ${serializable.length}-candidate data: ${path.basename(OUT_JSON)} (uploaded alongside this PDF). Console errors during generation: ${consoleErrors.length}.`,
    outPath: OUT_PDF,
  });
  console.log(`Wrote ${OUT_PDF}`);

  await browser.close();
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
