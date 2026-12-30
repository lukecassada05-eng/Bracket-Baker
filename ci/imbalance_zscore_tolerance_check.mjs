// "Are these tolerance ready?" -- genuinely-blind 24-fold re-fit check for
// adding the zimbalance research candidates (ci/imbalance_zscore_research.mjs)
// into old_pos_neutral's and old_all's existing CANDGROUP_SAFETY_REGRESSIONS
// pools, mirroring ci/stack_dependence_analysis.mjs's PART C methodology
// exactly (same OLS-on-z-scored-seed-gap-feature method, same k per stack).
//
// Also fixes a real, independently-discovered gap along the way: the live
// engine's own window.__probeCheckValues() hook (used by
// ci/compute_check_fragility.mjs AND by ci/stack_dependence_analysis.mjs's
// own candValue() dispatcher, which is what builds perSeason[s].candRaw) has
// never been updated since Phase fifty-eight added 7 new check kinds
// (maxrank/range/spread/median/residual/crossdelta/imbalance) -- it only
// understands single/pair/triple/seedcount/pooledAntiChalk. Any candidate of
// one of those 7 newer kinds silently returns a raw value of `null`, which
// candFailsBareLoyo then treats as "never fails" -- i.e. every imbalance-kind
// check (53 of them fragile) and the other 6 new kinds' fragile members (14
// more) were being silently excluded from the pooled fragile-fail tally that
// CANDGROUP_SAFETY_REGRESSIONS's own blind validation is built from. This
// script implements the COMPLETE dispatcher (every kind, mirroring
// candGroupCandidatePasses's exact formulas) directly in Node rather than
// routing through the stale hook, so the "existing tally" below is the real,
// corrected one -- not the one every PART-C-style analysis has silently been
// using up to now. Nothing in docs/simulator.html's LIVE pass/fail
// enforcement was ever wrong (candGroupCandidatePasses itself handles all
// 12 kinds correctly) -- this gap only ever affected the OFFLINE probing/
// analysis tooling.
//
// Usage: node ci/imbalance_zscore_tolerance_check.mjs <imbalanceResultsJson> <topNForWave> [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMBALANCE_JSON = process.argv[2] || path.join(__dirname, '..', 'imbalance_zscore_research_results.json');
const TOP_N_WAVE = parseInt(process.argv[3] || '90', 10);
const PAGE_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo', 'natrank'];
const NSTATS = STATS.length;
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true, natrank: false,
};
const REGION_STAGES = ['R32', 'S16', 'E8', 'FF'];
const STAGES = [...REGION_STAGES, 'CHAMP', 'BRACKET'];

function mean(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function stdev(a) { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))) || 1e-9; }
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function solveLinear(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) throw new Error('singular matrix in OLS fit');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
function fitOLS(X, y) {
  const n = X[0].length;
  const AtA = Array.from({ length: n }, () => new Array(n).fill(0));
  const Atb = new Array(n).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let j = 0; j < n; j++) {
      Atb[j] += X[i][j] * y[i];
      for (let k = 0; k < n; k++) AtA[j][k] += X[i][j] * X[i][k];
    }
  }
  return solveLinear(AtA, Atb);
}

const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';
function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count}`);
  const inject = `\n  window.__tolHarness = { CANDGROUP_SAFETY_REGRESSIONS };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `imbalance_tolerance_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

// Average stat gap between two seed lines across whichever regions have
// both seeds present -- exact port of docs/simulator.html's
// candGroupSeedPairGap, oriented so positive always means "the lower/
// favored seed is dominant as expected."
function seedPairGap(field, seedA, seedB, stat) {
  const higherBetter = HIGHER_IS_BETTER[stat];
  const byRegion = new Map();
  for (const t of field) {
    if (t.region == null || !isFinite(t[stat])) continue;
    if (t.seed !== seedA && t.seed !== seedB) continue;
    if (!byRegion.has(t.region)) byRegion.set(t.region, {});
    byRegion.get(t.region)[t.seed === seedA ? 'a' : 'b'] = t[stat];
  }
  let sum = 0, cnt = 0;
  for (const { a, b } of byRegion.values()) {
    if (a == null || b == null) continue;
    sum += higherBetter ? (a - b) : (b - a);
    cnt++;
  }
  return cnt ? sum / cnt : null;
}

// COMPLETE candValue dispatcher -- every kind this page ships, mirroring
// candGroupCandidatePasses's exact formulas (see docs/simulator.html), but
// returning the raw scalar instead of a pass/fail comparison, and operating
// on a REAL historical season's own cohorts/maps rather than a live trial.
function candValue(c, cohorts, rankMaps, zMaps, seedCurves) {
  if (c.kind === 'single' || c.kind === 'pair' || c.kind === 'triple') {
    const cohort = cohorts[c.stage];
    if (!cohort) return null;
    let sum = 0, cnt = 0;
    if (c.kind === 'single') {
      const map = c.transform === 'rank' ? rankMaps[STATS[c.si]] : zMaps[STATS[c.si]];
      for (const t of cohort) { const v = map.get(t.name); if (v != null) { sum += v; cnt++; } }
    } else if (c.kind === 'pair') {
      const mapA = (c.op === 'product' ? rankMaps : zMaps)[STATS[c.a]];
      const mapB = (c.op === 'product' ? rankMaps : zMaps)[STATS[c.b]];
      for (const t of cohort) { const x = mapA.get(t.name), y = mapB.get(t.name); if (x != null && y != null) { sum += c.op === 'product' ? x * y : x - y; cnt++; } }
    } else {
      const mapA = rankMaps[STATS[c.a]], mapB = rankMaps[STATS[c.b]], mapC = rankMaps[STATS[c.c]];
      for (const t of cohort) { const x = mapA.get(t.name), y = mapB.get(t.name), z = mapC.get(t.name); if (x != null && y != null && z != null) { sum += x * y * z; cnt++; } }
    }
    return cnt ? sum / cnt : null;
  }
  if (c.kind === 'seedcount') {
    const cohort = cohorts[c.stage];
    if (!cohort) return null;
    let count = 0;
    for (const t of cohort) if (t.seed === c.seed) count++;
    return count;
  }
  if (c.kind === 'pooledAntiChalk') {
    let count = 0;
    for (const stage of ['S16', 'E8', 'FF']) for (const t of (cohorts[stage] || [])) if (t.seed >= 10) count++;
    return count;
  }
  if (c.kind === 'maxrank' || c.kind === 'range' || c.kind === 'spread' || c.kind === 'median') {
    const cohort = cohorts[c.stage];
    if (!cohort) return null;
    const map = c.transform === 'rank' ? rankMaps[STATS[c.si]] : zMaps[STATS[c.si]];
    const ranks = [];
    for (const t of cohort) { const v = map.get(t.name); if (v != null) ranks.push(v); }
    if (ranks.length < (c.kind === 'maxrank' ? 1 : 2)) return null;
    if (c.kind === 'maxrank') return Math.max(...ranks);
    if (c.kind === 'range') return Math.max(...ranks) - Math.min(...ranks);
    if (c.kind === 'spread') { const m = mean(ranks); return Math.sqrt(mean(ranks.map(r => (r - m) ** 2))); }
    const sorted = ranks.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  if (c.kind === 'count') {
    const cohort = cohorts[c.stage];
    if (!cohort) return null;
    const map = rankMaps[STATS[c.si]];
    let count = 0;
    for (const t of cohort) { const v = map.get(t.name); if (v != null && v <= c.rankCutoff) count++; }
    return count;
  }
  if (c.kind === 'residual') {
    const cohort = cohorts[c.stage];
    if (!cohort) return null;
    const map = rankMaps[STATS[c.si]];
    const curve = seedCurves[STATS[c.si]];
    let maxResid = -Infinity;
    for (const t of cohort) {
      const v = map.get(t.name), exp = curve.get(t.seed);
      if (v == null || exp == null) continue;
      maxResid = Math.max(maxResid, v - exp);
    }
    return maxResid === -Infinity ? null : maxResid;
  }
  if (c.kind === 'crossdelta') {
    const cohortA = cohorts[c.stageA], cohortB = cohorts[c.stageB];
    if (!cohortA || !cohortB) return null;
    const map = rankMaps[STATS[c.si]];
    const stdOf = (cohort) => {
      const ranks = [];
      for (const t of cohort) { const v = map.get(t.name); if (v != null) ranks.push(v); }
      if (ranks.length < 2) return null;
      const m = mean(ranks);
      return Math.sqrt(mean(ranks.map(r => (r - m) ** 2)));
    };
    const stdA = stdOf(cohortA), stdB = stdOf(cohortB);
    return (stdA == null || stdB == null) ? null : stdB - stdA;
  }
  if (c.kind === 'imbalance') {
    const cohort = cohorts[c.stage];
    if (!cohort) return null;
    const mapA = rankMaps[STATS[c.a]], mapB = rankMaps[STATS[c.b]];
    const vals = [];
    for (const t of cohort) { const x = mapA.get(t.name), y = mapB.get(t.name); if (x != null && y != null) vals.push(Math.abs(x - y)); }
    if (!vals.length) return null;
    return c.mode === 'max' ? Math.max(...vals) : mean(vals);
  }
  return null; // 'path' -- no raw-value equivalent, matches the live hook's own documented scope
}
function failsBareLoyo(c, valsBySeason, years) {
  const heldOut = {};
  years.forEach((y, i) => {
    const train = years.filter((_, j) => j !== i).map(yy => valsBySeason[yy]).filter(v => v != null);
    const heldVal = valsBySeason[y];
    if (heldVal == null || !train.length) { heldOut[y] = false; return; }
    const cutoffBare = c.direction === 'ceiling' ? Math.max(...train) : Math.min(...train);
    heldOut[y] = c.direction === 'ceiling' ? heldVal > cutoffBare : heldVal < cutoffBare;
  });
  return heldOut;
}

// Same grid ci/stack_dependence_analysis.mjs already searches for OLD's own
// regression -- reused here as a fallback feature search whenever the
// currently-shipped feature(s) for old_pos_neutral/old_all stop covering an
// expanded response, same "re-fit from scratch" convention every prior wave
// (Phase fifty-eight through sixty) already followed.
const FEATURE_GRID = [
  { seedA: 1, seedB: 4, stat: 'adjem' }, { seedA: 1, seedB: 4, stat: 'elo' }, { seedA: 1, seedB: 4, stat: 'natrank' },
  { seedA: 1, seedB: 5, stat: 'adjem' }, { seedA: 1, seedB: 5, stat: 'natrank' }, { seedA: 1, seedB: 5, stat: 'sos' },
  { seedA: 4, seedB: 13, stat: 'adjde' }, { seedA: 4, seedB: 13, stat: 'adjem' },
  { seedA: 1, seedB: 16, stat: 'adjem' }, { seedA: 1, seedB: 16, stat: 'elo' },
  { seedA: 2, seedB: 15, stat: 'adjem' }, { seedA: 3, seedB: 14, stat: 'adjem' },
  { seedA: 1, seedB: 8, stat: 'adjem' }, { seedA: 1, seedB: 8, stat: 'sos' },
  { seedA: 1, seedB: 4, stat: 'sos' }, { seedA: 1, seedB: 4, stat: 'rs' },
  { seedA: 1, seedB: 4, stat: 'momentum' }, { seedA: 1, seedB: 4, stat: 'luck' },
  { seedA: 1, seedB: 4, stat: 'adjoe' }, { seedA: 1, seedB: 4, stat: 'adjde' }, { seedA: 1, seedB: 4, stat: 'adjtempo' },
  { seedA: 1, seedB: 4, stat: 'volatility' }, { seedA: 1, seedB: 4, stat: 'quality_elo' },
  { seedA: 2, seedB: 15, stat: 'elo' }, { seedA: 2, seedB: 15, stat: 'natrank' }, { seedA: 2, seedB: 15, stat: 'sos' },
  { seedA: 3, seedB: 14, stat: 'elo' }, { seedA: 3, seedB: 14, stat: 'natrank' }, { seedA: 3, seedB: 14, stat: 'sos' },
  { seedA: 1, seedB: 16, stat: 'natrank' }, { seedA: 1, seedB: 16, stat: 'sos' }, { seedA: 1, seedB: 16, stat: 'rs' },
  { seedA: 4, seedB: 13, stat: 'elo' }, { seedA: 4, seedB: 13, stat: 'natrank' }, { seedA: 4, seedB: 13, stat: 'sos' },
  { seedA: 1, seedB: 8, stat: 'elo' }, { seedA: 1, seedB: 8, stat: 'natrank' }, { seedA: 1, seedB: 8, stat: 'rs' },
  { seedA: 5, seedB: 12, stat: 'adjem' }, { seedA: 5, seedB: 12, stat: 'elo' }, { seedA: 6, seedB: 11, stat: 'adjem' },
  { seedA: 1, seedB: 4, stat: 'volatility_pos' }, { seedA: 1, seedB: 4, stat: 'volatility_neg' },
];

(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  await page.goto('file://' + path.resolve(harnessPath));
  await page.waitForSelector('#runBatchBtn');

  const { existingCandidates, safetySpecs } = await page.evaluate(() => {
    const data = JSON.parse(document.getElementById('candidate-groups-data').textContent).groups;
    const all = [];
    for (const cat of ['positive', 'neutral_shaky', 'negative']) for (const c of data[cat]) all.push({ ...c, _cat: cat });
    return { existingCandidates: all, safetySpecs: window.__tolHarness.CANDGROUP_SAFETY_REGRESSIONS };
  });
  const fragileExisting = existingCandidates.filter(c => c.robust === false);
  console.log(`Loaded ${existingCandidates.length} existing candidates (${fragileExisting.length} fragile). Shipped safety specs:`, JSON.stringify(safetySpecs));

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => o.value));

  // Per-season: real field, rank/z maps, cohorts, seed curves, and seed-pair-gap features for both stacks' shipped feature sets.
  const perSeason = {};
  for (const yearVal of years) {
    await page.selectOption('#yearSelect', { value: yearVal });
    await page.click('#loadYearBtn');
    const seasonData = await page.evaluate((STATS) => {
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const season = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const field = season.regions.flatMap((r, ri) => r.teams.map(t => ({ ...t, region: ri })));
      const pick = (t) => { const o = { name: t.name, seed: t.seed, region: t.region }; STATS.forEach(s => { o[s] = t[s]; }); return o; };
      const cohortsByStage = {
        R32: season.regions.flatMap(r => r.actual.round64_winners.map(n => field.find(t => t.name === n))),
        S16: season.regions.flatMap(r => r.actual.round32_winners.map(n => field.find(t => t.name === n))),
        E8: season.regions.flatMap(r => r.actual.sweet16_winners.map(n => field.find(t => t.name === n))),
        FF: season.regions.map(r => field.find(t => t.name === r.actual.elite8_winner)),
        CHAMP: [field.find(t => t.name === season.champion)],
      };
      cohortsByStage.BRACKET = [...cohortsByStage.R32, ...cohortsByStage.S16, ...cohortsByStage.E8, ...cohortsByStage.FF];
      return {
        field: field.map(pick),
        cohortsByStage: Object.fromEntries(Object.entries(cohortsByStage).map(([k, v]) => [k, v.filter(Boolean).map(pick)])),
      };
    }, STATS);

    const field = seasonData.field;
    const rankMaps = {}, zMaps = {}, seedCurves = {};
    STATS.forEach(stat => {
      const higherBetter = HIGHER_IS_BETTER[stat];
      const finite = field.filter(t => typeof t[stat] === 'number' && isFinite(t[stat]));
      const sorted = finite.slice().sort((a, b) => higherBetter ? b[stat] - a[stat] : a[stat] - b[stat]);
      const rMap = new Map(); sorted.forEach((t, i) => rMap.set(t.name, i + 1));
      rankMaps[stat] = rMap;
      const vals = finite.map(t => t[stat]);
      const mu = mean(vals), sd = stdev(vals);
      const zMap = new Map();
      finite.forEach(t => zMap.set(t.name, higherBetter ? (t[stat] - mu) / sd : -(t[stat] - mu) / sd));
      zMaps[stat] = zMap;
      const bySeed = new Map();
      for (const t of field) { if (t.seed == null) continue; const r = rMap.get(t.name); if (r == null) continue; if (!bySeed.has(t.seed)) bySeed.set(t.seed, []); bySeed.get(t.seed).push(r); }
      const curve = new Map();
      for (const [seed, ranks] of bySeed) curve.set(seed, mean(ranks));
      seedCurves[stat] = curve;
    });

    const features = {};
    for (const [stackKey, spec] of Object.entries(safetySpecs)) {
      features[stackKey] = spec.features.map(f => seedPairGap(field, f.seedA, f.seedB, f.stat));
    }

    perSeason[yearVal] = { cohorts: seasonData.cohortsByStage, rankMaps, zMaps, seedCurves, features, field };
    console.log(`season ${yearVal} loaded`);
  }
  await browser.close();

  // Grid feature values per season, for the fallback search below.
  const gridVals = {};
  years.forEach(y => { gridVals[y] = FEATURE_GRID.map(f => seedPairGap(perSeason[y].field, f.seedA, f.seedB, f.stat)); });
  function pearson(xs, ys) {
    const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
    return (sxx > 0 && syy > 0) ? sxy / Math.sqrt(sxx * syy) : 0;
  }
  function blindValidateGrid(featIdxs, responseBySeason, k) {
    const rows = years.map((s0, i0) => {
      const train = years.filter((_, i) => i !== i0);
      const means = [], sds = [];
      featIdxs.forEach(fi => { const col = train.map(y => gridVals[y][fi]); means.push(mean(col)); sds.push(stdev(col)); });
      const Xtrain = train.map(y => [1, ...featIdxs.map((fi, j) => (gridVals[y][fi] - means[j]) / sds[j])]);
      const ytrain = train.map(y => responseBySeason[y]);
      let beta;
      try { beta = fitOLS(Xtrain, ytrain); } catch (e) { return { season: s0, error: true }; }
      const predTrain = Xtrain.map(row => dot(beta, row));
      const residTrain = ytrain.map((y, i) => y - predTrain[i]).sort((a, b) => b - a);
      const worst = residTrain[0], second = residTrain[1] != null ? residTrain[1] : worst;
      const margin = (worst - second) * k;
      const xHeld = [1, ...featIdxs.map((fi, j) => (gridVals[s0][fi] - means[j]) / sds[j])];
      const predHeld = dot(beta, xHeld);
      const T = predHeld + worst + margin;
      const actual = responseBySeason[s0];
      return { season: s0, T, actual, holds: actual <= T };
    });
    const valid = rows.filter(r => !r.error);
    return { nHolds: valid.filter(r => r.holds).length, nTotal: valid.length, rows: valid };
  }
  function searchBestRegression(responseBySeason, k) {
    const scores = FEATURE_GRID.map((f, fi) => {
      const xs = years.map(y => gridVals[y][fi]);
      const ys = years.map(y => responseBySeason[y]);
      return { fi, f, r: pearson(xs, ys) };
    }).sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    let featIdxs = [scores[0].fi];
    let best = blindValidateGrid(featIdxs, responseBySeason, k);
    for (const cand of scores.slice(1, 15)) {
      const trial = blindValidateGrid([scores[0].fi, cand.fi], responseBySeason, k);
      if (trial.nHolds > best.nHolds) { featIdxs = [scores[0].fi, cand.fi]; best = trial; }
    }
    const feats = featIdxs.map(fi => FEATURE_GRID[fi]);
    return { features: feats, best, topCorrelation: scores[0].r };
  }

  // ===== corrected existing fragile-tally per season (complete dispatcher) =====
  const existingValsBySeason = {}; // candidate index -> { year: value }
  fragileExisting.forEach((c, i) => {
    const vals = {};
    for (const y of years) vals[y] = candValue(c, perSeason[y].cohorts, perSeason[y].rankMaps, perSeason[y].zMaps, perSeason[y].seedCurves);
    existingValsBySeason[i] = vals;
  });
  const existingFails = fragileExisting.map((c, i) => failsBareLoyo(c, existingValsBySeason[i], years));
  function sumFails(cands, failsArr, yr) { let n = 0; cands.forEach((c, idx) => { if (failsArr[idx][yr]) n++; }); return n; }

  const pnFragileIdx = []; const alFragileIdx = [];
  fragileExisting.forEach((c, i) => { if (c._cat !== 'negative') pnFragileIdx.push(i); alFragileIdx.push(i); });
  const pnBaselineResponse = {}, alBaselineResponse = {};
  years.forEach(y => {
    pnBaselineResponse[y] = pnFragileIdx.filter(i => existingFails[i][y]).length;
    alBaselineResponse[y] = alFragileIdx.filter(i => existingFails[i][y]).length;
  });
  console.log('\nCorrected existing per-season fragile-fail counts (old_pos_neutral):', JSON.stringify(pnBaselineResponse));
  console.log('Corrected existing per-season fragile-fail counts (old_all):        ', JSON.stringify(alBaselineResponse));
  const kindGapCount = fragileExisting.filter(c => !['single', 'pair', 'triple', 'seedcount', 'pooledAntiChalk'].includes(c.kind)).length;
  console.log(`\n${kindGapCount} fragile existing candidates use a kind the stale __probeCheckValues()/candValue() hook never handled (imbalance/maxrank/range/spread/median/residual/crossdelta/count) -- now correctly counted above.`);

  // ===== genuinely-blind 24-fold refit, same method as refitBlindLoo =====
  function refitStack(stackKey, responseBySeason) {
    const spec = safetySpecs[stackKey];
    const nFeat = spec.features.length;
    const rows = [];
    for (const s0 of years) {
      const train = years.filter(y => y !== s0);
      const means = [], sds = [];
      for (let j = 0; j < nFeat; j++) {
        const col = train.map(y => perSeason[y].features[stackKey][j]);
        means.push(mean(col)); sds.push(stdev(col));
      }
      const Xtrain = train.map(y => [1, ...perSeason[y].features[stackKey].map((f, j) => (f - means[j]) / sds[j])]);
      const ytrain = train.map(y => responseBySeason[y]);
      let beta;
      try { beta = fitOLS(Xtrain, ytrain); } catch (e) { rows.push({ season: s0, error: String(e.message) }); continue; }
      const predTrain = Xtrain.map(row => dot(beta, row));
      const residTrain = ytrain.map((y, i) => y - predTrain[i]).sort((a, b) => b - a);
      const worst = residTrain[0], second = residTrain[1] != null ? residTrain[1] : worst;
      const margin = (worst - second) * spec.k;
      const xHeld = [1, ...perSeason[s0].features[stackKey].map((f, j) => (f - means[j]) / sds[j])];
      const predHeld = dot(beta, xHeld);
      const T = predHeld + worst + margin;
      const actual = responseBySeason[s0];
      rows.push({ season: s0, predicted: predHeld, worst, second, margin, T, actual, holds: actual <= T });
    }
    const valid = rows.filter(r => !r.error);
    return { nHolds: valid.filter(r => r.holds).length, nTotal: valid.length, rows: valid, failingSeasons: valid.filter(r => !r.holds).map(r => ({ season: r.season, actual: r.actual, T: Math.round(r.T * 1000) / 1000 })) };
  }

  function searchIfNeeded(label, refitResult, responseBySeason, k) {
    if (refitResult.nHolds === refitResult.nTotal) return null;
    const search = searchBestRegression(responseBySeason, k);
    console.log(`  [${label}] current feature set misses -- searched grid, best: ${JSON.stringify(search.features)} -> ${search.best.nHolds}/${search.best.nTotal} (r=${search.topCorrelation.toFixed(3)})`);
    return search;
  }

  console.log('\n=== BASELINE (corrected existing tally, SAME shipped feature set, no new candidates) ===');
  const pnBase = refitStack('old_pos_neutral', pnBaselineResponse);
  const alBase = refitStack('old_all', alBaselineResponse);
  console.log(`old_pos_neutral: ${pnBase.nHolds}/${pnBase.nTotal} blind holds. Failing: ${JSON.stringify(pnBase.failingSeasons)}`);
  console.log(`old_all:         ${alBase.nHolds}/${alBase.nTotal} blind holds. Failing: ${JSON.stringify(alBase.failingSeasons)}`);
  const pnBaseSearch = searchIfNeeded('old_pos_neutral baseline', pnBase, pnBaselineResponse, 1.3);
  const alBaseSearch = searchIfNeeded('old_all baseline', alBase, alBaselineResponse, 1.4);

  // ===== load the shortlist / wave candidates and their own bare-LOYO per-season fail season =====
  const imb = JSON.parse(fs.readFileSync(IMBALANCE_JSON, 'utf8'));
  const nv = imb.candidates.filter(c => !c.vacuous);
  const novelOrLowOverlap = nv.filter(c => !c.redundancy || c.redundancy.length === 0 || c.redundancy.some(r => r.overlapPct != null && r.overlapPct < 90));
  const shortlist = novelOrLowOverlap.filter(c => (c.overallAccDelta || 0) > 0 && c.incrementalRejectPct <= 15).sort((a, b) => b.overallAccDelta - a.overallAccDelta);
  const wave = shortlist.slice(0, TOP_N_WAVE);

  function responseWithAdded(baseline, addedCands) {
    const out = { ...baseline };
    for (const c of addedCands) {
      // every zimbalance candidate is fragile with EXACTLY one blind-LOO failing season (see research script)
      const failSeason = (c.blindLooFailingSeasons || [])[0];
      if (failSeason == null) continue;
      const key = years.find(y => String(y) === String(failSeason));
      if (key != null) out[key] = (out[key] || 0) + 1;
    }
    return out;
  }

  console.log(`\n=== Testing wave (top ${wave.length} of ${shortlist.length}-candidate shortlist, all positive-category -> both stacks) ===`);
  const pnWaveResp = responseWithAdded(pnBaselineResponse, wave);
  const alWaveResp = responseWithAdded(alBaselineResponse, wave);
  const pnWave = refitStack('old_pos_neutral', pnWaveResp);
  const alWave = refitStack('old_all', alWaveResp);
  console.log(`old_pos_neutral + ${wave.length} new: ${pnWave.nHolds}/${pnWave.nTotal} blind holds. Failing: ${JSON.stringify(pnWave.failingSeasons)}`);
  console.log(`old_all + ${wave.length} new:         ${alWave.nHolds}/${alWave.nTotal} blind holds. Failing: ${JSON.stringify(alWave.failingSeasons)}`);
  const pnWaveSearch = searchIfNeeded('old_pos_neutral +wave', pnWave, pnWaveResp, 1.3);
  const alWaveSearch = searchIfNeeded('old_all +wave', alWave, alWaveResp, 1.4);

  console.log(`\n=== Testing FULL shortlist (${shortlist.length} candidates, worst-case/upper-bound size) ===`);
  const pnFullResp = responseWithAdded(pnBaselineResponse, shortlist);
  const alFullResp = responseWithAdded(alBaselineResponse, shortlist);
  const pnFull = refitStack('old_pos_neutral', pnFullResp);
  const alFull = refitStack('old_all', alFullResp);
  console.log(`old_pos_neutral + ${shortlist.length} new: ${pnFull.nHolds}/${pnFull.nTotal} blind holds. Failing: ${JSON.stringify(pnFull.failingSeasons)}`);
  console.log(`old_all + ${shortlist.length} new:         ${alFull.nHolds}/${alFull.nTotal} blind holds. Failing: ${JSON.stringify(alFull.failingSeasons)}`);
  const pnFullSearch = searchIfNeeded('old_pos_neutral +full', pnFull, pnFullResp, 1.3);
  const alFullSearch = searchIfNeeded('old_all +full', alFull, alFullResp, 1.4);

  const out = {
    generatedAt: new Date().toISOString(),
    fragileExistingCount: fragileExisting.length,
    kindGapCount,
    pnBaseline: pnBase, alBaseline: alBase, pnBaseSearch, alBaseSearch,
    waveSize: wave.length, shortlistSize: shortlist.length,
    pnWave, alWave, pnWaveSearch, alWaveSearch,
    pnFull, alFull, pnFullSearch, alFullSearch,
    consoleErrors,
  };
  fs.writeFileSync(path.join(__dirname, '..', 'imbalance_tolerance_check_results.json'), JSON.stringify(out, null, 1));
  console.log('\nWrote imbalance_tolerance_check_results.json');
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
