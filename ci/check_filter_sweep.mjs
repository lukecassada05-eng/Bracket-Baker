// Exhaustive bracket-realism check/filter sweep -- v2.
//
// Explicit requests driving this version:
//  "find every possible checks or filters anti-chalk, pro-chalk, or other,
//  find every possible cutoffs, every way of looking at it and then tests
//  every single check/filter... use golden as the model to test how checks
//  affect the round by round and overall accuracy" -- followed by "I want
//  the workflow to look at every stat... find ceiling and floors etc to find
//  as many possible checks/filter per round, up to 3-way interactions...
//  cohort, average, difference, pathway, round by round, bracket averages,
//  every way should be looked at."
//
// SCOPE (v2, roughly 10,000 candidates):
//  - COHORT LEVELS: R32-entry/S16-entry/E8-entry/FF-entry/Champion (as v1),
//    plus BRACKET (all four region stages' cohorts pooled into one, 60
//    teams -- the "bracket averages" ask) and a separate PATH level (the
//    champion's own walked sequence of defeated opponents, one per round --
//    the "pathway" ask, same shape as this page's shipped champion-path
//    checks #115-119).
//  - SINGLES: every stat, every one of the 6 cohort levels, rank + z-score
//    transform, ceiling + floor direction.
//  - PAIRS (2-way): every pair of stats, every cohort level, two operations
//    -- RANK-PRODUCT (this page's own shipped pairwise-interaction shape)
//    and Z-SCORE DIFFERENCE (the "difference" ask; raw-value differences
//    aren't unit-comparable across arbitrary stat pairs, so this reuses the
//    same oriented z-scores the singles z-transform already relies on) --
//    ceiling + floor each.
//  - TRIPLES (3-way): every triple of stats, every cohort level, RANK-
//    PRODUCT only (matches this page's one existing shipped triple), ceiling
//    + floor.
//  - SEED COUNTS: every seed 1-16, every region-pooled stage (+ the pooled
//    Bracket level), floor + ceiling.
//  - CHAMPION PATH: for every stat, "opponent count with this stat's rank in
//    the bottom 15 / top 15 (nationally, that season) is at most N" -- same
//    shape as the shipped champion-path checks, generalized to all 16 stats.
//
// PERFORMANCE: scoring thousands of candidates against a multi-ten-thousand-
// trial bank is the one part of this script that has to be fast, and the
// obvious approach (look up each team's stat by NAME, as a JS object
// property, inside the per-candidate scoring loop) measured at >6.5 minutes
// and still unfinished for ~7,000 candidates in local benchmarking --
// megamorphic property access (one code site, 16+ different key strings)
// defeats V8's inline caches. The fix: resolve every team's rank AND
// z-score for every stat into flat Float64Array buffers, indexed by a fixed
// NUMERIC stat position, ONCE right after the Monte Carlo bank is built (one
// pass, ~¼ billion Map.get() calls, a couple of seconds) -- every
// single/pair/triple candidate then only ever does numeric array arithmetic,
// never a name lookup. Benchmarked at 56 seconds for a comparable candidate
// count against a comparable bank size. Seed-count/path/pooled-anti-chalk
// candidates stay on the simpler object-based path (only ~200 of them, not
// performance-sensitive).
//
// Usage: node ci/check_filter_sweep.mjs <trialsPerSeason> <outJson> <outPdf> [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIALS_PER_SEASON = parseInt(process.argv[2] || '1000', 10);
const OUT_JSON = process.argv[3] || 'check_filter_sweep_results.json';
const OUT_PDF = process.argv[4] || 'check_filter_sweep_report.pdf';
const PAGE_PATH = process.argv[5] || path.join(__dirname, '..', 'docs', 'simulator.html');
// MODEL used to be hardcoded to "golden" (button[data-model="golden"] was
// clicked directly below with no variable at all) -- added as a 6th CLI arg
// so check_filter_sweep.yml can expose model choice instead of always
// measuring against Golden specifically.
const MODEL = process.argv[6] || 'golden';
const MODEL_LABELS = { golden: 'Golden', golden_v2: 'Golden v2', diamond: 'Diamond' };
const MODEL_LABEL = MODEL_LABELS[MODEL] || MODEL;

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo'];
const NSTATS = STATS.length;
// Best-effort orientation for LABELING only (pro-chalk vs anti-chalk) -- both
// directions are computed and tested for every stat regardless of this
// table, so a wrong guess here only mislabels a result, never skips it.
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true,
};
const REGION_STAGES = ['R32', 'S16', 'E8', 'FF']; // pooled across 4 regions, one instance per season
const STAGES = [...REGION_STAGES, 'CHAMP', 'BRACKET']; // BRACKET = R32+S16+E8+FF pooled together
const STAGE_SIZES = { R32: 32, S16: 16, E8: 8, FF: 4, CHAMP: 1, BRACKET: 60 };

const SHIPPED_RANK_CEILING = {
  R32: { seed: 6.78, adjem: 25.69, elo: 26.97, adjoe: 30.16, adjde: 28.28, rs: 28.03, sos: 27.38, momentum: 38.25, adjtempo: 36.56, luck: 37.75 },
  S16: { seed: 6.12, adjem: 21.88, elo: 27.00, adjoe: 24.19, adjde: 30.44, rs: 21.38, sos: 31.31, momentum: 41.50, adjtempo: 41.56, luck: 39.00 },
  E8: { seed: 6.12, adjem: 27.50, elo: 22.62, adjoe: 22.50, adjde: 30.62, rs: 19.88, sos: 29.12, momentum: 40.75, adjtempo: 51.12, luck: 41.38 },
  FF: { seed: 7.25, adjem: 33.75, elo: 28.50, adjoe: 26.25, adjde: 37.75, rs: 28.00, sos: 38.00, momentum: 54.75, adjtempo: 49.50, luck: 44.75 },
};

function mean(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }
function stdev(arr) { const m = mean(arr); return Math.sqrt(mean(arr.map(x => (x - m) ** 2))); }
function combos(n, k) {
  const out = [];
  function rec(start, chosen) {
    if (chosen.length === k) { out.push(chosen.slice()); return; }
    for (let i = start; i < n; i++) { chosen.push(i); rec(i + 1, chosen); chosen.pop(); }
  }
  rec(0, []);
  return out;
}
function rankMap(teams, stat, higherBetter) {
  const finite = teams.filter(t => typeof t[stat] === 'number' && isFinite(t[stat]));
  const sorted = finite.slice().sort((a, b) => higherBetter ? b[stat] - a[stat] : a[stat] - b[stat]);
  const m = new Map();
  sorted.forEach((t, i) => m.set(t.name, i + 1));
  return m;
}
function cohortMeanFromMap(teams, m) {
  const vals = teams.map(t => m.get(t.name)).filter(v => v != null);
  return vals.length ? mean(vals) : null;
}

// The page's entire script is one `(function(){ "use strict"; ... })();` IIFE
// -- nothing inside it is reachable from page.evaluate(), which injects code
// into the page's global scope, outside that closure. Rather than depend on
// the separate, easily-stale research/test_harness_sim.html, this writes a
// scratch copy of the CURRENT docs/simulator.html with one purely-additive
// line inserted right before the IIFE's closing `})();`, exposing only the
// handful of internals this script needs. docs/simulator.html itself is
// never touched -- the patched copy is scratch, under the OS temp dir,
// rebuilt fresh from the real page every run.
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
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  await page.goto('file://' + path.resolve(harnessPath));
  await page.waitForSelector('#runBatchBtn');
  const modelBtn = `button[data-model="${MODEL}"]`;
  if (await page.locator(modelBtn).count() === 0) {
    throw new Error(`no button[data-model="${MODEL}"] on this page -- check the id against the page's model picker`);
  }
  await page.click(modelBtn);
  await page.check('#profileFilterToggle');

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => o.value));

  const realRank = {}, realZ = {};
  STAGES.forEach(s => { realRank[s] = {}; realZ[s] = {}; STATS.forEach(st => { realRank[s][st] = []; realZ[s][st] = []; }); });
  const realSeedCounts = {};
  [...REGION_STAGES, 'BRACKET'].forEach(s => { realSeedCounts[s] = {}; for (let sd = 1; sd <= 16; sd++) realSeedCounts[s][sd] = []; });
  const realAntiChalkPooled = [];
  const pairIdx = combos(NSTATS, 2), tripIdx = combos(NSTATS, 3);
  const realPairProduct = {}, realPairZDiff = {}, realTripleProduct = {};
  STAGES.forEach(s => { realPairProduct[s] = pairIdx.map(() => []); realPairZDiff[s] = pairIdx.map(() => []); realTripleProduct[s] = tripIdx.map(() => []); });
  const realPathCounts = {};
  STATS.forEach(st => { realPathCounts[st] = { bottom15: [], top15: [] }; });

  const bank = []; // { season, score, cohorts:{R32,S16,E8,FF,CHAMP,BRACKET,PATH: [{name,...16 stats}]} }
  const rankMapsBySeason = {}, zMapsBySeason = {};

  for (const yearVal of years) {
    await page.selectOption('#yearSelect', { value: yearVal });
    await page.click('#loadYearBtn');

    const { seasonData, trials } = await page.evaluate(({ N, STATS }) => {
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const season = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const field = season.regions.flatMap(r => r.teams);
      const pick = (t) => { const o = { name: t.name }; STATS.forEach(s => { o[s] = t[s]; }); return o; };

      const cohortsByStage = {
        R32: season.regions.flatMap(r => r.actual.round64_winners.map(n => field.find(t => t.name === n))),
        S16: season.regions.flatMap(r => r.actual.round32_winners.map(n => field.find(t => t.name === n))),
        E8: season.regions.flatMap(r => r.actual.sweet16_winners.map(n => field.find(t => t.name === n))),
        FF: season.regions.map(r => field.find(t => t.name === r.actual.elite8_winner)),
        CHAMP: [field.find(t => t.name === season.champion)],
      };
      cohortsByStage.BRACKET = [...cohortsByStage.R32, ...cohortsByStage.S16, ...cohortsByStage.E8, ...cohortsByStage.FF];
      const seedCounts = {};
      Object.keys(cohortsByStage).filter(s => s !== 'CHAMP').forEach(stage => {
        seedCounts[stage] = {};
        for (let sd = 1; sd <= 16; sd++) seedCounts[stage][sd] = cohortsByStage[stage].filter(t => t && t.seed === sd).length;
      });
      const antiChalkPooled = ['S16', 'E8', 'FF'].reduce((acc, stage) => acc + cohortsByStage[stage].filter(t => t && t.seed >= 10).length, 0);

      // Reconstruct the REAL champion's walked path of defeated opponents.
      // region.teams is in fixed bracket-slot order (confirmed via
      // POD_SLOT_GROUPS/POD_LABELS: [0,1,2,3]="1/16/8/9" etc.) -- R64 games
      // are (teams[2i],teams[2i+1]), and each subsequent round's games pair
      // up the PREVIOUS round's winners two at a time in the same order, so
      // the full game tree -- and every round's opponent for any winner --
      // is reconstructible from the winner-name lists alone.
      let realPath = [];
      const champRegionIdx = season.regions.findIndex(r => r.actual.elite8_winner === season.champion);
      if (champRegionIdx !== -1) {
        const r = season.regions[champRegionIdx];
        const byName = (n) => field.find(t => t.name === n);
        const rounds = [
          { pairs: r.teams.map(t => t.name), winners: r.actual.round64_winners },
          { pairs: r.actual.round64_winners, winners: r.actual.round32_winners },
          { pairs: r.actual.round32_winners, winners: r.actual.sweet16_winners },
          { pairs: r.actual.sweet16_winners, winners: [r.actual.elite8_winner] },
        ];
        let curChampName = season.champion;
        for (const rnd of rounds) {
          const wi = rnd.winners.indexOf(curChampName);
          if (wi === -1) { realPath = null; break; }
          const a = rnd.pairs[2 * wi], b = rnd.pairs[2 * wi + 1];
          const oppName = a === curChampName ? b : a;
          if (oppName) realPath.push(byName(oppName));
        }
        if (realPath) {
          const otherRegionIdx = champRegionIdx % 2 === 0 ? champRegionIdx + 1 : champRegionIdx - 1;
          const semiOppName = season.regions[otherRegionIdx] && season.regions[otherRegionIdx].actual.elite8_winner;
          if (semiOppName) realPath.push(byName(semiOppName));
          if (season.runner_up) realPath.push(byName(season.runner_up));
        }
      }

      const seasonOut = {
        cohortsByStage: Object.fromEntries(Object.entries(cohortsByStage).map(([k, v]) => [k, v.filter(Boolean).map(pick)])),
        field: field.map(pick), seedCounts, antiChalkPooled,
        realPath: realPath ? realPath.filter(Boolean).map(pick) : null,
      };

      const h = window.__sweepHarness;
      const probFn = h.currentProbFn();
      const trialsOut = [];
      for (let i = 0; i < N; i++) {
        const sim = h.simulateFilteredSim(probFn);
        const record = h.buildTrialRecord(0, sim.regionOut, sim.ffTeams, sim.sf1Winner, sim.sf2Winner, sim.champion, null, null, probFn);
        const score = h.computeTrialScore(record);
        if (!score) continue;
        const r32 = sim.regionOut.flatMap(r => r.round64.map(pick));
        const s16 = sim.regionOut.flatMap(r => r.round32.map(pick));
        const e8 = sim.regionOut.flatMap(r => r.sweet16.map(pick));
        const ff = sim.regionOut.map(r => pick(r.finalFourTeam));
        const champ = pick(sim.champion);

        // Walk the SIMULATED champion's own path the same way as the real
        // reconstruction above, using the game log this trial actually
        // produced (record.regions[ri].games / record.semis).
        let simPath = [];
        const champRegionIdx2 = sim.ffTeams.findIndex(t => t.name === sim.champion.name);
        if (champRegionIdx2 !== -1) {
          const gamesByRound = record.regions[champRegionIdx2];
          let ok = true;
          for (let r = 0; r < 4; r++) {
            const g = gamesByRound[r].find(gm => gm.winner.name === sim.champion.name);
            if (!g) { ok = false; break; }
            simPath.push(g.a.name === sim.champion.name ? g.b : g.a);
          }
          if (ok) {
            const semiIdx = champRegionIdx2 <= 1 ? 0 : 1;
            const semi = record.semis[semiIdx];
            if (semi && semi.winner.name === sim.champion.name) {
              simPath.push(semi.a.name === sim.champion.name ? semi.b : semi.a);
              const otherSemi = record.semis[semiIdx === 0 ? 1 : 0];
              if (otherSemi) simPath.push(otherSemi.winner);
            } else ok = false;
          }
          if (!ok) simPath = [];
        }

        trialsOut.push({
          score,
          cohorts: { R32: r32, S16: s16, E8: e8, FF: ff, CHAMP: [champ], BRACKET: [...r32, ...s16, ...e8, ...ff], PATH: simPath.filter(Boolean).map(pick) },
        });
      }
      return { seasonData: seasonOut, trials: trialsOut };
    }, { N: TRIALS_PER_SEASON, STATS });

    const fullField = seasonData.field;
    rankMapsBySeason[yearVal] = {};
    zMapsBySeason[yearVal] = {};
    STATS.forEach(stat => {
      const rk = rankMap(fullField, stat, HIGHER_IS_BETTER[stat]);
      rankMapsBySeason[yearVal][stat] = rk;
      const vals = fullField.filter(t => isFinite(t[stat])).map(t => t[stat]);
      const m = mean(vals), sd = stdev(vals) || 1e-9;
      const zOf = (v) => HIGHER_IS_BETTER[stat] ? (v - m) / sd : -(v - m) / sd;
      const zMap = new Map();
      fullField.forEach(t => { if (isFinite(t[stat])) zMap.set(t.name, zOf(t[stat])); });
      zMapsBySeason[yearVal][stat] = zMap;
      STAGES.forEach(stage => {
        const cohort = seasonData.cohortsByStage[stage];
        const rVal = cohortMeanFromMap(cohort, rk);
        if (rVal != null) realRank[stage][stat].push(rVal);
        const zvals = cohort.map(t => zMap.get(t.name)).filter(v => v != null);
        if (zvals.length) realZ[stage][stat].push(mean(zvals));
      });
    });
    [...REGION_STAGES, 'BRACKET'].forEach(stage => {
      for (let sd = 1; sd <= 16; sd++) realSeedCounts[stage][sd].push(seasonData.seedCounts[stage][sd]);
    });
    realAntiChalkPooled.push(seasonData.antiChalkPooled);

    STAGES.forEach(stage => {
      const cohort = seasonData.cohortsByStage[stage];
      pairIdx.forEach(([a, b], pi) => {
        const ra = rankMapsBySeason[yearVal][STATS[a]], rb = rankMapsBySeason[yearVal][STATS[b]];
        const za = zMapsBySeason[yearVal][STATS[a]], zb = zMapsBySeason[yearVal][STATS[b]];
        const prodVals = cohort.map(t => { const x = ra.get(t.name), y = rb.get(t.name); return (x != null && y != null) ? x * y : null; }).filter(v => v != null);
        if (prodVals.length) realPairProduct[stage][pi].push(mean(prodVals));
        const diffVals = cohort.map(t => { const x = za.get(t.name), y = zb.get(t.name); return (x != null && y != null) ? x - y : null; }).filter(v => v != null);
        if (diffVals.length) realPairZDiff[stage][pi].push(mean(diffVals));
      });
      tripIdx.forEach(([a, b, c], ti) => {
        const ra = rankMapsBySeason[yearVal][STATS[a]], rb = rankMapsBySeason[yearVal][STATS[b]], rc = rankMapsBySeason[yearVal][STATS[c]];
        const vals = cohort.map(t => { const x = ra.get(t.name), y = rb.get(t.name), z = rc.get(t.name); return (x != null && y != null && z != null) ? x * y * z : null; }).filter(v => v != null);
        if (vals.length) realTripleProduct[stage][ti].push(mean(vals));
      });
    });

    if (seasonData.realPath && seasonData.realPath.length) {
      STATS.forEach(stat => {
        const rk = rankMapsBySeason[yearVal][stat];
        let bottom15 = 0, top15 = 0;
        const n = fullField.filter(t => isFinite(t[stat])).length;
        seasonData.realPath.forEach(t => {
          const r = rk.get(t.name);
          if (r == null) return;
          if (r > n - 15) bottom15++;
          if (r <= 15) top15++;
        });
        realPathCounts[stat].bottom15.push(bottom15);
        realPathCounts[stat].top15.push(top15);
      });
    }

    trials.forEach(t => { t.season = yearVal; bank.push(t); });
    console.log(`season ${yearVal}: ${trials.length} trials banked`);
  }

  // ======================================= flat rank/z buffers (fast path)
  // Resolve every team's rank AND z-score for every stat ONCE here -- the
  // one-time cost this architecture is built around (see the file header).
  const bankSize = bank.length;
  const typedRank = {}, typedZ = {};
  STAGES.forEach(stage => {
    const size = STAGE_SIZES[stage];
    const rArr = new Float64Array(bankSize * size * NSTATS).fill(NaN);
    const zArr = new Float64Array(bankSize * size * NSTATS).fill(NaN);
    for (let t = 0; t < bankSize; t++) {
      const cohort = bank[t].cohorts[stage];
      const season = bank[t].season;
      const base = t * size * NSTATS;
      const n = Math.min(size, cohort.length);
      for (let i = 0; i < n; i++) {
        const teamName = cohort[i].name;
        for (let s = 0; s < NSTATS; s++) {
          const stat = STATS[s];
          const rv = rankMapsBySeason[season][stat].get(teamName);
          const zv = zMapsBySeason[season][stat].get(teamName);
          if (rv != null) rArr[base + i * NSTATS + s] = rv;
          if (zv != null) zArr[base + i * NSTATS + s] = zv;
        }
      }
    }
    typedRank[stage] = rArr;
    typedZ[stage] = zArr;
  });

  // ============================================== candidate generation
  const candidates = [];
  function addCandidate(c) { candidates.push(c); }

  STAGES.forEach(stage => {
    STATS.forEach((stat, si) => {
      [['rank', realRank], ['z', realZ]].forEach(([transform, pool]) => {
        const vals = pool[stage][stat];
        if (!vals.length) return;
        const ceilingCutoff = Math.max(...vals), floorCutoff = Math.min(...vals);
        const ceilCategory = transform === 'rank' ? 'pro-chalk' : 'anti-chalk';
        const floorCategory = transform === 'rank' ? 'anti-chalk' : 'pro-chalk';
        const shipped = !!(transform === 'rank' && REGION_STAGES.includes(stage) && SHIPPED_RANK_CEILING[stage] && SHIPPED_RANK_CEILING[stage][stat] != null);
        addCandidate({ kind: 'single', stage, stat, si, transform, direction: 'ceiling', category: ceilCategory, cutoff: ceilingCutoff, support: vals.length, alreadyShipped: shipped, shippedCutoff: shipped ? SHIPPED_RANK_CEILING[stage][stat] : null });
        addCandidate({ kind: 'single', stage, stat, si, transform, direction: 'floor', category: floorCategory, cutoff: floorCutoff, support: vals.length, alreadyShipped: false, shippedCutoff: null });
      });
    });
  });

  STAGES.forEach(stage => {
    pairIdx.forEach(([a, b], pi) => {
      const prodVals = realPairProduct[stage][pi];
      if (prodVals.length) {
        addCandidate({ kind: 'pair', op: 'product', stage, a, b, direction: 'ceiling', category: 'pro-chalk', cutoff: Math.max(...prodVals), support: prodVals.length, alreadyShipped: false, shippedCutoff: null });
        addCandidate({ kind: 'pair', op: 'product', stage, a, b, direction: 'floor', category: 'anti-chalk', cutoff: Math.min(...prodVals), support: prodVals.length, alreadyShipped: false, shippedCutoff: null });
      }
      const diffVals = realPairZDiff[stage][pi];
      if (diffVals.length) {
        addCandidate({ kind: 'pair', op: 'zdiff', stage, a, b, direction: 'ceiling', category: 'anti-chalk', cutoff: Math.max(...diffVals), support: diffVals.length, alreadyShipped: false, shippedCutoff: null });
        addCandidate({ kind: 'pair', op: 'zdiff', stage, a, b, direction: 'floor', category: 'pro-chalk', cutoff: Math.min(...diffVals), support: diffVals.length, alreadyShipped: false, shippedCutoff: null });
      }
    });
  });

  STAGES.forEach(stage => {
    tripIdx.forEach(([a, b, c], ti) => {
      const vals = realTripleProduct[stage][ti];
      if (!vals.length) return;
      addCandidate({ kind: 'triple', op: 'product', stage, a, b, c, direction: 'ceiling', category: 'pro-chalk', cutoff: Math.max(...vals), support: vals.length, alreadyShipped: false, shippedCutoff: null });
      addCandidate({ kind: 'triple', op: 'product', stage, a, b, c, direction: 'floor', category: 'anti-chalk', cutoff: Math.min(...vals), support: vals.length, alreadyShipped: false, shippedCutoff: null });
    });
  });

  [...REGION_STAGES, 'BRACKET'].forEach(stage => {
    for (let sd = 1; sd <= 16; sd++) {
      const counts = realSeedCounts[stage][sd];
      addCandidate({ kind: 'seedcount', stage, seed: sd, direction: 'floor', category: sd <= 4 ? 'pro-chalk' : 'anti-chalk', cutoff: Math.min(...counts), support: counts.length, alreadyShipped: false, shippedCutoff: null });
      addCandidate({ kind: 'seedcount', stage, seed: sd, direction: 'ceiling', category: sd <= 4 ? 'anti-chalk' : 'pro-chalk', cutoff: Math.max(...counts), support: counts.length, alreadyShipped: false, shippedCutoff: null });
    }
  });
  {
    const floorCutoff = Math.min(...realAntiChalkPooled);
    addCandidate({ kind: 'pooledAntiChalk', stage: 'S16+E8+FF pooled', direction: 'floor', category: 'anti-chalk', cutoff: floorCutoff, support: realAntiChalkPooled.length, alreadyShipped: false, shippedCutoff: null });
  }

  STATS.forEach((stat, si) => {
    const b15 = realPathCounts[stat].bottom15, t15 = realPathCounts[stat].top15;
    if (b15.length) addCandidate({ kind: 'path', band: 'bottom15', stat, si, direction: 'ceiling', category: 'other', cutoff: Math.max(...b15), support: b15.length, alreadyShipped: false, shippedCutoff: null });
    if (t15.length) addCandidate({ kind: 'path', band: 'top15', stat, si, direction: 'ceiling', category: 'other', cutoff: Math.max(...t15), support: t15.length, alreadyShipped: false, shippedCutoff: null });
  });

  console.log(`${candidates.length} candidates generated.`);

  // =================================================== score vs the MC bank
  const BASE = { correct: [0, 0, 0, 0, 0, 0], total: [0, 0, 0, 0, 0, 0] };
  bank.forEach(t => { for (let i = 0; i < 6; i++) { BASE.correct[i] += t.score.correct[i]; BASE.total[i] += t.score.total[i]; } });
  const ROUND_LABELS = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite 8', 'Final Four', 'Championship'];
  function acc(correct, total) { return total > 0 ? 100 * correct / total : null; }
  function overallAcc(c) { const tc = c.correct.reduce((a, b) => a + b, 0), tt = c.total.reduce((a, b) => a + b, 0); return tt > 0 ? 100 * tc / tt : null; }
  const baseRoundAcc = ROUND_LABELS.map((l, i) => acc(BASE.correct[i], BASE.total[i]));
  const baseOverall = overallAcc(BASE);
  // Per-trial correct/total, flattened for fast accumulation during scoring.
  const trialCorrect = new Float64Array(bankSize * 6), trialTotal = new Float64Array(bankSize * 6);
  for (let t = 0; t < bankSize; t++) { for (let r = 0; r < 6; r++) { trialCorrect[t * 6 + r] = bank[t].score.correct[r]; trialTotal[t * 6 + r] = bank[t].score.total[r]; } }

  function finishScoring(c, kept, filtCorrect, filtTotal) {
    c.nKeptOfBank = kept;
    c.bankSize = bankSize;
    c.incrementalRejectPct = bankSize ? 100 * (bankSize - kept) / bankSize : null;
    c.vacuous = kept === bankSize;
    c.roundAccDelta = kept > 0 ? ROUND_LABELS.map((l, i) => {
      const a = acc(filtCorrect[i], filtTotal[i]);
      return a != null && baseRoundAcc[i] != null ? +(a - baseRoundAcc[i]).toFixed(3) : null;
    }) : null;
    c.overallAccAfter = kept > 0 ? overallAcc({ correct: Array.from(filtCorrect), total: Array.from(filtTotal) }) : null;
    c.overallAccDelta = c.overallAccAfter != null && baseOverall != null ? +(c.overallAccAfter - baseOverall).toFixed(3) : null;
  }

  console.time('score single/pair/triple candidates (fast path)');
  candidates.forEach(c => {
    if (c.kind !== 'single' && c.kind !== 'pair' && c.kind !== 'triple') return;
    const size = STAGE_SIZES[c.stage], stride = size * NSTATS;
    const rArr = typedRank[c.stage], zArr = typedZ[c.stage];
    let kept = 0;
    const filtCorrect = new Float64Array(6), filtTotal = new Float64Array(6);
    for (let t = 0; t < bankSize; t++) {
      const base = t * stride;
      let sum = 0, cnt = 0;
      if (c.kind === 'single') {
        const arr = c.transform === 'rank' ? rArr : zArr;
        for (let i = 0; i < size; i++) { const v = arr[base + i * NSTATS + c.si]; if (!isNaN(v)) { sum += v; cnt++; } }
      } else if (c.kind === 'pair') {
        if (c.op === 'product') {
          for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b]; if (!isNaN(x) && !isNaN(y)) { sum += x * y; cnt++; } }
        } else {
          for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = zArr[o + c.a], y = zArr[o + c.b]; if (!isNaN(x) && !isNaN(y)) { sum += x - y; cnt++; } }
        }
      } else { // triple
        for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b], z = rArr[o + c.c]; if (!isNaN(x) && !isNaN(y) && !isNaN(z)) { sum += x * y * z; cnt++; } }
      }
      const m = cnt ? sum / cnt : null;
      const passes = m == null ? true : (c.direction === 'ceiling' ? m <= c.cutoff : m >= c.cutoff);
      if (passes) { kept++; const tb = t * 6; for (let r = 0; r < 6; r++) { filtCorrect[r] += trialCorrect[tb + r]; filtTotal[r] += trialTotal[tb + r]; } }
    }
    finishScoring(c, kept, filtCorrect, filtTotal);
  });
  console.timeEnd('score single/pair/triple candidates (fast path)');

  console.time('score seedcount/path/pooled candidates (object path)');
  candidates.forEach(c => {
    if (c.kind !== 'seedcount' && c.kind !== 'pooledAntiChalk' && c.kind !== 'path') return;
    let kept = 0;
    const filtCorrect = new Float64Array(6), filtTotal = new Float64Array(6);
    for (let t = 0; t < bankSize; t++) {
      const trial = bank[t];
      let passes;
      if (c.kind === 'seedcount') {
        const count = trial.cohorts[c.stage].filter(x => x.seed === c.seed).length;
        passes = c.direction === 'ceiling' ? count <= c.cutoff : count >= c.cutoff;
      } else if (c.kind === 'pooledAntiChalk') {
        const count = ['S16', 'E8', 'FF'].reduce((acc, st) => acc + trial.cohorts[st].filter(x => x.seed >= 10).length, 0);
        passes = count >= c.cutoff;
      } else { // path
        const pth = trial.cohorts.PATH;
        if (!pth.length) { passes = true; }
        else {
          const rk = rankMapsBySeason[trial.season][c.stat];
          const n = rk.size;
          let count = 0;
          pth.forEach(t2 => { const r = rk.get(t2.name); if (r == null) return; if (c.band === 'bottom15' && r > n - 15) count++; if (c.band === 'top15' && r <= 15) count++; });
          passes = count <= c.cutoff;
        }
      }
      if (passes) { kept++; const tb = t * 6; for (let r = 0; r < 6; r++) { filtCorrect[r] += trialCorrect[tb + r]; filtTotal[r] += trialTotal[tb + r]; } }
    }
    finishScoring(c, kept, filtCorrect, filtTotal);
  });
  console.timeEnd('score seedcount/path/pooled candidates (object path)');

  const results = {
    generatedAt: new Date().toISOString(),
    trialsPerSeason: TRIALS_PER_SEASON,
    bankSize,
    baseline: { roundAcc: baseRoundAcc, overall: baseOverall, correct: BASE.correct, total: BASE.total },
    candidateCount: candidates.length,
    candidates,
    consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 1));
  console.log(`Wrote ${OUT_JSON} (${candidates.length} candidates, bank of ${bankSize} trials)`);

  // =================================================================== PDF
  const scored = candidates.filter(c => c.roundAccDelta != null && !c.vacuous);
  scored.sort((a, b) => Math.abs(b.overallAccDelta || 0) - Math.abs(a.overallAccDelta || 0));
  const top = scored.slice(0, 600);

  const byCategory = {}, byKind = {};
  candidates.forEach(c => { byCategory[c.category] = (byCategory[c.category] || 0) + 1; byKind[c.kind] = (byKind[c.kind] || 0) + 1; });
  const nVacuous = candidates.filter(c => c.vacuous).length;
  const nShipped = candidates.filter(c => c.alreadyShipped).length;

  function candLabel(c) {
    if (c.kind === 'single') return `${esc(c.stage)} &middot; ${esc(c.stat)} (${esc(c.transform)})`;
    if (c.kind === 'pair') return `${esc(c.stage)} &middot; ${esc(STATS[c.a])}&times;${esc(STATS[c.b])} (${esc(c.op)})`;
    if (c.kind === 'triple') return `${esc(c.stage)} &middot; ${esc(STATS[c.a])}&times;${esc(STATS[c.b])}&times;${esc(STATS[c.c])}`;
    if (c.kind === 'seedcount') return `${esc(c.stage)} &middot; seed==${c.seed} count`;
    if (c.kind === 'pooledAntiChalk') return `${esc(c.stage)} &middot; seed&ge;10 count`;
    if (c.kind === 'path') return `Champion path &middot; ${esc(c.stat)} ${esc(c.band)}`;
    return esc(c.kind);
  }

  // "See the other candidates like Elo variants" -- quality_elo, clutch_elo,
  // and recent_quality_elo (the three Elo VARIANTS this dataset carries
  // alongside plain Elo) plus plain volatility are all in STATS/scored like
  // every other stat, but none of the 5 Phase-29 checks that shipped uses
  // any of them (they aren't wired into this page's live rank-map
  // infrastructure yet at any cohort level, so a candidate here isn't
  // actually enforceable without new plumbing first) -- easy to miss inside
  // one 600-row table dominated by already-wired stats. This pulls them into
  // their own ranked section so they're visible without hunting.
  const VARIANT_STATS = new Set(['quality_elo', 'clutch_elo', 'recent_quality_elo', 'volatility']);
  function usesVariantStat(c) {
    if (c.kind === 'single' || c.kind === 'path') return VARIANT_STATS.has(c.stat);
    if (c.kind === 'pair' || c.kind === 'triple') {
      return [c.a, c.b, c.c].some(i => i != null && VARIANT_STATS.has(STATS[i]));
    }
    return false;
  }
  const variantScored = scored.filter(usesVariantStat);
  const variantTop = variantScored.slice(0, 200);

  const summaryHtml = `
    <p class="section-note">Candidate universe: <strong>${candidates.length.toLocaleString()}</strong> -- singles
    (${(byKind.single || 0).toLocaleString()}), pairs (${(byKind.pair || 0).toLocaleString()}), triples
    (${(byKind.triple || 0).toLocaleString()}), single-seed-count floors/ceilings (${byKind.seedcount || 0}),
    the pooled double-digit-seed anti-chalk idea (${byKind.pooledAntiChalk || 0}), and champion-path opponent-count
    checks (${byKind.path || 0}) -- across 6 cohort levels (Round-of-32/Sweet-16/Elite-Eight/Final-Four-entry,
    Champion, and a pooled Bracket level spanning all four region stages at once). ${nShipped} candidates re-derive
    a cutoff this page already ships.</p>
    <table><tr><th>Category</th><th>Count</th></tr>
      ${Object.entries(byCategory).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.toLocaleString()}</td></tr>`).join('')}
    </table>
    <p class="section-note">${nVacuous.toLocaleString()} candidates are <strong>vacuous</strong> (reject 0% of the
    ${esc(MODEL_LABEL)}-model Monte Carlo bank even though they're true-by-construction against real seasons).</p>
    <p class="section-note">Baseline (current 397-check stack, ${esc(MODEL_LABEL)} model, ${bankSize.toLocaleString()} banked trials
    across ${TRIALS_PER_SEASON}/season &times; 23 seasons): ${ROUND_LABELS.map((l, i) => `${esc(l)} ${baseRoundAcc[i] != null ? baseRoundAcc[i].toFixed(2) : 'n/a'}%`).join(', ')},
    overall ${baseOverall != null ? baseOverall.toFixed(2) : 'n/a'}%.</p>
  `;

  const topRows = top.map(c => `<tr>
    <td>${candLabel(c)}</td><td>${esc(c.direction)}</td><td>${esc(c.category)}</td>
    <td>${c.cutoff.toFixed(3)}</td><td>${c.incrementalRejectPct.toFixed(2)}%</td>
    <td class="${(c.overallAccDelta || 0) >= 0 ? 'ok' : 'fail'}">${c.overallAccDelta != null ? (c.overallAccDelta >= 0 ? '+' : '') + c.overallAccDelta.toFixed(3) + 'pp' : 'n/a'}</td>
    <td>${c.alreadyShipped ? 'shipped' : 'new'}</td>
  </tr>`).join('');

  const variantRows = variantTop.map(c => `<tr>
    <td>${candLabel(c)}</td><td>${esc(c.direction)}</td><td>${esc(c.category)}</td>
    <td>${c.cutoff.toFixed(3)}</td><td>${c.incrementalRejectPct.toFixed(2)}%</td>
    <td class="${(c.overallAccDelta || 0) >= 0 ? 'ok' : 'fail'}">${c.overallAccDelta != null ? (c.overallAccDelta >= 0 ? '+' : '') + c.overallAccDelta.toFixed(3) + 'pp' : 'n/a'}</td>
    <td>${c.alreadyShipped ? 'shipped' : 'new'}</td>
  </tr>`).join('');
  const variantHtml = `
    <p class="section-note">${variantScored.length.toLocaleString()} non-vacuous candidates touch <code>quality_elo</code>,
    <code>clutch_elo</code>, <code>recent_quality_elo</code>, or plain <code>volatility</code> -- none of which any
    currently-shipped check (the 5 from this phase included) depends on, since none of the four is wired into this
    page's live rank-map infrastructure at any cohort level yet. Shipping any of these would need that plumbing built
    first, not just a cutoff picked from this table.</p>
  `;

  const methodologyHtml = `
    <p class="section-note">1. Six cohort levels: the original four region-pooled stages, Champion, a new pooled
    <strong>Bracket</strong> level (all four region stages combined, 60 teams -- the "bracket averages" ask), and a new
    <strong>Champion path</strong> level that walks the actual sequence of opponents a champion beat, round by round
    (the "pathway" ask) -- same shape as this page's own shipped champion-path checks, generalized to all 16 stats.</p>
    <p class="section-note">2. Pairs test two operations: RANK-PRODUCT (this page's own existing interaction-check
    shape) and Z-SCORE DIFFERENCE (the "difference" ask -- raw-value differences aren't unit-comparable across
    arbitrary stat pairs, e.g. AdjOE minus Elo, so this uses the same oriented z-scores the single-stat z-transform
    already relies on). Triples use rank-product only, matching this page's one existing shipped triple.</p>
    <p class="section-note">3. Performance: every team's rank and z-score for every stat is resolved into flat,
    numerically-indexed buffers once, right after the Monte Carlo bank is built; every single/pair/triple candidate
    then does pure array arithmetic, never a per-candidate name lookup -- see this script's own file header for the
    56-second-vs-6.5-minutes benchmark that this architecture is built around.</p>
    <p class="section-note">4. Round-by-round / overall accuracy impact remains a DISCARD-only approximation: the SAME
    bank of ${esc(MODEL_LABEL)}-model Monte Carlo trials (generated once, under the full current 397-check stack) is re-filtered
    per candidate and round accuracy recomputed on the surviving subset -- a rejected trial is dropped, not re-rolled
    to a fresh replacement the way a live "Run batch" with the check actually shipped would behave. Any candidate this
    report recommends shipping should get a live re-roll confirmation before it goes in.</p>
  `;

  await renderReportPdf({
    title: 'Exhaustive Check/Filter Sweep',
    subtitle: `${esc(MODEL_LABEL)} model &middot; ${bankSize.toLocaleString()} Monte Carlo trials across 23 real seasons &middot; generated ${new Date().toISOString()}`,
    bodyHtml: `
      <h2>Summary</h2>${summaryHtml}
      <h2>Top ${top.length} candidates by |overall accuracy impact| (non-vacuous)</h2>
      <table><tr><th>Candidate</th><th>Direction</th><th>Category</th><th>Cutoff</th><th>Incr. reject %</th><th>Overall &Delta;</th><th>Status</th></tr>
      ${topRows}</table>
      <h2>Top ${variantTop.length} Elo-variant / Volatility candidates (quality_elo, clutch_elo, recent_quality_elo, volatility)</h2>
      ${variantHtml}
      <table><tr><th>Candidate</th><th>Direction</th><th>Category</th><th>Cutoff</th><th>Incr. reject %</th><th>Overall &Delta;</th><th>Status</th></tr>
      ${variantRows}</table>
      <h2>Methodology &amp; scope</h2>${methodologyHtml}
    `,
    footer: `Full ${candidates.length.toLocaleString()}-candidate data: ${path.basename(OUT_JSON)} (uploaded alongside this PDF). Console errors during generation: ${consoleErrors.length}.`,
    outPath: OUT_PDF,
  });
  console.log(`Wrote ${OUT_PDF}`);

  await browser.close();
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
