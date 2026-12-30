// "Phase sixty-one" 2026, explicit user request: "could you make me a
// workflow that will look at each check stack, see the dependence between
// checks, calculates the extremes and try and figure out a range of all
// holding next year, add anything else if you think its necessary."
//
// Context this script exists to fill in: this project already shipped a
// two-tier robust/fragile scheme for the two research stacks
// (CANDGROUP_SAFETY_REGRESSIONS in docs/simulator.html -- "Phase fifty-six"
// onward) that classifies every research candidate robust (0/24 real-season
// blind-leave-one-out fold failures, stays a hard AND gate) or fragile
// (exactly 1/24), and replaces a flat AND of the fragile ones with a live,
// per-season ADAPTIVE tolerance T, predicted from pre-game seed-strength-gap
// features via a small OLS regression re-fit from scratch every time
// candidates are added. That regression's own worstResidual/
// secondWorstResidual/margin are fit on ALL 24 real seasons at once, so its
// claimed "24/24 blind survival" is true by construction for the aggregate
// T itself -- the per-CHECK classification was genuinely blind (each
// check's cutoff/pad excludes the season it's tested against), but the
// regression that turns per-check fold-failures into a single tolerance
// number has never itself been tested on a season it didn't help fit. The
// OLD (404-check) stack has the mirror-image gap: every individual check's
// cutoff already carries a real historical margin, but nobody has ever
// LOYO-tested whether the 404-check joint AND, recomputed from only 23
// seasons, would have passed the 24th on seasons it didn't help calibrate.
// And the "dependence between checks" analysis that's been run ad hoc
// several times this project (eigenvalue/participation-ratio on a live
// trial bank -- see candidate-groups-data's own
// "imbalance_wave2_addition_2026_phase60" changelog note) was never
// committed as reusable code; every number quoted about it so far came from
// a throwaway script. This script is the one, reusable place all three
// gaps get closed, for whichever checks/candidates are CURRENTLY shipped
// (not frozen to any one phase's counts), each time it's run:
//
//   1. EXTREMES: for OLD, reads each check's real worst/second-worst value
//      across all 24 seasons (same probe as ci/compute_check_fragility.mjs)
//      and reports its margin. For the two research stacks, reads the
//      margin already carried on each candidate (loo_pad_2026_phase52.pad,
//      or the live worst/second-worst gap when that field is absent) and
//      ranks the thinnest ones.
//   2. DEPENDENCE: a participation-ratio ("how many EFFECTIVELY independent
//      checks does this stack really have, vs its raw count") computed two
//      ways -- from the 24 real seasons' own pass/fail pattern for OLD
//      (small-N, flagged as approximate), and from a live Monte Carlo trial
//      bank for the two research stacks (same bitset/popcount trick used
//      for the correlation matrix's Frobenius norm, which only needs
//      trace(R^2) = sum of every pairwise phi-coefficient squared -- no
//      eigendecomposition needed, since trace(R)=N always for a correlation
//      matrix, so participation ratio = N^2 / sum(R_ij^2)).
//   3. RANGE FOR NEXT SEASON, genuinely blind (never tautological):
//      - OLD: 24-fold LOYO on the full 404-check joint AND -- for each
//        held-out season, every check's cutoff is recomputed from the
//        OTHER 23 seasons only (both a bare worst-of-23 cutoff, and the
//        project's own shipped margin convention: worst + (2nd-3rd gap)),
//        then the held-out season's real outcome is tested against ALL
//        recomputed cutoffs at once. The fraction of 24 held-out seasons
//        that pass the WHOLE stack jointly is a real, non-circular
//        estimate -- reported as [bare, padded] since the bare number is a
//        hard floor and the padded one is what's actually shipped.
//      - old_pos_neutral / old_all: 24-fold LOYO re-fit of
//        CANDGROUP_SAFETY_REGRESSIONS itself -- for each held-out season,
//        the OLS regression (same features, same k) is refit from the
//        OTHER 23 seasons' real fragile-fail-counts, its own
//        worst/second-worst RESIDUAL and margin recomputed from those same
//        23, and the resulting T tested against the held-out season's own
//        real fragile-fail-count. This is the one number this project has
//        never actually measured about its own shipped safety scheme.
//
// Usage: node ci/stack_dependence_analysis.mjs [model] [trialsPerSeason] [docs/simulator.html] [out.json]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL = process.argv[2] || 'golden';
const TRIALS_PER_SEASON = parseInt(process.argv[3] || '200', 10);
const PAGE_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_JSON = process.argv[5] || path.join(__dirname, '..', 'research', 'stack_dependence_analysis.json');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo', 'natrank'];
const NSTATS = STATS.length;
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true, natrank: false,
};
const STAGES = ['R32', 'S16', 'E8', 'FF', 'CHAMP', 'BRACKET'];

// Candidate pre-game seed-pair-gap features to search over when fitting
// OLD's own adaptive-tolerance regression -- there's no existing shipped
// choice to read for OLD (unlike old_pos_neutral/old_all), so this probes
// a modest, plausible grid (same seed-pair style already used by the two
// shipped regressions) and the best empirical correlate with OLD's own
// real blind-LOO fail-count response gets selected.
const OLD_FEATURE_GRID = [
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
const STAGE_SIZES = { R32: 32, S16: 16, E8: 8, FF: 4, CHAMP: 1, BRACKET: 60 };

function mean(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function stdev(a) { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))) || 1e-9; }

// 95% Wilson score interval for a binomial proportion k/n -- well-behaved
// at the small n (24) this script deals with, unlike a naive normal
// approximation.
function wilson95(k, n) {
  if (n === 0) return [null, null];
  const z = 1.959964, p = k / n;
  const denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const halfw = (z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / denom;
  return [Math.max(0, center - halfw), Math.min(1, center + halfw)];
}

// Tiny OLS via normal equations + Gauss-Jordan elimination -- X rows already
// include the intercept column (all-1s), p is small (2 or 3 here) so no
// numerical library is needed.
function solveLinear(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const pv = M[col][col];
    if (Math.abs(pv) < 1e-12) throw new Error('singular matrix in OLS fit (degenerate/collinear features)');
    for (let c = col; c <= n; c++) M[col][c] /= pv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => row[n]);
}
function fitOLS(X, y) {
  const p = X[0].length;
  const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty = new Array(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let a = 0; a < p; a++) {
      Xty[a] += X[i][a] * y[i];
      for (let b = 0; b < p; b++) XtX[a][b] += X[i][a] * X[i][b];
    }
  }
  return solveLinear(XtX, Xty);
}
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';
function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count}`);
  const inject = `\n  window.__depHarness = { currentProbFn, simulateFilteredSim, buildTrialRecord, computeTrialScore, candGroupSeedPairGap, CANDGROUP_SAFETY_REGRESSIONS, OLD_SAFETY_REGRESSION_COMBINED229, OLD_SAFETY_REGRESSION_GROUPFAM, probeCheckValues: window.__probeCheckValues };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `stack_dependence_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

function extractConst(html, name) {
  const re = new RegExp(`const ${name}\\s*=\\s*(\\{[\\s\\S]*?\\})\\s*;`, '');
  const m = re.exec(html);
  if (!m) throw new Error(`could not find const ${name}`);
  return new Function('return ' + m[1])();
}

function loadCandidates(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const m = html.match(/<script type="application\/json" id="candidate-groups-data">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('candidate-groups-data block not found in ' + pagePath);
  const data = JSON.parse(m[1]);
  const all = [];
  for (const cat of ['positive', 'neutral_shaky', 'negative']) {
    for (const c of data.groups[cat]) all.push({ ...c, _cat: cat });
  }
  return all;
}

// Participation ratio (effective number of independent 0/1 signals) from a
// set of equal-length Uint32Array bitsets, via the Frobenius-norm identity:
// for an N x N correlation matrix R (trace = N always), sum of its
// eigenvalues squared == sum_ij R_ij^2, so "effective rank" = N^2 /
// sum_ij(R_ij^2) -- no eigendecomposition needed, just every pairwise phi
// coefficient (popcount on AND of two bitsets).
function popcount32(x) { x -= (x >> 1) & 0x55555555; x = (x & 0x33333333) + ((x >> 2) & 0x33333333); x = (x + (x >> 4)) & 0x0f0f0f0f; return (x * 0x01010101) >> 24 & 0xff; }
function popcountWords(words) { let s = 0; for (let i = 0; i < words.length; i++) s += popcount32(words[i]); return s; }
function andPopcount(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += popcount32(a[i] & b[i]); return s; }
function participationRatio(bitsets, n) {
  const counts = bitsets.map(bs => popcountWords(bs.words));
  const kept = [];
  for (let i = 0; i < bitsets.length; i++) { if (counts[i] > 0 && counts[i] < n) kept.push(i); } // drop zero-variance (always-pass or always-fail in this bank)
  const N = kept.length;
  if (N < 2) return { nRaw: bitsets.length, nUsable: N, nEffective: N, pctEffective: N ? 100 : 0 };
  let sumSq = 0;
  for (let ii = 0; ii < N; ii++) {
    const i = kept[ii], pi = counts[i] / n;
    for (let jj = ii; jj < N; jj++) {
      const j = kept[jj];
      let phi;
      if (i === j) phi = 1;
      else {
        const pj = counts[j] / n;
        const pij = andPopcount(bitsets[i].words, bitsets[j].words) / n;
        const denom = Math.sqrt(pi * (1 - pi) * pj * (1 - pj));
        phi = denom > 1e-12 ? (pij - pi * pj) / denom : 0;
      }
      sumSq += (ii === jj) ? phi * phi : 2 * phi * phi;
    }
  }
  const nEffective = (N * N) / sumSq;
  return { nRaw: bitsets.length, nUsable: N, nEffective, pctEffective: 100 * nEffective / N };
}
function makeBitset(n) { return { words: new Uint32Array(Math.ceil(n / 32)), n }; }
function setBit(bs, t, val) { if (val) bs.words[t >> 5] |= (1 << (t & 31)); }

(async () => {
  const html = fs.readFileSync(PAGE_PATH, 'utf8');
  const candidates = loadCandidates(PAGE_PATH);
  console.log(`Loaded ${candidates.length} research candidates (positive+neutral_shaky+negative).`);

  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  await page.goto('file://' + path.resolve(harnessPath));
  await page.waitForSelector('#runBatchBtn');
  const modelBtn = `button[data-model="${MODEL}"]`;
  if (await page.locator(modelBtn).count() === 0) throw new Error(`model "${MODEL}" has no matching ${modelBtn} button on the page`);
  await page.click(modelBtn);
  await page.check('#profileFilterToggle');

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));
  console.log(`${years.length} real seasons on file.`);

  // Read OLD's two REAL shipped tolerance pots directly off the live page,
  // instead of hardcoding a k value here -- the old version of this script
  // hardcoded OLD_K=1.3 everywhere, which was the right number when it was
  // written (Phase sixty-three, single-pot), but went silently stale the
  // moment Phase sixty-four split OLD into two pots and Phase sixty-seven
  // raised combined229's own k to 2.0: every report generated since kept
  // re-deriving and testing the ORIGINAL superseded k=1.3 single-pot
  // version and mislabeling it "now shipped", understating OLD's (and
  // therefore both research stacks') real genuinely-blind hold rate by a
  // full season. Reading live here means this can't go stale again even if
  // k changes a third time.
  const shippedOldPots = await page.evaluate(() => ({
    combined229: { k: window.__depHarness.OLD_SAFETY_REGRESSION_COMBINED229.k },
    groupfam: { k: window.__depHarness.OLD_SAFETY_REGRESSION_GROUPFAM.k },
  }));
  console.log(`Live shipped OLD tolerance k's: combined229=${shippedOldPots.combined229.k}, groupfam=${shippedOldPots.groupfam.k}`);

  // ================= PART A: probe every real season once =================
  // r.cand[] (research candidates, real-bracket pass/fail) + r.group/
  // r.interaction/r.combined229/r.p17/r.champ (OLD checks' raw values) +
  // the seed-pair-gap features CANDGROUP_SAFETY_REGRESSIONS needs -- one
  // page.evaluate per season covers everything this script needs from real
  // historical data, so there's no second probing pass later.
  const perSeason = {}; // season -> { candPass:[bool|null], group, interaction, combined229, p17, champMomTempo, features }
  let SAFETY_SPECS = null;
  for (const season of years) {
    await page.selectOption('#yearSelect', { value: String(season) });
    await page.click('#loadYearBtn');
    const r = await page.evaluate(({ FEATURE_GRID }) => {
      const h = window.__depHarness;
      const probe = h.probeCheckValues();
      if (probe.error) return { error: probe.error };
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const seasonObj = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const field = seasonObj.regions.flatMap((rg, ri) => rg.teams.map(t => Object.assign({}, t, { region: ri })));
      const features = {};
      for (const [stackKey, spec] of Object.entries(h.CANDGROUP_SAFETY_REGRESSIONS)) {
        features[stackKey] = spec.features.map(f => h.candGroupSeedPairGap(field, f.seedA, f.seedB, f.stat));
      }
      // Candidate seed-gap features for OLD's own regression (there's no
      // existing shipped feature choice to read for OLD -- this project's
      // own established pattern is a pre-game seed-strength-gap feature, so
      // this tries a grid of plausible ones and lets the correlation with
      // OLD's real response pick the best, same spirit as how
      // old_pos_neutral/old_all's own features were presumably chosen).
      const oldFeatureGrid = {};
      for (const f of FEATURE_GRID) oldFeatureGrid[`${f.seedA}v${f.seedB}_${f.stat}`] = h.candGroupSeedPairGap(field, f.seedA, f.seedB, f.stat);
      return { probe, features, oldFeatureGrid, specs: h.CANDGROUP_SAFETY_REGRESSIONS };
    }, { FEATURE_GRID: OLD_FEATURE_GRID });
    if (r.error) { console.error(`season ${season}: ${r.error}`); continue; }
    SAFETY_SPECS = SAFETY_SPECS || r.specs;
    const candPass = candidates.map((c, i) => {
      const v = r.probe.cand[i];
      if (v == null) return null;
      return c.direction === 'ceiling' ? v <= c.cutoff : v >= c.cutoff;
    });
    perSeason[season] = { candPass, candRaw: r.probe.cand, group: r.probe.group, interaction: r.probe.interaction, combined229: r.probe.combined229, p17: r.probe.p17, champMomTempo: r.probe.champ.momentumAdjtempoProduct, features: r.features, oldFeatureGrid: r.oldFeatureGrid };
  }
  const probedSeasons = Object.keys(perSeason).map(Number);
  console.log(`Probed ${probedSeasons.length}/${years.length} seasons for real-outcome pass/fail + seed-gap features.`);

  // ================= PART B: OLD stack -- 24-fold LOYO on the full joint AND =================
  const GROUP_CUTOFFS = { R32: extractConst(html, 'R32_GROUP_CUTOFFS'), S16: extractConst(html, 'S16_GROUP_CUTOFFS'), E8: extractConst(html, 'E8_GROUP_CUTOFFS'), FF: extractConst(html, 'FF_GROUP_CUTOFFS'), NC: extractConst(html, 'NC_GROUP_CUTOFFS') };
  const INTERACTION_CUTOFFS = { R32: extractConst(html, 'R32_INTERACTION_CUTOFFS'), S16: extractConst(html, 'S16_INTERACTION_CUTOFFS'), E8: extractConst(html, 'E8_INTERACTION_CUTOFFS'), FF: extractConst(html, 'FF_INTERACTION_CUTOFFS'), NC: extractConst(html, 'NC_INTERACTION_CUTOFFS') };
  const COMBINED229_TRIPLES_BY_COHORT = extractConst(html, 'COMBINED229_TRIPLES_BY_COHORT');
  const COMBINED229_P17 = (() => { const re = /const COMBINED229_P17\s*=\s*(\[[\s\S]*?\])\s*;/; const m = re.exec(html); return new Function('return ' + m[1])(); })();
  const CHAMP_PROFILE_THRESHOLDS = extractConst(html, 'CHAMP_PROFILE_THRESHOLDS');

  // Flatten every OLD check into { id, direction, series: {season: value} }.
  const oldChecks = [];
  for (const stage in GROUP_CUTOFFS) for (const stat in GROUP_CUTOFFS[stage]) {
    oldChecks.push({ id: `group:${stage}:${stat}`, direction: 'ceiling', get: s => (perSeason[s].group[stage] || {})[stat] });
  }
  for (const stage in INTERACTION_CUTOFFS) for (const key in INTERACTION_CUTOFFS[stage]) {
    oldChecks.push({ id: `interaction:${stage}:${key}`, direction: 'ceiling', get: s => (perSeason[s].interaction[stage] || {})[key] });
  }
  for (const cohort in COMBINED229_TRIPLES_BY_COHORT) {
    COMBINED229_TRIPLES_BY_COHORT[cohort].forEach((spec, i) => {
      oldChecks.push({ id: `combined229:${cohort}:${i}`, direction: 'ceiling', get: s => ((perSeason[s].combined229 || {})[cohort] || [])[i] });
    });
  }
  for (const spec of COMBINED229_P17) {
    oldChecks.push({ id: `p17:${spec.key}`, direction: 'ceiling', get: s => (perSeason[s].p17 || {})[spec.key] });
  }
  oldChecks.push({ id: 'champExtra:momentumAdjtempoProductMin', direction: 'floor', get: s => perSeason[s].champMomTempo });
  console.log(`OLD stack: ${oldChecks.length} checks with a live-probed raw series (the project's own champion-profile/path checks that have no such series -- CHAMP_FRAGILITY_DATA-only rows, OLD_NAMED_CHECKS -- are out of scope for this joint-AND test, same boundary ci/compute_check_fragility.mjs already draws).`);

  function loyoCutoff(values, direction, padded) {
    const finite = values.filter(v => v != null && isFinite(v));
    if (finite.length < 2) return null;
    const badness = finite.map(v => direction === 'floor' ? -v : v).sort((a, b) => b - a);
    const worst = badness[0], second = badness[1], third = badness[2] != null ? badness[2] : second;
    const bareBadness = worst;
    const padBadness = worst + Math.max(0, second - third);
    const badnessCutoff = padded ? padBadness : bareBadness;
    return direction === 'floor' ? -badnessCutoff : badnessCutoff;
  }

  const oldPerCheckMarginal = []; // for the "extremes" report
  const oldLoyoBare = [], oldLoyoPadded = [];
  // Per-check LOYO-padded pass/fail, one bit per (check, held-out season) --
  // this is where the OLD stack's real pass/fail variation actually lives
  // (every check passes trivially under its own full-sample cutoff by
  // construction, so THAT pattern has zero variance; held out blind, a
  // thin-margin check can and does fail -- this is the signal the
  // dependence calc below needs).
  const oldLoyoPaddedBitsets = oldChecks.map(() => makeBitset(probedSeasons.length));
  const oldFailTallyBare = {}, oldFailTallyPadded = {}; // check id -> # of the 24 folds it alone broke on
  for (const [s0i, s0] of probedSeasons.entries()) {
    let okBare = true, okPadded = true;
    const failingBare = [], failingPadded = [];
    oldChecks.forEach((chk, ci) => {
      const train = probedSeasons.filter(s => s !== s0).map(s => chk.get(s));
      const heldVal = chk.get(s0);
      if (heldVal == null) { setBit(oldLoyoPaddedBitsets[ci], s0i, true); return; }
      const cutoffBare = loyoCutoff(train, chk.direction, false);
      const cutoffPadded = loyoCutoff(train, chk.direction, true);
      if (cutoffBare == null) { setBit(oldLoyoPaddedBitsets[ci], s0i, true); return; }
      const passBare = chk.direction === 'ceiling' ? heldVal <= cutoffBare : heldVal >= cutoffBare;
      const passPadded = chk.direction === 'ceiling' ? heldVal <= cutoffPadded : heldVal >= cutoffPadded;
      if (!passBare) { okBare = false; failingBare.push(chk.id); oldFailTallyBare[chk.id] = (oldFailTallyBare[chk.id] || 0) + 1; }
      if (!passPadded) { okPadded = false; failingPadded.push(chk.id); oldFailTallyPadded[chk.id] = (oldFailTallyPadded[chk.id] || 0) + 1; }
      setBit(oldLoyoPaddedBitsets[ci], s0i, passPadded);
    });
    oldLoyoBare.push({ season: s0, holds: okBare, failingChecks: failingBare });
    oldLoyoPadded.push({ season: s0, holds: okPadded, failingChecks: failingPadded });
  }
  for (const chk of oldChecks) {
    const vals = probedSeasons.map(s => chk.get(s)).filter(v => v != null && isFinite(v));
    if (vals.length < 3) continue;
    const badness = vals.map(v => chk.direction === 'floor' ? -v : v).sort((a, b) => b - a);
    oldPerCheckMarginal.push({ id: chk.id, n: vals.length, worst: chk.direction === 'floor' ? -badness[0] : badness[0], second: chk.direction === 'floor' ? -badness[1] : badness[1], gap: badness[0] - badness[1] });
  }
  oldPerCheckMarginal.sort((a, b) => a.gap - b.gap);

  const nBareHolds = oldLoyoBare.filter(r => r.holds).length;
  const nPaddedHolds = oldLoyoPadded.filter(r => r.holds).length;
  function tallyTop(tally, n) {
    return Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, n).map(([id, count]) => ({ id, foldsBroken: count }));
  }
  const oldResult = {
    nChecks: oldChecks.length,
    thinnestMarginChecks: oldPerCheckMarginal.slice(0, 15),
    loyoJointAnd: {
      bare: { nHolds: nBareHolds, nTotal: oldLoyoBare.length, rate: nBareHolds / oldLoyoBare.length, ci95: wilson95(nBareHolds, oldLoyoBare.length), failingSeasons: oldLoyoBare.filter(r => !r.holds).map(r => r.season) },
      padded: { nHolds: nPaddedHolds, nTotal: oldLoyoPadded.length, rate: nPaddedHolds / oldLoyoPadded.length, ci95: wilson95(nPaddedHolds, oldLoyoPadded.length), failingSeasons: oldLoyoPadded.filter(r => !r.holds).map(r => r.season) },
    },
    // Which specific checks are actually causing each blind fold to break,
    // not just the aggregate pass/fail -- the direct answer to "what checks
    // specifically are causing the dip."
    perSeasonFailingChecks: {
      bare: Object.fromEntries(oldLoyoBare.filter(r => !r.holds).map(r => [r.season, r.failingChecks])),
      padded: Object.fromEntries(oldLoyoPadded.filter(r => !r.holds).map(r => [r.season, r.failingChecks])),
    },
    mostFrequentlyBreakingChecks: {
      bare: tallyTop(oldFailTallyBare, 20),
      padded: tallyTop(oldFailTallyPadded, 20),
    },
  };

  // Dependence for OLD, from each check's own blind-LOYO pass/fail pattern
  // across the 24 held-out folds (NOT its full-sample pass pattern, which
  // is all-pass by construction and has zero variance to correlate -- see
  // comment above). Still small-N (24 folds) so flagged approximate, but at
  // least a real, non-degenerate signal: two checks that tend to fail their
  // LOYO fold on the same seasons share real structural dependence (likely
  // built from the same or a correlated underlying stat).
  oldResult.dependence = { ...participationRatio(oldLoyoPaddedBitsets, probedSeasons.length), note: `from each check's own blind-LOYO pass/fail across ${probedSeasons.length} held-out folds -- approximate (small N), not a Monte Carlo correlation estimate` };

  // ================= PART B.5: fit OLD's own adaptive-tolerance regression =================
  // Explicit follow-up request: "extend the tolerance mechanism to any
  // checks that need it." OLD has no robust/fragile tier at all today --
  // this builds one, in exactly the same architecture as the already-
  // shipped CANDGROUP_SAFETY_REGRESSIONS (own feature(s), own beta, own
  // worst/second-worst residual, own margin), fit from OLD's own real
  // bare-blind-LOO fail-count response (oldLoyoBare's failingChecks, which
  // by construction only ever contains OLD's fragile checks -- a robust
  // check never appears there).
  function pearson(xs, ys) {
    const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
    return (sxx > 0 && syy > 0) ? sxy / Math.sqrt(sxx * syy) : 0;
  }
  const oldFragileIds = new Set(Object.keys(oldFailTallyBare));
  oldResult.fragileCount = oldFragileIds.size;
  oldResult.robustCount = oldChecks.length - oldFragileIds.size;
  oldResult.fragileCheckIds = Array.from(oldFragileIds).sort();
  oldResult.allCheckIds = oldChecks.map(c => c.id);
  const oldResponseBySeason = {};
  oldLoyoBare.forEach(r => { oldResponseBySeason[r.season] = r.failingChecks.length; });

  const featureNames = Object.keys(perSeason[probedSeasons[0]].oldFeatureGrid);
  const featureScores = featureNames.map(name => {
    const xs = probedSeasons.map(s => perSeason[s].oldFeatureGrid[name]);
    const ys = probedSeasons.map(s => oldResponseBySeason[s]);
    return { name, r: pearson(xs, ys) };
  }).sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  oldResult.featureSearch = featureScores;

  // Full-sample fit for a given feature-name list -- mirrors exactly how
  // CANDGROUP_SAFETY_REGRESSIONS's own beta/worstResidual/margin were
  // produced: fit on all 24 at once (true-by-construction for this layer),
  // with the genuinely blind refit-and-test as the honest check below.
  const OLD_K = 1.3; // only used by the single-pot "what if OLD shipped as ONE combined pot" research proposal below -- NOT the real shipped architecture (see shippedOldPots, read live off the page, for that)
  function fitAndTest(featNames, trainSeasons, testSeason, responseBySeason = oldResponseBySeason, k = OLD_K) {
    const mus = [], sds = [];
    featNames.forEach(name => { const col = trainSeasons.map(s => perSeason[s].oldFeatureGrid[name]); mus.push(mean(col)); sds.push(stdev(col)); });
    const X = trainSeasons.map(s => [1, ...featNames.map((name, j) => (perSeason[s].oldFeatureGrid[name] - mus[j]) / sds[j])]);
    const y = trainSeasons.map(s => responseBySeason[s]);
    const beta = fitOLS(X, y);
    const resid = y.map((yy, i) => yy - dot(beta, X[i])).sort((a, b) => b - a);
    const worst = resid[0], second = resid[1] != null ? resid[1] : worst;
    const margin = (worst - second) * k;
    let out = null;
    if (testSeason != null) {
      const xTest = [1, ...featNames.map((name, j) => (perSeason[testSeason].oldFeatureGrid[name] - mus[j]) / sds[j])];
      const predicted = dot(beta, xTest);
      out = { predicted, T: predicted + worst + margin };
    }
    return { mus, sds, beta, worst, second, margin, out };
  }
  function blindValidate(featNames, responseBySeason = oldResponseBySeason, k = OLD_K) {
    const rows = probedSeasons.map(s0 => {
      const train = probedSeasons.filter(s => s !== s0);
      const { out, worst, second, margin } = fitAndTest(featNames, train, s0, responseBySeason, k);
      const actual = responseBySeason[s0];
      // k needed to have pushed T up to actual for THIS fold alone, holding
      // predicted/worst/second fixed (how much margin-inflation it would
      // take to rescue just this one season) -- only meaningful when
      // worst>second (margin can grow); reported null otherwise.
      const kNeeded = (worst > second) ? (actual - out.predicted - worst) / (worst - second) : null;
      return { season: s0, predicted: out.predicted, worst, second, margin, T: out.T, actual, holds: actual <= out.T, kNeeded };
    });
    return { nHolds: rows.filter(r => r.holds).length, nTotal: rows.length, rows };
  }
  // Generic forward-selection search (best single feature, then a second if
  // it genuinely helps the BLIND validation) against an arbitrary response
  // variable -- reused below to test whether splitting OLD's checks into
  // smaller families (shipped as separate sub-stacks, each with its OWN
  // tolerance fit to its OWN narrower response) does better than one
  // combined fit over all 349 checks at once.
  function searchBestRegression(responseBySeason) {
    const scores = featureNames.map(name => {
      const xs = probedSeasons.map(s => perSeason[s].oldFeatureGrid[name]);
      const ys = probedSeasons.map(s => responseBySeason[s]);
      return { name, r: pearson(xs, ys) };
    }).sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    let featNames = [scores[0].name];
    let best = blindValidate(featNames, responseBySeason);
    for (const cand of scores.slice(1, 15)) {
      const trial = blindValidate([scores[0].name, cand.name], responseBySeason);
      if (trial.nHolds > best.nHolds) { featNames = [scores[0].name, cand.name]; best = trial; }
    }
    return { featNames, best, topScore: scores[0] };
  }

  // Try the best single feature, then forward-select a second feature
  // (from the rest of the grid) if it genuinely improves the BLIND
  // validation -- not just the in-sample fit, which a second feature can
  // always improve trivially.
  let bestFeatNames = [featureScores[0].name];
  let bestValidation = blindValidate(bestFeatNames);
  for (const cand of featureScores.slice(1, 15)) {
    const trial = blindValidate([featureScores[0].name, cand.name]);
    if (trial.nHolds > bestValidation.nHolds) { bestFeatNames = [featureScores[0].name, cand.name]; bestValidation = trial; }
  }
  const bestFeatureSpecs = bestFeatNames.map(name => OLD_FEATURE_GRID[featureNames.indexOf(name)]);

  const shippedFit = fitAndTest(bestFeatNames, probedSeasons, null);
  oldResult.proposedRegression = {
    features: bestFeatureSpecs, correlations: bestFeatNames.map(n => featureScores.find(f => f.name === n).r),
    mean: shippedFit.mus, std: shippedFit.sds, beta: shippedFit.beta,
    worstResidual: shippedFit.worst, secondWorstResidual: shippedFit.second, k: OLD_K,
    note: 'full-sample fit, ready to paste into docs/simulator.html as OLD_SAFETY_REGRESSION -- see the genuinely blind validation below for whether it actually generalizes',
  };

  // Genuinely blind 24-fold validation of this NEW regression (refit from
  // 23, tested on the season it excluded) -- same honesty standard as
  // everything else in this report.
  const oldRegNHolds = bestValidation.nHolds;
  oldResult.regressionValidation = {
    nHolds: oldRegNHolds, nTotal: bestValidation.nTotal, rate: oldRegNHolds / bestValidation.nTotal,
    ci95: wilson95(oldRegNHolds, bestValidation.nTotal),
    failingSeasons: bestValidation.rows.filter(r => !r.holds).map(r => ({ season: r.season, actual: r.actual, T: Math.round(r.T * 1000) / 1000 })),
    rows: bestValidation.rows,
  };

  // What survival would look like if OLD actually shipped this (true-by-
  // construction by design, same as every other shipped margin on this
  // page -- reported for completeness, not a substitute for the blind test).
  oldResult.shippedClaim = probedSeasons.every(s => {
    const xTest = [1, ...bestFeatNames.map((name, j) => (perSeason[s].oldFeatureGrid[name] - shippedFit.mus[j]) / shippedFit.sds[j])];
    const T = dot(shippedFit.beta, xTest) + shippedFit.worst + shippedFit.margin;
    return oldResponseBySeason[s] <= T;
  }) ? '24/24 by construction' : 'WARNING: shipped fit does not even cover every historical season -- do not ship as-is';

  // ================= PART B.6: would splitting OLD into separate families/stacks help? =================
  // Explicit follow-up question: 2011's 71 blind-bare failures are heavily
  // concentrated (51 of 71 are combined229, 27 of THOSE specifically at the
  // National-Championship-pair cohort) -- does fitting each family its OWN
  // tolerance regression (as if shipped as its own separate sub-stack) do
  // meaningfully better than one combined fit over all 349 checks at once?
  const failingSetBySeason = {};
  oldLoyoBare.forEach(r => { failingSetBySeason[r.season] = new Set(r.failingChecks); });
  function familyResponse(predicate) {
    const out = {};
    for (const s of probedSeasons) out[s] = [...failingSetBySeason[s]].filter(predicate).length;
    return out;
  }
  const FAMILY_SPLITS = {
    'combined229 (all cohorts)': id => id.startsWith('combined229:'),
    'combined229:NC only': id => id.startsWith('combined229:NC:'),
    'combined229 (R32/S16/E8/FF, no NC)': id => id.startsWith('combined229:') && !id.startsWith('combined229:NC:'),
    'everything except combined229': id => !id.startsWith('combined229:'),
    'group + interaction + p17 (no combined229, no champExtra)': id => !id.startsWith('combined229:') && !id.startsWith('champExtra:'),
  };
  oldResult.familySplitExperiment = {};
  for (const [label, pred] of Object.entries(FAMILY_SPLITS)) {
    const resp = familyResponse(pred);
    const { featNames, best, topScore } = searchBestRegression(resp);
    const resp2011 = resp[2011];
    oldResult.familySplitExperiment[label] = {
      checkCount: oldChecks.filter(c => pred(c.id)).length,
      bestFeature: featNames, topCorrelation: topScore.r,
      nHolds: best.nHolds, nTotal: best.nTotal, rate: best.nHolds / best.nTotal,
      failingSeasons: best.rows.filter(r => !r.holds).map(r => r.season),
      response2011: resp2011,
    };
  }
  // Combined "both halves together" check: if combined229 and
  // everything-else EACH get their own tolerance and T, does the UNION of
  // both halves' own genuinely-blind pass/fail (per season) do better than
  // the single joint fit above? A season only "holds" under the split if
  // BOTH halves independently hold that season blind.
  {
    const c229 = oldResult.familySplitExperiment['combined229 (all cohorts)'];
    const rest = oldResult.familySplitExperiment['everything except combined229'];
    const c229Fail = new Set(c229.failingSeasons), restFail = new Set(rest.failingSeasons);
    const unionFail = probedSeasons.filter(s => c229Fail.has(s) || restFail.has(s));
    oldResult.familySplitExperiment['BOTH HALVES SPLIT (combined229 + everything-else, separately tolerant)'] = {
      nHolds: probedSeasons.length - unionFail.length, nTotal: probedSeasons.length,
      rate: (probedSeasons.length - unionFail.length) / probedSeasons.length,
      failingSeasons: unionFail,
      note: 'a season holds only if BOTH halves independently pass their own blind tolerance test -- the real combined answer for shipping them as two separate stacks',
    };
  }

  // ================= PART B.7: shippable full-sample regressions for a TWO-POT split of OLD =================
  // Explicit user request: keep OLD as one stack, but give it two separate
  // tolerance pots -- the 142 group+interaction+p17 checks (24/24 on their
  // own, PART B.6) get their OWN regression, separate from combined229's
  // 207 checks (which keep the existing shipped OLD_SAFETY_REGRESSION,
  // still 23/24). Produces the exact numbers to paste into
  // docs/simulator.html for BOTH pots, same methodology/format as the
  // single combined fit above (full-sample fit for shipping, genuinely
  // blind validation for the honesty check).
  // Real shipped k per pot (read live off the page above) -- NOT the
  // search/proposal default OLD_K. This is the one change that actually
  // matters: every number downstream of oldResult.combined229Pot /
  // oldResult.groupInteractionP17Pot now reflects what's genuinely shipped
  // in docs/simulator.html today, not whatever k this script's own search
  // happened to default to when it was first written.
  const POT_SHIPPED_K = {
    combined229Pot: shippedOldPots.combined229.k,
    groupInteractionP17Pot: shippedOldPots.groupfam.k,
  };
  for (const [label, key] of [
    ['combined229 (all cohorts)', 'combined229Pot'],
    ['group + interaction + p17 (no combined229, no champExtra)', 'groupInteractionP17Pot'],
  ]) {
    const pred = FAMILY_SPLITS[label];
    const resp = familyResponse(pred);
    const { featNames } = searchBestRegression(resp);
    const featSpecs = featNames.map(name => OLD_FEATURE_GRID[featureNames.indexOf(name)]);
    const corrs = featNames.map(name => {
      const xs = probedSeasons.map(s => perSeason[s].oldFeatureGrid[name]);
      const ys = probedSeasons.map(s => resp[s]);
      return pearson(xs, ys);
    });
    const shippedK = POT_SHIPPED_K[key];
    const fit = fitAndTest(featNames, probedSeasons, null, resp, shippedK);
    const validation = blindValidate(featNames, resp, shippedK);
    oldResult[key] = {
      checkIdPredicate: label,
      checkCount: oldChecks.filter(c => pred(c.id)).length,
      regression: {
        features: featSpecs, correlations: corrs,
        mean: fit.mus, std: fit.sds, beta: fit.beta,
        worstResidual: fit.worst, secondWorstResidual: fit.second, k: shippedK,
      },
      regressionValidation: {
        nHolds: validation.nHolds, nTotal: validation.nTotal, rate: validation.nHolds / validation.nTotal,
        failingSeasons: validation.rows.filter(r => !r.holds).map(r => ({ season: r.season, actual: r.actual, T: Math.round(r.T * 1000) / 1000, kNeeded: r.kNeeded })),
        rows: validation.rows,
      },
    };
  }

  // The REAL, currently-shipped OLD tolerance is the JOINT of both pots --
  // a season only holds if BOTH combined229Pot AND groupInteractionP17Pot
  // hold it, each at its own real shipped k (not the single-pot proposal's
  // OLD_K default). This is the authoritative "is OLD's adaptive tolerance
  // actually working, as shipped, right now" answer -- everything else
  // (oldResult.regressionValidation / proposedRegression) is the single-pot
  // "what if OLD shipped as ONE pot instead" research exploration that
  // predates the two-pot split and should never again be reported as "now
  // shipped".
  {
    const c229Rows = {}, gfamRows = {};
    oldResult.combined229Pot.regressionValidation.rows.forEach(r => { c229Rows[r.season] = r.holds; });
    oldResult.groupInteractionP17Pot.regressionValidation.rows.forEach(r => { gfamRows[r.season] = r.holds; });
    const rows = probedSeasons.map(s => ({ season: s, holds: !!(c229Rows[s] && gfamRows[s]) }));
    const nHolds = rows.filter(r => r.holds).length;
    oldResult.shippedTolerance = {
      nHolds, nTotal: rows.length, rate: nHolds / rows.length, ci95: wilson95(nHolds, rows.length),
      failingSeasons: rows.filter(r => !r.holds).map(r => r.season),
      rows,
      note: 'joint of combined229Pot (k=' + POT_SHIPPED_K.combined229Pot + ') AND groupInteractionP17Pot (k=' + POT_SHIPPED_K.groupInteractionP17Pot + '), both read live from docs/simulator.html -- the real currently-shipped answer, not the single-pot research proposal below.',
    };
  }

  // ================= PART C: research stacks -- genuine blind-LOO re-fit of CANDGROUP_SAFETY_REGRESSIONS =================
  // For a given candidate, does season s0's REAL value fail the BARE
  // worst-of-(other 23) cutoff? This is the genuinely-informative quantity
  // this project's own established methodology (loo_pad_methodology_
  // 2026_phase52 / "robust_fragile_safety_scheme_2026_phase56") is built
  // from -- "the cutoff implied by the other 23 seasons", not the shipped,
  // already-padded cutoff (which is true-by-construction and therefore has
  // ZERO failures against every real season by definition, no matter which
  // candidate -- using that as the response variable, as an earlier version
  // of this script mistakenly did, produces an all-zero response with no
  // real variance to test, and a vacuous "24/24 validated" result that
  // isn't actually measuring anything).
  function candFailsBareLoyo(c, s0) {
    const heldVal = perSeason[s0].candRaw[c._idx];
    if (heldVal == null) return false;
    const train = probedSeasons.filter(s => s !== s0).map(s => perSeason[s].candRaw[c._idx]);
    const cutoffBare = loyoCutoff(train, c.direction, false);
    if (cutoffBare == null) return false;
    return c.direction === 'ceiling' ? heldVal > cutoffBare : heldVal < cutoffBare;
  }

  function refitBlindLoo(stackKey, fragileCands) {
    const spec = SAFETY_SPECS[stackKey];
    const nFeat = spec.features.length;
    const responseBySeason = {}, featBySeason = {};
    for (const s of probedSeasons) {
      responseBySeason[s] = fragileCands.reduce((n, c) => n + (candFailsBareLoyo(c, s) ? 1 : 0), 0);
      featBySeason[s] = perSeason[s].features[stackKey];
    }
    const rows = [];
    for (const s0 of probedSeasons) {
      const train = probedSeasons.filter(s => s !== s0);
      const means = [], stds = [];
      for (let j = 0; j < nFeat; j++) {
        const col = train.map(s => featBySeason[s][j]);
        means.push(mean(col)); stds.push(stdev(col));
      }
      const Xtrain = train.map(s => [1, ...featBySeason[s].map((f, j) => (f - means[j]) / stds[j])]);
      const ytrain = train.map(s => responseBySeason[s]);
      let beta;
      try { beta = fitOLS(Xtrain, ytrain); } catch (e) { rows.push({ season: s0, error: String(e.message) }); continue; }
      const predTrain = Xtrain.map(row => dot(beta, row));
      const residTrain = ytrain.map((y, i) => y - predTrain[i]).sort((a, b) => b - a);
      const worst = residTrain[0], second = residTrain[1] != null ? residTrain[1] : worst;
      const margin = (worst - second) * spec.k;
      const xHeld = [1, ...featBySeason[s0].map((f, j) => (f - means[j]) / stds[j])];
      const predHeld = dot(beta, xHeld);
      const T = predHeld + worst + margin;
      const actual = responseBySeason[s0];
      rows.push({ season: s0, predicted: predHeld, worstTrainResidual: worst, secondTrainResidual: second, margin, T, actual, holds: actual <= T });
    }
    const valid = rows.filter(r => !r.error);
    const nHolds = valid.filter(r => r.holds).length;
    return {
      fragileCandidateCount: fragileCands.length,
      nHolds, nTotal: valid.length,
      rate: valid.length ? nHolds / valid.length : null,
      ci95: wilson95(nHolds, valid.length),
      inSampleShippedClaim: '24/24 (by construction -- the shipped regression is fit on all seasons at once, so it always reproduces 100% on itself; this blind re-fit is the honest comparison)',
      failingSeasons: valid.filter(r => !r.holds).map(r => ({ season: r.season, actual: r.actual, T: Math.round(r.T * 1000) / 1000 })),
      rows: valid,
    };
  }

  candidates.forEach((c, i) => { c._idx = i; });
  const posNeutralCands = candidates.filter(c => c._cat !== 'negative');
  const allCands = candidates;
  const pnFragile = posNeutralCands.filter(c => c.robust === false);
  const alFragile = allCands.filter(c => c.robust === false);
  const pnLoo = refitBlindLoo('old_pos_neutral', pnFragile);
  const alLoo = refitBlindLoo('old_all', alFragile);

  // ================= PART C.4: ship combined229 INTO the research pool instead? =================
  // Explicit follow-up: rather than giving combined229 its OWN separate
  // tolerance (PART B.6, still 23/24 alone), what if its 207 checks were
  // moved into old_pos_neutral/old_all's EXISTING candidate pool and given
  // ONE shared fragile tally/regression together with those candidates
  // (which already validate 24/24 on their own) -- same idea as the user's
  // "ship them to old_pos/old_all" question. Tests the MERGED response
  // (combined229's own per-season fragile-fail count + that stack's
  // existing research-candidate fragile-fail count) against the same
  // feature grid, genuinely blind.
  const combined229FailCount = familyResponse(id => id.startsWith('combined229:'));
  const pnActualBySeason = {}; pnLoo.rows.forEach(r => { pnActualBySeason[r.season] = r.actual; });
  const alActualBySeason = {}; alLoo.rows.forEach(r => { alActualBySeason[r.season] = r.actual; });
  oldResult.shipToResearchPoolExperiment = {};
  for (const [label, baseActual] of [['old_pos_neutral (merged with combined229)', pnActualBySeason], ['old_all (merged with combined229)', alActualBySeason]]) {
    const merged = {};
    for (const s of probedSeasons) merged[s] = (baseActual[s] || 0) + combined229FailCount[s];
    const { featNames, best, topScore } = searchBestRegression(merged);
    oldResult.shipToResearchPoolExperiment[label] = {
      bestFeature: featNames, topCorrelation: topScore.r,
      nHolds: best.nHolds, nTotal: best.nTotal, rate: best.nHolds / best.nTotal,
      failingSeasons: best.rows.filter(r => !r.holds).map(r => r.season),
      response2011: merged[2011],
    };
  }
  // Narrower version of the same idea: move ONLY the 71 checks that actually
  // fail in 2011 (not all 207 of combined229 -- the other 136 combined229
  // checks fail elsewhere and may just be diluting things) into each
  // existing research pool, and see if that targeted move does better than
  // moving the whole combined229 family.
  const old2011TroublemakerIds = new Set(oldResult.allCheckIds.filter(id => (failingSetBySeason[2011] || new Set()).has(id)));
  const old2011TroublemakerFailCount = familyResponse(id => old2011TroublemakerIds.has(id));
  oldResult.shipOnlyTroublemakersExperiment = {};
  for (const [label, baseActual] of [['old_pos_neutral (merged with ONLY the 71 2011-troublemakers)', pnActualBySeason], ['old_all (merged with ONLY the 71 2011-troublemakers)', alActualBySeason]]) {
    const merged = {};
    for (const s of probedSeasons) merged[s] = (baseActual[s] || 0) + old2011TroublemakerFailCount[s];
    const { featNames, best, topScore } = searchBestRegression(merged);
    oldResult.shipOnlyTroublemakersExperiment[label] = {
      checkCount: old2011TroublemakerIds.size, bestFeature: featNames, topCorrelation: topScore.r,
      nHolds: best.nHolds, nTotal: best.nTotal, rate: best.nHolds / best.nTotal,
      failingSeasons: best.rows.filter(r => !r.holds).map(r => r.season),
      response2011: merged[2011],
    };
  }

  // ================= PART C.4c: does grouping checks BY WHICH SEASON THEY CORRELATE TO (finer, not coarser) ever help? =================
  // Direct test of "group by correlation, own tolerance per group," taken to
  // its logical conclusion: since every OLD check is either robust (0/24)
  // or fails in EXACTLY one historical season (never more), the finest
  // possible "correlation grouping" is just: bucket checks by which single
  // season is their one failure point. Test what that buys you.
  const checkFailSeason = {};
  for (const s of probedSeasons) for (const id of failingSetBySeason[s]) checkFailSeason[id] = s;
  // (a) The naive, most tempting version: quarantine 2011's troublemakers
  // into their own dedicated pot, away from everything else.
  const isolate2011Ids = new Set(oldResult.allCheckIds.filter(id => checkFailSeason[id] === 2011));
  const restOfOldIds = new Set(oldResult.allCheckIds.filter(id => checkFailSeason[id] !== 2011));
  const isolateFit = searchBestRegression(familyResponse(id => isolate2011Ids.has(id)));
  const restFit = searchBestRegression(familyResponse(id => restOfOldIds.has(id)));
  oldResult.isolate2011Experiment = {
    isolatedPot: { checkCount: isolate2011Ids.size, nHolds: isolateFit.best.nHolds, nTotal: isolateFit.best.nTotal, row2011: isolateFit.best.rows.find(r => r.season === 2011) },
    everythingElsePot: { checkCount: restOfOldIds.size, nHolds: restFit.best.nHolds, nTotal: restFit.best.nTotal, row2011: restFit.best.rows.find(r => r.season === 2011) },
  };
  // (b) Taken to its limit: one silo PER distinct failure-season (as fine-
  // grained as "group by correlation" can possibly get). For each silo,
  // find its own weak point(s) under genuine blind validation.
  const seasonsWithFailures = [...new Set(Object.values(checkFailSeason))].sort((a, b) => a - b);
  const perSeasonSilos = {};
  const weakPointUnion = new Set();
  for (const designatedSeason of seasonsWithFailures) {
    const ids = new Set(oldResult.allCheckIds.filter(id => checkFailSeason[id] === designatedSeason));
    const resp = familyResponse(id => ids.has(id));
    const fit = searchBestRegression(resp);
    const failingSeasons = fit.best.rows.filter(r => !r.holds).map(r => r.season);
    failingSeasons.forEach(s => weakPointUnion.add(s));
    perSeasonSilos[designatedSeason] = { checkCount: ids.size, nHolds: fit.best.nHolds, nTotal: fit.best.nTotal, failingSeasons };
  }
  oldResult.perSeasonSiloExperiment = {
    silos: perSeasonSilos,
    totalSilos: seasonsWithFailures.length,
    unionOfAllWeakSeasons: [...weakPointUnion].sort((a, b) => a - b),
    conclusion: `A trial needs every silo to hold at once, so the real failure rate of the fully-partitioned scheme is governed by the UNION of each silo's own weak season(s) -- ${weakPointUnion.size} of ${probedSeasons.length} seasons end up as *someone's* weak point.`,
  };

  // ================= PART C.5: the FULL requested stack, genuinely blind =================
  // The regression validation above (pnLoo/alLoo) only tests whether the
  // fragile-tolerance LAYER generalizes -- it silently assumes the ~349 OLD
  // checks (which this project has never required a research stack to drop
  // -- "OLD + Positive + Neutral" / "OLD + ALL qualifying" both ADD onto the
  // 404-check base, never replace it) and the robust research checks both
  // just hold. Since OLD's own joint AND only held blind in 2/24 seasons
  // (see oldLoyoBare/oldLoyoPadded above), the TRUE full-stack blind-holds
  // rate for both research stacks can never exceed OLD's own rate -- this
  // computes that real, combined number explicitly instead of leaving it
  // implicit. Per held-out season: OLD's checks must hold (bare or padded
  // cutoff, matching the two OLD variants above) AND every ROBUST research
  // check for this stack must pass the real season's own outcome (robust
  // candidates' shipped cutoffs already carry a genuine LOO-derived pad --
  // see loo_pad_methodology_2026_phase52 -- so this is itself not circular)
  // AND the season's actual fragile-check-failure count must be within the
  // blind-refit tolerance T computed above.
  const oldToleranceHoldsBySeason = {};
  oldResult.shippedTolerance.rows.forEach(r => { oldToleranceHoldsBySeason[r.season] = r.holds; });
  function fullStackLoyo(stackCands, loo) {
    const robustCands = stackCands.filter(c => c.robust !== false);
    const rowsBySeason = {};
    loo.rows.forEach(r => { rowsBySeason[r.season] = r; });
    const bareResults = [], paddedResults = [], tolerantResults = [];
    for (const s0 of probedSeasons) {
      const oldBare = oldLoyoBare.find(r => r.season === s0).holds;
      const oldPadded = oldLoyoPadded.find(r => r.season === s0).holds;
      const oldTolerant = oldToleranceHoldsBySeason[s0] !== undefined ? oldToleranceHoldsBySeason[s0] : oldPadded;
      const robustOk = robustCands.every(c => perSeason[s0].candPass[c._idx] !== false);
      const fragileRow = rowsBySeason[s0];
      const fragileOk = fragileRow ? fragileRow.holds : true;
      bareResults.push({ season: s0, holds: oldBare && robustOk && fragileOk });
      paddedResults.push({ season: s0, holds: oldPadded && robustOk && fragileOk });
      tolerantResults.push({ season: s0, holds: oldTolerant && robustOk && fragileOk });
    }
    const summarize = (results) => {
      const nHolds = results.filter(r => r.holds).length;
      return { nHolds, nTotal: results.length, rate: nHolds / results.length, ci95: wilson95(nHolds, results.length), failingSeasons: results.filter(r => !r.holds).map(r => r.season) };
    };
    // "tolerant" = OLD enforced with its own new adaptive-tolerance scheme
    // (the one just shipped to docs/simulator.html, OLD_SAFETY_REGRESSION)
    // instead of a flat padded or bare hard-AND -- see PART B.5 above.
    return { bare: summarize(bareResults), padded: summarize(paddedResults), tolerant: summarize(tolerantResults) };
  }
  const pnFullStack = fullStackLoyo(posNeutralCands, pnLoo);
  const alFullStack = fullStackLoyo(allCands, alLoo);

  function statName(c) {
    if (c.kind === 'single') return c.stat || STATS[c.si] || `#${c.si}`;
    if (c.kind === 'pair') return `${STATS[c.a] || c.a} ${c.op === 'product' ? '\u00d7' : '-'} ${STATS[c.b] || c.b}`;
    if (c.kind === 'triple') return `${STATS[c.a] || c.a} \u00d7 ${STATS[c.b] || c.b} \u00d7 ${STATS[c.c] || c.c}`;
    return c.stat || c.kind;
  }
  function thinnestCandidates(cands, n) {
    return cands
      .filter(c => c.loo_pad_2026_phase52 && c.loo_pad_2026_phase52.pad != null)
      .slice()
      .sort((a, b) => a.loo_pad_2026_phase52.pad - b.loo_pad_2026_phase52.pad)
      .slice(0, n)
      .map(c => ({ kind: c.kind, stage: c.stage, label: statName(c), direction: c.direction, category: c.category, robust: c.robust, pad: c.loo_pad_2026_phase52.pad }));
  }

  // ================= PART D: dependence for the two research stacks, via a live Monte Carlo bank =================
  const bank = [];
  const rankMapsBySeason = {}, zMapsBySeason = {};
  for (const season of probedSeasons) {
    await page.selectOption('#yearSelect', { value: String(season) });
    await page.click('#loadYearBtn');
    const { seasonField, trials } = await page.evaluate(({ N, STATS }) => {
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const seasonObj = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const field = seasonObj.regions.flatMap((r, ri) => r.teams.map(t => Object.assign({}, t, { region: ri })));
      const pick = (t) => { const o = { name: t.name }; STATS.forEach(s => { o[s] = t[s]; }); return o; };
      const h = window.__depHarness;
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
        trialsOut.push({ cohorts: { R32: r32, S16: s16, E8: e8, FF: ff, CHAMP: [champ], BRACKET: [...r32, ...s16, ...e8, ...ff] } });
      }
      return { seasonField: field.map(pick), trials: trialsOut };
    }, { N: TRIALS_PER_SEASON, STATS });

    rankMapsBySeason[season] = {}; zMapsBySeason[season] = {};
    STATS.forEach(stat => {
      const finite = seasonField.filter(t => typeof t[stat] === 'number' && isFinite(t[stat]));
      const sorted = finite.slice().sort((a, b) => HIGHER_IS_BETTER[stat] ? b[stat] - a[stat] : a[stat] - b[stat]);
      const rk = new Map(); sorted.forEach((t, i) => rk.set(t.name, i + 1));
      rankMapsBySeason[season][stat] = rk;
      const vals = finite.map(t => t[stat]);
      const mu = mean(vals), sd = stdev(vals);
      const zOf = (v) => HIGHER_IS_BETTER[stat] ? (v - mu) / sd : -(v - mu) / sd;
      const zMap = new Map();
      finite.forEach(t => zMap.set(t.name, zOf(t[stat])));
      zMapsBySeason[season][stat] = zMap;
    });
    trials.forEach(t => { t.season = season; bank.push(t); });
    console.log(`season ${season}: ${trials.length} trials banked (dependence Monte Carlo)`);
  }
  await browser.close();

  const bankSize = bank.length;
  console.log(`Dependence bank size: ${bankSize}`);
  const typedRank = {}, typedZ = {};
  STAGES.forEach(stage => {
    const size = STAGE_SIZES[stage];
    const rArr = new Float64Array(bankSize * size * NSTATS).fill(NaN);
    const zArr = new Float64Array(bankSize * size * NSTATS).fill(NaN);
    for (let t = 0; t < bankSize; t++) {
      const cohort = bank[t].cohorts[stage], season = bank[t].season, base = t * size * NSTATS;
      const n = Math.min(size, cohort.length);
      for (let i = 0; i < n; i++) {
        const teamName = cohort[i].name;
        for (let s = 0; s < NSTATS; s++) {
          const stat = STATS[s];
          const rv = rankMapsBySeason[season][stat].get(teamName), zv = zMapsBySeason[season][stat].get(teamName);
          if (rv != null) rArr[base + i * NSTATS + s] = rv;
          if (zv != null) zArr[base + i * NSTATS + s] = zv;
        }
      }
    }
    typedRank[stage] = rArr; typedZ[stage] = zArr;
  });

  function evalCandidateOnTrial(c, t) {
    if (c.kind === 'single' || c.kind === 'pair' || c.kind === 'triple') {
      const size = STAGE_SIZES[c.stage], base = t * size * NSTATS;
      const rArr = typedRank[c.stage], zArr = typedZ[c.stage];
      let sum = 0, cnt = 0;
      if (c.kind === 'single') {
        const arr = c.transform === 'rank' ? rArr : zArr;
        for (let i = 0; i < size; i++) { const v = arr[base + i * NSTATS + c.si]; if (!isNaN(v)) { sum += v; cnt++; } }
      } else if (c.kind === 'pair') {
        if (c.op === 'product') { for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b]; if (!isNaN(x) && !isNaN(y)) { sum += x * y; cnt++; } } }
        else { for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = zArr[o + c.a], y = zArr[o + c.b]; if (!isNaN(x) && !isNaN(y)) { sum += x - y; cnt++; } } }
      } else {
        for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b], z = rArr[o + c.c]; if (!isNaN(x) && !isNaN(y) && !isNaN(z)) { sum += x * y * z; cnt++; } }
      }
      const mval = cnt ? sum / cnt : null;
      return mval == null ? true : (c.direction === 'ceiling' ? mval <= c.cutoff : mval >= c.cutoff);
    }
    if (c.kind === 'seedcount') {
      const count = bank[t].cohorts[c.stage].filter(x => x.seed === c.seed).length;
      return c.direction === 'ceiling' ? count <= c.cutoff : count >= c.cutoff;
    }
    return true; // path-kind, excluded from this trial-level re-score (matches every other script's treatment)
  }

  function buildBitsets(cands) {
    return cands.map(c => {
      const bs = makeBitset(bankSize);
      for (let t = 0; t < bankSize; t++) setBit(bs, t, evalCandidateOnTrial(c, t));
      return bs;
    });
  }

  const pnBitsets = buildBitsets(posNeutralCands);
  const alBitsets = buildBitsets(allCands);
  const pnRobustBitsets = buildBitsets(posNeutralCands.filter(c => c.robust !== false));
  const alRobustBitsets = buildBitsets(allCands.filter(c => c.robust !== false));

  const result = {
    generatedAt: new Date().toISOString(),
    model: MODEL,
    trialsPerSeason: TRIALS_PER_SEASON,
    dependenceBankSize: bankSize,
    seasonsOnFile: years.length,
    seasonsProbed: probedSeasons.length,
    old: oldResult,
    old_pos_neutral: {
      candidateCount: posNeutralCands.length,
      robustCount: posNeutralCands.filter(c => c.robust !== false).length,
      thinnestMarginCandidates: thinnestCandidates(posNeutralCands, 15),
      loyoRegressionValidation: pnLoo,
      fullStackLoyo: pnFullStack,
      dependence: { all: participationRatio(pnBitsets, bankSize), robustOnly: participationRatio(pnRobustBitsets, bankSize) },
    },
    old_all: {
      candidateCount: allCands.length,
      robustCount: allCands.filter(c => c.robust !== false).length,
      thinnestMarginCandidates: thinnestCandidates(allCands, 15),
      loyoRegressionValidation: alLoo,
      fullStackLoyo: alFullStack,
      dependence: { all: participationRatio(alBitsets, bankSize), robustOnly: participationRatio(alRobustBitsets, bankSize) },
    },
    consoleErrors,
  };
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(result, null, 1));
  console.log(`\nWrote ${OUT_JSON}`);
  console.log(`OLD joint-AND LOYO: bare ${nBareHolds}/${oldLoyoBare.length}, padded ${nPaddedHolds}/${oldLoyoPadded.length}`);
  console.log(`OLD proposed SINGLE-POT tolerance regression (research exploration, NOT what's shipped): features=${oldResult.proposedRegression.features.map(f => `${f.seedA}v${f.seedB}_${f.stat}`).join('+')} r=${oldResult.proposedRegression.correlations.map(r => r.toFixed(3)).join(',')}, blind validation ${oldResult.regressionValidation.nHolds}/${oldResult.regressionValidation.nTotal}`);
  console.log(`OLD's REAL SHIPPED tolerance (joint of both live pots, real k's): ${oldResult.shippedTolerance.nHolds}/${oldResult.shippedTolerance.nTotal} (${(100 * oldResult.shippedTolerance.rate).toFixed(1)}%), failing=${JSON.stringify(oldResult.shippedTolerance.failingSeasons)}`);
  console.log('Family-split experiment (would separate sub-stacks do better?):');
  for (const [label, r] of Object.entries(oldResult.familySplitExperiment)) {
    console.log(`  ${label}: ${r.nHolds}/${r.nTotal} (${(100 * r.rate).toFixed(1)}%)${r.response2011 != null ? `, 2011 response=${r.response2011}` : ''}`);
  }
  console.log('Two-pot split: shippable full-sample regressions for OLD:');
  for (const key of ['combined229Pot', 'groupInteractionP17Pot']) {
    const r = oldResult[key];
    console.log(`  ${key} (${r.checkCount} checks): features=${JSON.stringify(r.regression.features)} corr=${r.regression.correlations.map(c=>c.toFixed(3))}`);
    console.log(`    mean=${JSON.stringify(r.regression.mean)} std=${JSON.stringify(r.regression.std)} beta=${JSON.stringify(r.regression.beta)} worst=${r.regression.worstResidual.toFixed(4)} second=${r.regression.secondWorstResidual.toFixed(4)} k=${r.regression.k}`);
    console.log(`    blind validation: ${r.regressionValidation.nHolds}/${r.regressionValidation.nTotal}, failing=${JSON.stringify(r.regressionValidation.failingSeasons)}`);
  }
  console.log('Ship combined229 into the research pool experiment:');
  for (const [label, r] of Object.entries(oldResult.shipToResearchPoolExperiment)) {
    console.log(`  ${label}: ${r.nHolds}/${r.nTotal} (${(100 * r.rate).toFixed(1)}%), feature=${r.bestFeature.join('+')}, failing=${JSON.stringify(r.failingSeasons)}`);
  }
  console.log('Ship ONLY the 71 2011-troublemakers (not all of combined229) into the research pool:');
  for (const [label, r] of Object.entries(oldResult.shipOnlyTroublemakersExperiment)) {
    console.log(`  ${label}: ${r.nHolds}/${r.nTotal} (${(100 * r.rate).toFixed(1)}%), feature=${r.bestFeature.join('+')}, failing=${JSON.stringify(r.failingSeasons)}`);
  }
  console.log('Isolate-2011 experiment (quarantine the troublemakers into their own pot):');
  console.log(`  isolated 2011-only pot (${oldResult.isolate2011Experiment.isolatedPot.checkCount} checks): ${oldResult.isolate2011Experiment.isolatedPot.nHolds}/${oldResult.isolate2011Experiment.isolatedPot.nTotal}, 2011 row: T=${oldResult.isolate2011Experiment.isolatedPot.row2011.T.toFixed(2)} actual=${oldResult.isolate2011Experiment.isolatedPot.row2011.actual} holds=${oldResult.isolate2011Experiment.isolatedPot.row2011.holds}`);
  console.log(`  everything-else pot (${oldResult.isolate2011Experiment.everythingElsePot.checkCount} checks): ${oldResult.isolate2011Experiment.everythingElsePot.nHolds}/${oldResult.isolate2011Experiment.everythingElsePot.nTotal}`);
  console.log(`Per-season silo experiment (${oldResult.perSeasonSiloExperiment.totalSilos} silos, finest possible grouping-by-correlation):`);
  for (const [season, s] of Object.entries(oldResult.perSeasonSiloExperiment.silos)) {
    console.log(`  silo ${season} (${s.checkCount} checks): ${s.nHolds}/${s.nTotal}, own weak season(s)=${JSON.stringify(s.failingSeasons)}`);
  }
  console.log(`  => union of weak seasons across all silos: ${JSON.stringify(oldResult.perSeasonSiloExperiment.unionOfAllWeakSeasons)}`);
  console.log(`old_pos_neutral fragile-tolerance regression alone: ${pnLoo.nHolds}/${pnLoo.nTotal}`);
  console.log(`old_all fragile-tolerance regression alone: ${alLoo.nHolds}/${alLoo.nTotal}`);
  console.log(`old_pos_neutral FULL STACK (OLD + robust + fragile-tolerance): bare ${pnFullStack.bare.nHolds}/${pnFullStack.bare.nTotal}, padded ${pnFullStack.padded.nHolds}/${pnFullStack.padded.nTotal}, tolerant (real shipped OLD tolerance) ${pnFullStack.tolerant.nHolds}/${pnFullStack.tolerant.nTotal}`);
  console.log(`old_all FULL STACK (OLD + robust + fragile-tolerance): bare ${alFullStack.bare.nHolds}/${alFullStack.bare.nTotal}, padded ${alFullStack.padded.nHolds}/${alFullStack.padded.nTotal}, tolerant (real shipped OLD tolerance) ${alFullStack.tolerant.nHolds}/${alFullStack.tolerant.nTotal}`);
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
