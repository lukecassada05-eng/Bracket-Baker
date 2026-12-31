// Research sweep: a brand-new "zimbalance" check SHAPE -- mean/max of the
// ABSOLUTE z-score gap |z(statA) - z(statB)| across a cohort.
//
// Why this shape doesn't already exist: the page ships two related but
// different things today. (1) `imbalance` kind -- mean/max of the ABSOLUTE
// RANK gap |rank(a)-rank(b)|, hardcoded to candGroupRankMaps, restricted to
// a small set of genuinely-same-scale pairs (oe/de, the 5-member elo-rating
// family, the 3-member volatility family -- 14 pairs total, now fully
// combinatorially covered within those families). (2) `pair`/op=`zdiff` --
// mean of the SIGNED z-score difference (statA minus statB), swept broadly
// (118 of 136 possible pairs across the whole 17-stat universe, since
// z-scoring normalizes scale so cross-family pairs are fair game there) but
// NEVER as an absolute value and NEVER as a max. A SIGNED mean cancels
// opposite-direction imbalance (a team +2 SD offense-heavy and a team -2 SD
// offense-heavy both average toward zero), and a mean-only aggregate lets
// one extremely lopsided team in a cohort get smoothed away. This sweep
// builds the missing combination -- abs(z-diff), mean AND max -- across the
// full 136-pair stat universe, 6 stages, ceiling direction only (an
// "imbalance" check caps how imbalanced a cohort can be; it was never
// shipped as a floor anywhere on this page, and "must be at least this
// imbalanced" isn't a coherent chalk/anti-chalk idea the way a cap is).
//
// Explicit user request: "yea test it further and make sure its not
// redundant or vacuous" -- following "is there any new imbalance checks
// that would help?", after being shown this exact gap analysis (what
// `imbalance` and `zdiff` each cover, and what neither does).
//
// Pipeline, matching every prior research wave on this page:
//  1. True-by-construction cutoff = worst (max) real value across all 24
//     real seasons (2002-2026, 2020 excluded) for each (pair, stage, mode).
//  2. Genuinely-blind 24-fold leave-one-out: refit the cutoff from the other
//     23 seasons, check whether the held-out season's own real value would
//     have passed. 0/24 failures = robust, exactly 1/24 = fragile, >1/24 =
//     unsafe (excluded, never shipped as-is).
//  3. Non-vacuous test against a real Golden-model Monte Carlo bank (600
//     trials/season x 24 seasons = 14,400, full current 404-check OLD stack
//     + profile/structural filter active, matching every prior wave's
//     convention) -- a candidate that rejects 0% of an already-passing bank
//     is true but useless.
//  4. Redundancy: for every non-vacuous candidate whose (pair, stage) also
//     has an existing shipped `imbalance` (rank) and/or `zdiff` (signed
//     z-mean) check, measure what fraction of the trials THIS candidate
//     rejects are ALSO rejected by that existing check -- high overlap means
//     this is mostly re-detecting the same trials a different way, not
//     adding real incremental coverage.
//
// Usage: node ci/imbalance_zscore_research.mjs [trialsPerSeason] [outJson] [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIALS_PER_SEASON = parseInt(process.argv[2] || '600', 10);
const OUT_JSON = process.argv[3] || path.join(__dirname, '..', 'imbalance_zscore_research_results.json');
const PAGE_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo', 'natrank'];
const NSTATS = STATS.length;
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true,
  natrank: false,
};
const REGION_STAGES = ['R32', 'S16', 'E8', 'FF'];
const STAGES = [...REGION_STAGES, 'CHAMP', 'BRACKET'];
const STAGE_SIZES = { R32: 32, S16: 16, E8: 8, FF: 4, CHAMP: 1, BRACKET: 60 };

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
const pairIdx = combos(NSTATS, 2); // 136 pairs

const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';
function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count}`);
  const inject = `\n  window.__imbHarness = { currentProbFn, simulateFilteredSim, buildTrialRecord, computeTrialScore };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `imbalance_zscore_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  await page.goto('file://' + path.resolve(harnessPath));
  await page.waitForSelector('#runBatchBtn');
  await page.click('button[data-model="golden"]');
  await page.click('button[data-stack="old"]');
  await page.check('#profileFilterToggle');

  // Pull the LIVE candidate-groups-data straight from the page, so the
  // "already shipped" comparison set can never go stale relative to what
  // docs/simulator.html actually ships right now.
  const existing = await page.evaluate(() => {
    const data = JSON.parse(document.getElementById('candidate-groups-data').textContent).groups;
    const all = [...data.positive, ...data.negative, ...data.neutral_shaky];
    return all.filter(c => (c.kind === 'imbalance') || (c.kind === 'pair' && c.op === 'zdiff'))
      .map(c => ({ kind: c.kind, stage: c.stage, a: c.a, b: c.b, mode: c.mode, direction: c.direction, cutoff: c.cutoff }));
  });
  const existingImbalance = existing.filter(c => c.kind === 'imbalance');
  const existingZdiff = existing.filter(c => c.kind === 'pair');
  console.log(`Existing shipped: ${existingImbalance.length} rank-imbalance checks, ${existingZdiff.length} signed-zdiff checks.`);

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => o.value));

  // realAbsZDiff[stage][pairIndex] = { mean: [24 values], max: [24 values] }
  const realAbsZDiff = {};
  STAGES.forEach(s => { realAbsZDiff[s] = pairIdx.map(() => ({ mean: [], max: [] })); });
  // realSignedZDiff mirrors it, needed only for redundancy comparison against existing shipped zdiff checks
  const realSignedZDiffMean = {};
  STAGES.forEach(s => { realSignedZDiffMean[s] = pairIdx.map(() => []); });
  // realRankAbsDiff mirrors it too, needed only for redundancy comparison against existing shipped imbalance checks
  const realRankAbsDiff = {};
  STAGES.forEach(s => { realRankAbsDiff[s] = pairIdx.map(() => ({ mean: [], max: [] })); });

  const bank = [];
  const zMapsBySeason = {}, rankMapsBySeason = {};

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
      const seasonOut = {
        cohortsByStage: Object.fromEntries(Object.entries(cohortsByStage).map(([k, v]) => [k, v.filter(Boolean).map(pick)])),
        field: field.map(pick),
      };

      const h = window.__imbHarness;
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
        trialsOut.push({
          score,
          cohorts: { R32: r32, S16: s16, E8: e8, FF: ff, CHAMP: [champ], BRACKET: [...r32, ...s16, ...e8, ...ff] },
        });
      }
      return { seasonData: seasonOut, trials: trialsOut };
    }, { N: TRIALS_PER_SEASON, STATS });

    const fullField = seasonData.field;
    zMapsBySeason[yearVal] = {};
    rankMapsBySeason[yearVal] = {};
    STATS.forEach(stat => {
      const vals = fullField.filter(t => isFinite(t[stat])).map(t => t[stat]);
      const m = mean(vals), sd = stdev(vals) || 1e-9;
      const higherBetter = HIGHER_IS_BETTER[stat];
      const zOf = (v) => higherBetter ? (v - m) / sd : -(v - m) / sd;
      const zMap = new Map();
      fullField.forEach(t => { if (isFinite(t[stat])) zMap.set(t.name, zOf(t[stat])); });
      zMapsBySeason[yearVal][stat] = zMap;

      const finite = fullField.filter(t => isFinite(t[stat]));
      const sorted = finite.slice().sort((a, b) => higherBetter ? b[stat] - a[stat] : a[stat] - b[stat]);
      const rMap = new Map();
      sorted.forEach((t, i) => rMap.set(t.name, i + 1));
      rankMapsBySeason[yearVal][stat] = rMap;
    });

    STAGES.forEach(stage => {
      const cohort = seasonData.cohortsByStage[stage];
      pairIdx.forEach(([a, b], pi) => {
        const za = zMapsBySeason[yearVal][STATS[a]], zb = zMapsBySeason[yearVal][STATS[b]];
        const ra = rankMapsBySeason[yearVal][STATS[a]], rb = rankMapsBySeason[yearVal][STATS[b]];
        const zAbsVals = [], zSignedVals = [], rAbsVals = [];
        cohort.forEach(t => {
          const x = za.get(t.name), y = zb.get(t.name);
          if (x != null && y != null) { zAbsVals.push(Math.abs(x - y)); zSignedVals.push(x - y); }
          const rx = ra.get(t.name), ry = rb.get(t.name);
          if (rx != null && ry != null) rAbsVals.push(Math.abs(rx - ry));
        });
        if (zAbsVals.length) {
          realAbsZDiff[stage][pi].mean.push(mean(zAbsVals));
          realAbsZDiff[stage][pi].max.push(Math.max(...zAbsVals));
          realSignedZDiffMean[stage][pi].push(mean(zSignedVals));
        }
        if (rAbsVals.length) {
          realRankAbsDiff[stage][pi].mean.push(mean(rAbsVals));
          realRankAbsDiff[stage][pi].max.push(Math.max(...rAbsVals));
        }
      });
    });

    trials.forEach(t => { t.season = yearVal; bank.push(t); });
    console.log(`season ${yearVal}: ${trials.length} trials banked`);
  }

  // =========================================== flat z/rank buffers (fast path)
  const bankSize = bank.length;
  const typedZ = {}, typedRank = {};
  STAGES.forEach(stage => {
    const size = STAGE_SIZES[stage];
    const zArr = new Float64Array(bankSize * size * NSTATS).fill(NaN);
    const rArr = new Float64Array(bankSize * size * NSTATS).fill(NaN);
    for (let t = 0; t < bankSize; t++) {
      const cohort = bank[t].cohorts[stage];
      const season = bank[t].season;
      const base = t * size * NSTATS;
      const n = Math.min(size, cohort.length);
      for (let i = 0; i < n; i++) {
        const teamName = cohort[i].name;
        for (let s = 0; s < NSTATS; s++) {
          const stat = STATS[s];
          const zv = zMapsBySeason[season][stat].get(teamName);
          const rv = rankMapsBySeason[season][stat].get(teamName);
          if (zv != null) zArr[base + i * NSTATS + s] = zv;
          if (rv != null) rArr[base + i * NSTATS + s] = rv;
        }
      }
    }
    typedZ[stage] = zArr;
    typedRank[stage] = rArr;
  });

  // ===================================================== candidate generation
  const candidates = [];
  STAGES.forEach(stage => {
    pairIdx.forEach(([a, b], pi) => {
      const meanVals = realAbsZDiff[stage][pi].mean, maxVals = realAbsZDiff[stage][pi].max;
      if (!meanVals.length) return;
      // CHAMP cohort size is 1 -- mean==max trivially, dedup to one entry (mean), same convention as every prior wave.
      const modes = stage === 'CHAMP' ? ['mean'] : ['mean', 'max'];
      modes.forEach(mode => {
        const vals = mode === 'mean' ? meanVals : maxVals;
        candidates.push({
          kind: 'zimbalance', stage, a, b, mode, direction: 'ceiling',
          cutoff: Math.max(...vals), support: vals.length, pairIdx: pi,
        });
      });
    });
  });
  console.log(`${candidates.length} zimbalance candidates generated (${pairIdx.length} pairs x ${STAGES.length} stages, CHAMP deduped).`);

  // ============================================================ blind 24-LOO
  candidates.forEach(c => {
    const vals = c.mode === 'mean' ? realAbsZDiff[c.stage][c.pairIdx].mean : realAbsZDiff[c.stage][c.pairIdx].max;
    let failures = 0;
    const failingSeasons = [];
    vals.forEach((v, i) => {
      const others = vals.filter((_, j) => j !== i);
      const cutoffExcl = Math.max(...others);
      if (v > cutoffExcl) { failures++; failingSeasons.push(years[i]); }
    });
    c.blindLooFailures = failures;
    c.blindLooFailingSeasons = failingSeasons;
    c.safety = failures === 0 ? 'robust' : (failures === 1 ? 'fragile' : 'unsafe');
  });

  // =================================================== score vs the MC bank
  const BASE = { correct: [0, 0, 0, 0, 0, 0], total: [0, 0, 0, 0, 0, 0] };
  bank.forEach(t => { for (let i = 0; i < 6; i++) { BASE.correct[i] += t.score.correct[i]; BASE.total[i] += t.score.total[i]; } });
  function acc(correct, total) { return total > 0 ? 100 * correct / total : null; }
  function overallAcc(c) { const tc = c.correct.reduce((a, b) => a + b, 0), tt = c.total.reduce((a, b) => a + b, 0); return tt > 0 ? 100 * tc / tt : null; }
  const baseOverall = overallAcc(BASE);
  const trialCorrect = new Float64Array(bankSize * 6), trialTotal = new Float64Array(bankSize * 6);
  for (let t = 0; t < bankSize; t++) { for (let r = 0; r < 6; r++) { trialCorrect[t * 6 + r] = bank[t].score.correct[r]; trialTotal[t * 6 + r] = bank[t].score.total[r]; } }

  // Also track, per candidate, the set of REJECTED trial indices (for redundancy overlap below).
  console.time('score zimbalance candidates');
  candidates.forEach(c => {
    const size = STAGE_SIZES[c.stage], stride = size * NSTATS;
    const zArr = typedZ[c.stage];
    let kept = 0;
    const filtCorrect = new Float64Array(6), filtTotal = new Float64Array(6);
    const rejected = [];
    for (let t = 0; t < bankSize; t++) {
      const base = t * stride;
      const vals = [];
      for (let i = 0; i < size; i++) {
        const o = base + i * NSTATS;
        const x = zArr[o + c.a], y = zArr[o + c.b];
        if (!isNaN(x) && !isNaN(y)) vals.push(Math.abs(x - y));
      }
      let m = null;
      if (vals.length) m = c.mode === 'max' ? Math.max(...vals) : mean(vals);
      const passes = m == null ? true : (m <= c.cutoff);
      if (passes) { kept++; const tb = t * 6; for (let r = 0; r < 6; r++) { filtCorrect[r] += trialCorrect[tb + r]; filtTotal[r] += trialTotal[tb + r]; } }
      else rejected.push(t);
    }
    c.nKeptOfBank = kept;
    c.bankSize = bankSize;
    c.incrementalRejectPct = bankSize ? 100 * (bankSize - kept) / bankSize : null;
    c.vacuous = kept === bankSize;
    c.overallAccAfter = kept > 0 ? overallAcc({ correct: Array.from(filtCorrect), total: Array.from(filtTotal) }) : null;
    c.overallAccDelta = c.overallAccAfter != null && baseOverall != null ? +(c.overallAccAfter - baseOverall).toFixed(3) : null;
    c._rejectedTrials = rejected; // stripped before writing JSON
  });
  console.timeEnd('score zimbalance candidates');

  // ==================================================================== redundancy
  // For every non-vacuous candidate, find existing shipped checks on the SAME
  // (stage, pair) and measure what fraction of THIS candidate's rejections
  // they already cover.
  function evalExistingImbalanceReject(ec, t) {
    const size = STAGE_SIZES[ec.stage], stride = size * NSTATS;
    const rArr = typedRank[ec.stage];
    const base = t * stride;
    const vals = [];
    for (let i = 0; i < size; i++) {
      const o = base + i * NSTATS;
      const x = rArr[o + ec.a], y = rArr[o + ec.b];
      if (!isNaN(x) && !isNaN(y)) vals.push(Math.abs(x - y));
    }
    if (!vals.length) return false; // vacuous-pass convention
    const m = ec.mode === 'max' ? Math.max(...vals) : mean(vals);
    return ec.direction === 'ceiling' ? !(m <= ec.cutoff) : !(m >= ec.cutoff); // true = rejected
  }
  function evalExistingZdiffReject(ec, t) {
    const size = STAGE_SIZES[ec.stage], stride = size * NSTATS;
    const zArr = typedZ[ec.stage];
    const base = t * stride;
    let sum = 0, cnt = 0;
    for (let i = 0; i < size; i++) {
      const o = base + i * NSTATS;
      const x = zArr[o + ec.a], y = zArr[o + ec.b];
      if (!isNaN(x) && !isNaN(y)) { sum += x - y; cnt++; }
    }
    if (!cnt) return false;
    const m = sum / cnt;
    return ec.direction === 'ceiling' ? !(m <= ec.cutoff) : !(m >= ec.cutoff);
  }

  console.time('redundancy check');
  candidates.forEach(c => {
    if (c.vacuous) { c.redundancy = null; return; }
    const pairA = STATS[c.a], pairB = STATS[c.b];
    const matchingImbalance = existingImbalance.filter(ec => ec.stage === c.stage &&
      ((STATS[ec.a] === pairA && STATS[ec.b] === pairB) || (STATS[ec.a] === pairB && STATS[ec.b] === pairA)));
    const matchingZdiff = existingZdiff.filter(ec => ec.stage === c.stage &&
      ((STATS[ec.a] === pairA && STATS[ec.b] === pairB) || (STATS[ec.a] === pairB && STATS[ec.b] === pairA)));
    const rejectedSet = c._rejectedTrials;
    const results = [];
    [...matchingImbalance.map(ec => ({ ec, type: 'imbalance' })), ...matchingZdiff.map(ec => ({ ec, type: 'zdiff' }))].forEach(({ ec, type }) => {
      let alsoRejected = 0;
      for (const t of rejectedSet) {
        const r = type === 'imbalance' ? evalExistingImbalanceReject(ec, t) : evalExistingZdiffReject(ec, t);
        if (r) alsoRejected++;
      }
      results.push({ type, mode: ec.mode, direction: ec.direction, cutoff: ec.cutoff, overlapPct: rejectedSet.length ? +(100 * alsoRejected / rejectedSet.length).toFixed(1) : null });
    });
    c.redundancy = results.length ? results : null; // null/empty = no existing check on this exact (stage,pair) at all -- fully novel coverage
  });
  console.timeEnd('redundancy check');

  candidates.forEach(c => { delete c._rejectedTrials; });

  const nonVacuous = candidates.filter(c => !c.vacuous);
  const robust = nonVacuous.filter(c => c.safety === 'robust');
  const fragile = nonVacuous.filter(c => c.safety === 'fragile');
  const unsafe = nonVacuous.filter(c => c.safety === 'unsafe');
  const noExistingCheck = nonVacuous.filter(c => !c.redundancy || c.redundancy.length === 0);
  const highOverlap = nonVacuous.filter(c => c.redundancy && c.redundancy.length && c.redundancy.every(r => r.overlapPct != null && r.overlapPct >= 90));
  const lowOverlap = nonVacuous.filter(c => c.redundancy && c.redundancy.length && c.redundancy.some(r => r.overlapPct != null && r.overlapPct < 90));

  console.log(`\n=== SUMMARY ===`);
  console.log(`Total candidates: ${candidates.length}`);
  console.log(`Non-vacuous: ${nonVacuous.length} (${candidates.length - nonVacuous.length} vacuous)`);
  console.log(`  robust: ${robust.length}, fragile: ${fragile.length}, unsafe (excluded if shipping): ${unsafe.length}`);
  console.log(`  no existing check on this (stage,pair) at all -- fully novel coverage: ${noExistingCheck.length}`);
  console.log(`  existing check(s) present, overlap >=90% on ALL of them (likely redundant): ${highOverlap.length}`);
  console.log(`  existing check(s) present, overlap <90% on at least one (adds real coverage): ${lowOverlap.length}`);
  console.log(`Console errors during generation: ${consoleErrors.length}`);

  const results = {
    generatedAt: new Date().toISOString(),
    trialsPerSeason: TRIALS_PER_SEASON,
    bankSize,
    baseOverall,
    years,
    existingImbalanceCount: existingImbalance.length,
    existingZdiffCount: existingZdiff.length,
    candidateCount: candidates.length,
    nonVacuousCount: nonVacuous.length,
    robustCount: robust.length,
    fragileCount: fragile.length,
    unsafeCount: unsafe.length,
    noExistingCheckCount: noExistingCheck.length,
    highOverlapCount: highOverlap.length,
    lowOverlapCount: lowOverlap.length,
    candidates,
    consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 1));
  console.log(`\nWrote ${OUT_JSON}`);

  await browser.close();
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
