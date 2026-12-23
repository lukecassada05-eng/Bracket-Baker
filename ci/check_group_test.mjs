// Check-group stacking test.
//
// Explicit request, following the check/filter sweep (check_filter_sweep.mjs)
// and the conversation about why a true-by-construction, non-vacuous,
// non-redundant check can still hurt backtested accuracy: structure the
// sweep's ~1,400 qualifying-but-unshipped candidates into three labeled
// groups --
//   POSITIVE      (734): overallAccDelta > 0
//   NEUTRAL/SHAKY (1):   overallAccDelta == 0 -- listed as shaky, same
//                        meaning this page's existing 9 SHAKY checks carry
//                        (true-by-construction + non-vacuous + non-redundant,
//                        no measured accuracy benefit either way)
//   NEGATIVE      (665): overallAccDelta < 0
// (see ci/candidate_groups.json for the exact membership and the
// non-redundant bar used: >=15% incremental rejection for the structural
// stages, >=0.3% for champion/champion-path -- this page's own established
// thresholds from Phases 15/19) -- then test three STACKS against the
// Golden model:
//   OLD                 : the 402 checks already shipped on this page, alone
//   OLD + POSITIVE + NEUTRAL : + the 735 candidates with no measured downside
//   OLD + ALL           : + all 1,400 qualifying candidates, negative ones included
// for both (a) round-by-round/overall accuracy and (b) how much each stack
// shrinks the space of possible brackets -- answered directly and cheaply by
// sampling raw, unweighted 50/50-coin-flip brackets (this page's own
// "fair-coin bracket-space funnel" idea, winProbFairCoin()/simulateOnce()/
// passesBracketRealism()) rather than by retry-until-pass, since the
// question here is "what fraction of all possible brackets clear this
// stack," not "how expensive is it to find one that does."
//
// METHODOLOGY NOTE, same honesty standard as check_filter_sweep.mjs: the
// Golden-model accuracy numbers here are a DISCARD-only proxy -- one bank of
// trials, already passing the existing 402 checks, generated once per
// season, then progressively re-filtered by each stack's ADDITIONAL
// candidates (a rejected trial is dropped, never re-rolled). This is
// explicitly an exploratory/diagnostic measurement (the conversation this
// script answers was about characterizing which checks fight the model, not
// about deciding what to ship), not a live-retry-validated shipping
// decision -- stacking 735 or 1,400 more ANDed conditions onto the real
// three-layer retry engine would very likely blow retry cost up far past
// what Phase 29's mere 5 additions already cost (2023 alone went from 139 to
// 793 avg extra tries/trial for just 5 checks); nothing here is a
// recommendation to actually ship any of these 1,400 candidates.
//
// MEMORY NOTE: an earlier version of this script kept every trial's full
// ~121-team, 16-stat cohort breakdown in a per-trial JS object, for every
// trial, for all 23 seasons, before building typed rank/z arrays at the
// end. That grew Node's RSS by roughly 450MB/season in testing (projected
// ~10GB+ by season 23 -- more than this sandbox's, and a default
// ubuntu-latest GitHub Actions runner's, available RAM). Fixed for the
// GOLDEN bank by building its typed rank/z/seed arrays INCREMENTALLY, one
// season at a time, into pre-sized global buffers (the golden bank must
// still be RETAINED, since all 3 stacks re-filter the same bank).
//
// FAIR-COIN trials don't need that retention at all -- they're only ever
// used to produce a handful of running counts (how many pass the existing
// 402, how many pass each stack's additions, how many pass both), never
// re-read after that. So fair-coin trials are scored ONLINE, immediately
// after generation, directly against each stack's candidate list using
// plain per-trial {name, seed} lookups against the season's rank/z Maps
// (candidatePassesDirect/trialPassesGroupDirect below) -- nothing about a
// fair-coin trial is ever stored beyond a few running integers. This makes
// FAIRCOIN_TRIALS_PER_SEASON's memory cost O(1) regardless of its size, so
// it can be scaled up for a tighter universe-size estimate without the
// quadratic-in-trial-count RAM growth the old typed-array approach had.
//
// Usage: node ci/check_group_test.mjs <goldenTrialsPerSeason> <fairCoinTrialsPerSeason> <outJson> <outPdf> [page.html] [groupsJson]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_TRIALS_PER_SEASON = parseInt(process.argv[2] || '1000', 10);
// Default bumped from 1,500 to 50,000/season (1,150,000 total): the
// validated run at 1,500/season found only ~1 raw fair-coin bracket out of
// 34,500 clearing even the existing 402 checks alone -- not enough to
// estimate that base rate with any precision (a Poisson count of 1 has
// ~100% relative error). ~50,000/season should land roughly 25-35
// existing-402 survivors given that observed ~1-in-34,500 rate, enough for
// a meaningfully tighter "estimated brackets remaining out of 2^63" figure.
// Safe to scale this far because of the streaming-score fix below (fair-coin
// trials are no longer retained in memory at all, so this number is bounded
// by wall-clock time, not RAM).
const FAIRCOIN_TRIALS_PER_SEASON = parseInt(process.argv[3] || '50000', 10);
const OUT_JSON = process.argv[4] || 'check_group_test_results.json';
const OUT_PDF = process.argv[5] || 'check_group_test_report.pdf';
const PAGE_PATH = process.argv[6] || path.join(__dirname, '..', 'docs', 'simulator.html');
const GROUPS_PATH = process.argv[7] || path.join(__dirname, 'candidate_groups.json');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo'];
const NSTATS = STATS.length;
const REGION_STAGES = ['R32', 'S16', 'E8', 'FF'];
const STAGES = [...REGION_STAGES, 'CHAMP', 'BRACKET'];
const STAGE_SIZES = { R32: 32, S16: 16, E8: 8, FF: 4, CHAMP: 1, BRACKET: 60 };
const ROUND_LABELS = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite 8', 'Final Four', 'Championship'];
const ANTI_CHALK_STAGES = ['S16', 'E8', 'FF'];

function mean(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }
function stdev(arr) { const m = mean(arr); return Math.sqrt(mean(arr.map(x => (x - m) ** 2))); }
function rankMap(teams, stat, higherBetter) {
  const finite = teams.filter(t => typeof t[stat] === 'number' && isFinite(t[stat]));
  const sorted = finite.slice().sort((a, b) => higherBetter ? b[stat] - a[stat] : a[stat] - b[stat]);
  const m = new Map();
  sorted.forEach((t, i) => m.set(t.name, i + 1));
  return m;
}
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true,
};

// ----------------------------------------------------------------- groups
const groupsFile = JSON.parse(fs.readFileSync(GROUPS_PATH, 'utf8'));
const G = groupsFile.groups;
const STACKS = [
  { key: 'old', label: 'OLD (402 shipped checks only)', candidates: [] },
  { key: 'old_pos_neutral', label: 'OLD + POSITIVE + NEUTRAL/SHAKY (402 + 735)', candidates: [...G.positive, ...G.neutral_shaky] },
  { key: 'old_all', label: 'OLD + ALL qualifying (402 + 1,400, negative included)', candidates: [...G.positive, ...G.neutral_shaky, ...G.negative] },
];
console.log(STACKS.map(s => `${s.key}: +${s.candidates.length} candidates`).join(', '));

// -------------------------------------------------------- the IIFE closer
const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';
function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count}`);
  const inject = `\n  window.__groupHarness = { currentProbFn, simulateFilteredSim, buildTrialRecord, computeTrialScore, simulateOnce, winProbFairCoin, passesBracketRealism };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `group_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

// Minimal per-trial cohort shape returned from the page: just {name, seed}
// per team per stage -- enough to resolve a rank/z lookup by name against
// this season's maps, or a direct seed-count check, without ever returning
// (or retaining) the full 16-stat team records per trial.
const COHORT_EVAL_HELPERS = `
  function pickMini(t) { return { name: t.name, seed: t.seed }; }
  function cohortsFromSim(sim) {
    const r32 = sim.regionOut.flatMap(r => r.round64.map(pickMini));
    const s16 = sim.regionOut.flatMap(r => r.round32.map(pickMini));
    const e8 = sim.regionOut.flatMap(r => r.sweet16.map(pickMini));
    const ff = sim.regionOut.map(r => pickMini(r.finalFourTeam));
    const champ = pickMini(sim.champion);
    return { R32: r32, S16: s16, E8: e8, FF: ff, CHAMP: [champ], BRACKET: [...r32, ...s16, ...e8, ...ff] };
  }
`;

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
  // BUG FIX: every other CI script in this repo (check_filter_sweep.mjs,
  // per_season_backtest.mjs, custom_routing_backtest.mjs) checks this box
  // right after picking the model -- it gates `filterChampionProfile`
  // (default false, docs/simulator.html line ~5026), which in turn gates
  // whether simulateFilteredSim() enforces the 18 champion-profile checks
  // at all. This script's first version omitted it, so its "OLD (402
  // checks)" baseline was actually only enforcing ~384 checks -- producing
  // a noticeably lower accuracy than the real, fully-filtered system (this
  // is what the user caught: "why was the original accuracy at 56%, I
  // thought it was already at 60ish").
  await page.check('#profileFilterToggle');

  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => o.value));
  const nSeasons = years.length;

  // Each page.evaluate call that returns thousands of trial objects showed
  // up as an intermittent renderer crash ("Execution context was destroyed,
  // most likely because of a navigation") once NF got into the thousands --
  // almost certainly a CDP-serialization/memory spike from one giant return
  // payload, not a real navigation. Fix: chunk both golden and fair-coin
  // generation into small batches, each its own evaluate() call.
  const GOLDEN_CHUNK = 200;
  const FAIRCOIN_CHUNK = 500;

  // ---------------------------------------------------- pre-sized buffers
  // Upper bound: GOLDEN_TRIALS_PER_SEASON may drop a few null-score trials,
  // so golden* arrays are allocated at the upper bound and trimmed to the
  // actual fill count (goldenCount) at the end. Fair-coin trials are scored
  // online (see MEMORY NOTE above) and need no array allocation at all.
  const goldenCap = GOLDEN_TRIALS_PER_SEASON * nSeasons;

  function allocTyped(cap) {
    const typedRank = {}, typedZ = {}, typedSeed = {};
    STAGES.forEach(stage => {
      const n = cap * STAGE_SIZES[stage] * NSTATS;
      typedRank[stage] = new Float64Array(n).fill(NaN);
      typedZ[stage] = new Float64Array(n).fill(NaN);
    });
    // seedcount/pooledAntiChalk candidates among the current 1,400 only
    // target BRACKET, but every stage is covered here defensively in case
    // a future candidate_groups.json adds one at another stage -- the
    // extra Float64Arrays are tiny next to the rank/z buffers above.
    STAGES.forEach(stage => {
      typedSeed[stage] = new Float64Array(cap * STAGE_SIZES[stage]).fill(NaN);
    });
    return { typedRank, typedZ, typedSeed };
  }
  const goldenTyped = allocTyped(goldenCap);
  const goldenScoreCorrect = new Float64Array(goldenCap * 6);
  const goldenScoreTotal = new Float64Array(goldenCap * 6);
  let goldenCount = 0;

  // ---------------------------------------- fair-coin running counters
  // One set of counters shared across the whole run (not per-season) --
  // updated online as each fair-coin trial is scored, never revisited.
  let fcCount = 0;
  let fcBaseSurvivors = 0; // passes the existing 402 alone
  const fcAddedAloneSurvivors = STACKS.map(() => 0); // passes this stack's ADDED candidates alone
  const fcJointSurvivors = STACKS.map(() => 0); // passes existing 402 AND this stack's added candidates

  // Direct (non-typed-array) candidate evaluator for a single fair-coin
  // trial's minimal {name, seed} cohorts -- mirrors candidatePasses/
  // trialPassesGroup below exactly, just reading straight from this
  // season's rank/z Maps by team name instead of a retained global typed
  // array, since a fair-coin trial is never scored more than once.
  function candidatePassesDirect(c, cohorts, rankMapsSeason, zMapsSeason) {
    if (c.kind === 'single' || c.kind === 'pair' || c.kind === 'triple') {
      const cohort = cohorts[c.stage];
      let sum = 0, cnt = 0;
      if (c.kind === 'single') {
        const map = c.transform === 'rank' ? rankMapsSeason[STATS[c.si]] : zMapsSeason[STATS[c.si]];
        for (const team of cohort) { const v = map.get(team.name); if (v != null) { sum += v; cnt++; } }
      } else if (c.kind === 'pair') {
        const mapA = (c.op === 'product' ? rankMapsSeason : zMapsSeason)[STATS[c.a]];
        const mapB = (c.op === 'product' ? rankMapsSeason : zMapsSeason)[STATS[c.b]];
        for (const team of cohort) {
          const x = mapA.get(team.name), y = mapB.get(team.name);
          if (x != null && y != null) { sum += c.op === 'product' ? x * y : x - y; cnt++; }
        }
      } else {
        const mapA = rankMapsSeason[STATS[c.a]], mapB = rankMapsSeason[STATS[c.b]], mapC = rankMapsSeason[STATS[c.c]];
        for (const team of cohort) {
          const x = mapA.get(team.name), y = mapB.get(team.name), z = mapC.get(team.name);
          if (x != null && y != null && z != null) { sum += x * y * z; cnt++; }
        }
      }
      const m = cnt ? sum / cnt : null;
      return m == null ? true : (c.direction === 'ceiling' ? m <= c.cutoff : m >= c.cutoff);
    }
    if (c.kind === 'seedcount') {
      let count = 0;
      for (const team of cohorts[c.stage]) if (team.seed === c.seed) count++;
      return c.direction === 'ceiling' ? count <= c.cutoff : count >= c.cutoff;
    }
    if (c.kind === 'pooledAntiChalk') {
      let count = 0;
      for (const stage of ANTI_CHALK_STAGES) for (const team of cohorts[stage]) if (team.seed >= 10) count++;
      return count >= c.cutoff;
    }
    if (c.kind === 'path') return true; // see candidatePasses's PATH note below -- same caveat applies here
    return true;
  }
  function trialPassesGroupDirect(candidates, cohorts, rankMapsSeason, zMapsSeason) {
    for (let i = 0; i < candidates.length; i++) {
      if (!candidatePassesDirect(candidates[i], cohorts, rankMapsSeason, zMapsSeason)) return false;
    }
    return true;
  }
  // STACKS are nested (old subset-of old_pos_neutral subset-of old_all), so
  // once a trial fails one stack's candidate list it necessarily fails
  // every later (superset) stack too -- skip re-checking those.
  function scoreFairCoinTrialOnline(passesBase, cohorts, rankMapsSeason, zMapsSeason) {
    fcCount++;
    if (passesBase) fcBaseSurvivors++;
    let failedAlready = false;
    for (let i = 0; i < STACKS.length; i++) {
      const candidates = STACKS[i].candidates;
      const passesAdded = failedAlready ? false
        : (candidates.length === 0 ? true : trialPassesGroupDirect(candidates, cohorts, rankMapsSeason, zMapsSeason));
      if (!passesAdded) failedAlready = true;
      else {
        fcAddedAloneSurvivors[i]++;
        if (passesBase) fcJointSurvivors[i]++;
      }
    }
  }

  // Fold one trial's minimal cohort data into the global typed arrays at
  // global index `t`, using THIS season's rank/z maps (built from the
  // season's full-field stats, not per-trial).
  function foldCohortsIntoTyped(typed, t, cohorts, rankMapsSeason, zMapsSeason) {
    STAGES.forEach(stage => {
      const size = STAGE_SIZES[stage];
      const cohort = cohorts[stage];
      const rArr = typed.typedRank[stage], zArr = typed.typedZ[stage];
      const base = t * size * NSTATS;
      const n = Math.min(size, cohort.length);
      for (let i = 0; i < n; i++) {
        const name = cohort[i].name;
        for (let s = 0; s < NSTATS; s++) {
          const stat = STATS[s];
          const rv = rankMapsSeason[stat].get(name);
          const zv = zMapsSeason[stat].get(name);
          if (rv != null) rArr[base + i * NSTATS + s] = rv;
          if (zv != null) zArr[base + i * NSTATS + s] = zv;
        }
      }
      if (typed.typedSeed[stage]) {
        const sArr = typed.typedSeed[stage];
        const sbase = t * size;
        for (let i = 0; i < n; i++) sArr[sbase + i] = cohort[i].seed;
      }
    });
  }

  for (const yearVal of years) {
    await page.selectOption('#yearSelect', { value: yearVal });
    await page.click('#loadYearBtn');

    const field = await page.evaluate(({ STATS }) => {
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const season = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const pick = (t) => { const o = { name: t.name }; STATS.forEach(s => { o[s] = t[s]; }); return o; };
      return season.regions.flatMap(r => r.teams).map(pick);
    }, { STATS });

    const rankMapsSeason = {}, zMapsSeason = {};
    STATS.forEach(stat => {
      rankMapsSeason[stat] = rankMap(field, stat, HIGHER_IS_BETTER[stat]);
      const vals = field.filter(t => isFinite(t[stat])).map(t => t[stat]);
      const m = mean(vals), sd = stdev(vals) || 1e-9;
      const zOf = (v) => HIGHER_IS_BETTER[stat] ? (v - m) / sd : -(v - m) / sd;
      const zMap = new Map();
      field.forEach(t => { if (isFinite(t[stat])) zMap.set(t.name, zOf(t[stat])); });
      zMapsSeason[stat] = zMap;
    });

    let seasonGolden = 0, seasonFc = 0;
    for (let done = 0; done < GOLDEN_TRIALS_PER_SEASON; done += GOLDEN_CHUNK) {
      const n = Math.min(GOLDEN_CHUNK, GOLDEN_TRIALS_PER_SEASON - done);
      const chunk = await page.evaluate(({ n, helpers }) => {
        eval(helpers); // defines pickMini/cohortsFromSim
        const h = window.__groupHarness;
        const goldenProbFn = h.currentProbFn();
        const out = [];
        for (let i = 0; i < n; i++) {
          const sim = h.simulateFilteredSim(goldenProbFn); // already passes the shipped 402
          const record = h.buildTrialRecord(0, sim.regionOut, sim.ffTeams, sim.sf1Winner, sim.sf2Winner, sim.champion, null, null, goldenProbFn);
          const score = h.computeTrialScore(record);
          if (!score) continue;
          out.push({ score, cohorts: cohortsFromSim(sim) });
        }
        return out;
      }, { n, helpers: COHORT_EVAL_HELPERS });
      for (const trial of chunk) {
        const t = goldenCount;
        foldCohortsIntoTyped(goldenTyped, t, trial.cohorts, rankMapsSeason, zMapsSeason);
        for (let r = 0; r < 6; r++) { goldenScoreCorrect[t * 6 + r] = trial.score.correct[r]; goldenScoreTotal[t * 6 + r] = trial.score.total[r]; }
        goldenCount++;
        seasonGolden++;
      }
    }

    for (let done = 0; done < FAIRCOIN_TRIALS_PER_SEASON; done += FAIRCOIN_CHUNK) {
      const n = Math.min(FAIRCOIN_CHUNK, FAIRCOIN_TRIALS_PER_SEASON - done);
      const chunk = await page.evaluate(({ n, helpers }) => {
        eval(helpers); // defines pickMini/cohortsFromSim
        const h = window.__groupHarness;
        const fcProbFn = h.winProbFairCoin;
        const out = [];
        for (let i = 0; i < n; i++) {
          const sim = h.simulateOnce(fcProbFn); // RAW, unweighted, no retry
          const passesBase = h.passesBracketRealism(sim); // does it clear the EXISTING 402, as-is?
          out.push({ passesBase, cohorts: cohortsFromSim(sim) });
        }
        return out;
      }, { n, helpers: COHORT_EVAL_HELPERS });
      for (const trial of chunk) {
        scoreFairCoinTrialOnline(trial.passesBase, trial.cohorts, rankMapsSeason, zMapsSeason);
        seasonFc++;
      }
    }

    console.log(`season ${yearVal}: ${seasonGolden} golden trials, ${seasonFc} fair-coin trials (cumulative ${goldenCount}/${goldenCap} golden, ${fcCount} fair-coin, ${fcBaseSurvivors} existing-402 survivors so far)`);
  }

  // candidate -> single-trial boolean pass/fail (short-circuit AND caller)
  function candidatePasses(c, typed, t) {
    if (c.kind === 'single' || c.kind === 'pair' || c.kind === 'triple') {
      const size = STAGE_SIZES[c.stage], stride = size * NSTATS;
      const rArr = typed.typedRank[c.stage], zArr = typed.typedZ[c.stage];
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
      } else {
        for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b], z = rArr[o + c.c]; if (!isNaN(x) && !isNaN(y) && !isNaN(z)) { sum += x * y * z; cnt++; } }
      }
      const m = cnt ? sum / cnt : null;
      return m == null ? true : (c.direction === 'ceiling' ? m <= c.cutoff : m >= c.cutoff);
    }
    if (c.kind === 'seedcount') {
      const size = STAGE_SIZES[c.stage];
      const sArr = typed.typedSeed[c.stage];
      const base = t * size;
      let count = 0;
      for (let i = 0; i < size; i++) { if (sArr[base + i] === c.seed) count++; }
      return c.direction === 'ceiling' ? count <= c.cutoff : count >= c.cutoff;
    }
    if (c.kind === 'pooledAntiChalk') {
      let count = 0;
      for (const stage of ANTI_CHALK_STAGES) {
        const size = STAGE_SIZES[stage];
        const sArr = typed.typedSeed[stage];
        const base = t * size;
        for (let i = 0; i < size; i++) { if (sArr[base + i] >= 10) count++; }
      }
      return count >= c.cutoff;
    }
    if (c.kind === 'path') {
      // PATH candidates need the champion's walked-opponent list, which
      // this script's lighter cohort extraction doesn't carry (see
      // check_filter_sweep.mjs for the full path-reconstruction) -- treated
      // as vacuously-true here rather than silently mis-scored. Only 8 of
      // the 1,400 qualifying candidates are PATH-kind (all negative), so
      // this undercounts their contribution slightly; flagged in the report.
      return true;
    }
    return true;
  }
  function trialPassesGroup(candidates, typed, t) {
    for (let i = 0; i < candidates.length; i++) {
      if (!candidatePasses(candidates[i], typed, t)) return false;
    }
    return true;
  }

  // ---------------------------------------------- score each stack: golden
  function acc(c, tt) { return tt > 0 ? 100 * c / tt : null; }

  const stackResults = STACKS.map((stack, stackIdx) => {
    const filtCorrect = new Float64Array(6), filtTotal = new Float64Array(6);
    let kept = 0;
    for (let t = 0; t < goldenCount; t++) {
      if (trialPassesGroup(stack.candidates, goldenTyped, t)) {
        kept++;
        for (let r = 0; r < 6; r++) { filtCorrect[r] += goldenScoreCorrect[t * 6 + r]; filtTotal[r] += goldenScoreTotal[t * 6 + r]; }
      }
    }
    const roundAcc = ROUND_LABELS.map((l, i) => acc(filtCorrect[i], filtTotal[i]));
    const totC = Array.from(filtCorrect).reduce((a, b) => a + b, 0), totT = Array.from(filtTotal).reduce((a, b) => a + b, 0);
    const overall = acc(totC, totT);

    // -------------------------------------------- universe minimization
    //
    // A raw, unweighted (fair-coin) bracket almost never survives the
    // existing 402-check stack on its own -- seed/elo/rank-based structural
    // checks are calibrated against realistic (favorite-leaning) outcomes,
    // so a 50/50-coin bracket fails most of them at once. This makes the
    // JOINT ("passes existing 402 AND this stack's additions") rate hard to
    // pin down precisely even at a much larger sample -- reported below
    // anyway, honestly, with its own thin-sample note when it applies.
    //
    // The number that's reliably measurable regardless of sample size, and
    // that directly answers "how much do these added candidates alone
    // shrink the space of possible brackets": each stack's ADDITIONAL
    // candidates checked alone against the full raw universe, independent
    // of whether the existing 402 also holds. Both numbers were accumulated
    // ONLINE during the season loop above (scoreFairCoinTrialOnline) --
    // nothing to recompute here, just read the running totals for this
    // stack's index.
    const fcAddedAlone = fcAddedAloneSurvivors[stackIdx];
    const fcJoint = fcJointSurvivors[stackIdx];

    // ---------------------------- estimated survivors out of the full 2^63
    //
    // Explicit request: "estimate how many from the 2^63 will be left after
    // each group of checks are implemented stacking... give me a number for
    // that estimate and a percent." The direct joint count (fcJoint above)
    // is still the thinnest signal here -- even a much larger fair-coin
    // sample keeps the existing-402 base rate very small. Instead: combine
    // the two marginals that ARE reliably measurable --
    //   P(passes existing 402)       = fcBaseSurvivors / fcCount
    //   P(passes this stack's added) = fcAddedAlone / fcCount
    // -- as if independent: P(passes both) ~= their product. This is a
    // modeling ASSUMPTION, not a measured fact (many checks share
    // underlying stats like seed/elo, so true independence is unlikely to
    // be exact), but it's the best feasible estimate when the real joint
    // can't be sampled precisely, and it correctly reduces to exactly
    // P(existing 402) for the OLD stack (0 additions -> added-alone = 100%).
    const pBase = fcBaseSurvivors / fcCount;
    const pAddedAlone = fcAddedAlone / fcCount;
    const pEstJoint = pBase * pAddedAlone;
    const TOTAL_BRACKETS = 2 ** 63; // 9,223,372,036,854,775,808
    const estRemaining = pEstJoint * TOTAL_BRACKETS;

    return {
      key: stack.key, label: stack.label, nCandidatesAdded: stack.candidates.length,
      golden: {
        bankSize: goldenCount, kept, keptPct: +(100 * kept / goldenCount).toFixed(3), roundAcc, overall,
        note: kept < 100 ? `only ${kept} trials survived this stack's additions on top of the existing 402 -- accuracy figure has high sample-size variance; treat as directional, not precise` : null,
      },
      universe: {
        fairCoinBankSize: fcCount,
        passesExisting402: fcBaseSurvivors,
        passesExisting402Pct: +(100 * fcBaseSurvivors / fcCount).toFixed(6),
        addedCandidatesAloneSurvivors: fcAddedAlone,
        addedCandidatesAloneSurvivalPct: +(100 * fcAddedAlone / fcCount).toFixed(6),
        jointSurvivors: fcJoint,
        jointSurvivalPctOfAllBrackets: +(100 * fcJoint / fcCount).toFixed(8),
        jointSurvivalPctOfExisting402Survivors: fcBaseSurvivors ? +(100 * fcJoint / fcBaseSurvivors).toFixed(4) : null,
        note: fcBaseSurvivors < 50 ? `existing-402 base-rate sample thin (n=${fcBaseSurvivors} of ${fcCount.toLocaleString()} raw trials) -- joint figures above are directional; addedCandidatesAlone* and the 2^63 estimate below are the more reliable numbers here` : null,
        estimatedOf2to63: {
          totalBrackets: TOTAL_BRACKETS,
          estimatedSurvivalPct: pEstJoint * 100,
          estimatedRemaining: estRemaining,
          method: 'independence-assumption product of two separately-measured marginals (passesExisting402Pct x addedCandidatesAloneSurvivalPct) -- not a direct joint measurement; see note above',
        },
      },
    };
  });

  const results = {
    generatedAt: new Date().toISOString(),
    goldenTrialsPerSeason: GOLDEN_TRIALS_PER_SEASON,
    fairCoinTrialsPerSeason: FAIRCOIN_TRIALS_PER_SEASON,
    groupCounts: groupsFile.counts,
    nonRedundantBar: groupsFile.nonRedundantBar,
    stacks: stackResults,
    consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 1));
  console.log(`Wrote ${OUT_JSON}`);

  // ======================================================================= PDF
  const summaryHtml = `
    <p class="section-note">Three candidate groups, drawn from the check/filter sweep's full 10,177-candidate
    universe (<code>candidate_groups.json</code>), restricted to candidates that are non-vacuous, clear this page's
    own non-redundant bar (&ge;${groupsFile.nonRedundantBar.structural_pct}% incremental rejection for the
    structural stages, &ge;${groupsFile.nonRedundantBar.champion_pct}% for champion/champion-path), and are not
    already-shipped re-derivations: <strong>${groupsFile.counts.positive} positive</strong> (overall accuracy delta
    &gt; 0), <strong>${groupsFile.counts.neutral_shaky} neutral</strong> (delta == 0, listed as shaky -- same meaning
    as this page's existing 9 SHAKY checks), <strong>${groupsFile.counts.negative} negative</strong> (delta &lt; 0).</p>
    <p class="section-note">Golden-model accuracy below is a DISCARD-only proxy (one bank per season, already
    passing the shipped 402 checks, re-filtered by each stack's additional candidates) -- see this file's header for
    why a live-retry test at this scale is not attempted. Universe-minimization is measured directly:
    ${FAIRCOIN_TRIALS_PER_SEASON.toLocaleString()} raw, unweighted 50/50-coin-flip brackets per season
    (${(FAIRCOIN_TRIALS_PER_SEASON * 23).toLocaleString()} total, no model, no retry). A raw coin-flip bracket almost
    never clears the existing 402-check stack on its own (favorite-leaning structural checks vs. a 50/50 model), so
    the joint "passes existing 402 AND this stack's additions" rate is typically unmeasurable at this sample size
    (reported anyway, as an honest near-zero/upper-bound). The reliable number is each stack's <strong>added
    candidates checked alone</strong> against the full raw universe -- how much the new candidates by themselves
    shrink the space of possible brackets, independent of the existing-402 base rate.</p>
  `;

  const stackRows = stackResults.map(s => `<tr>
    <td>${esc(s.label)}</td><td>${s.nCandidatesAdded.toLocaleString()}</td>
    <td>${s.golden.overall != null ? s.golden.overall.toFixed(2) + '%' : 'n/a'}${s.golden.note ? ' (thin: n=' + s.golden.kept + ')' : ''}</td>
    <td>${s.golden.keptPct.toFixed(2)}% (n=${s.golden.kept.toLocaleString()})</td>
    <td>${s.universe.addedCandidatesAloneSurvivalPct.toExponential(3)}%</td>
    <td>${s.universe.jointSurvivors}/${s.universe.fairCoinBankSize}${s.universe.note ? ' (thin sample)' : ''}</td>
  </tr>`).join('');

  const roundRows = ROUND_LABELS.map((l, i) => `<tr>
    <td>${esc(l)}</td>
    ${stackResults.map(s => `<td>${s.golden.roundAcc[i] != null ? s.golden.roundAcc[i].toFixed(2) + '%' : 'n/a'}</td>`).join('')}
  </tr>`).join('');

  // Human-readable magnitude suffix for a huge estimated count, alongside
  // the precise scientific-notation figure (short scale: 10^9=billion,
  // 10^12=trillion, 10^15=quadrillion, 10^18=quintillion).
  function magnitudeLabel(n) {
    if (n < 1e3) return n.toFixed(2);
    const units = [[1e18, 'quintillion'], [1e15, 'quadrillion'], [1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
    for (const [v, label] of units) { if (n >= v) return `~${(n / v).toFixed(2)} ${label}`; }
    return n.toFixed(2);
  }

  const universeEstRows = stackResults.map(s => {
    const e = s.universe.estimatedOf2to63;
    return `<tr>
      <td>${esc(s.label)}</td>
      <td>${e.estimatedRemaining.toExponential(3)} (${magnitudeLabel(e.estimatedRemaining)})</td>
      <td>${e.estimatedSurvivalPct.toExponential(3)}%</td>
    </tr>`;
  }).join('');

  const universeEstHtml = `
    <p class="section-note">Explicit estimate: of the full raw bracket space (2<sup>63</sup> = 9,223,372,036,854,775,808
    possible brackets, no model, every game a coin flip), roughly how many are left standing after each stack of
    checks. The true JOINT survival rate can't be measured directly at a feasible sample size here (see above --
    direct sampling found 0-2 raw brackets out of ~34,500 clearing even the existing 402 alone). This estimate
    instead multiplies the two separately-measured marginals -- <code>passesExisting402Pct</code> &times;
    <code>addedCandidatesAloneSurvivalPct</code> -- as if they were independent. That's a modeling ASSUMPTION, not a
    measured fact (many checks share underlying stats like seed and Elo, so the real joint is likely somewhat
    different from this product), but it's the best feasible estimate when the true joint is unmeasurable. Treat
    these as order-of-magnitude figures, not precise counts.</p>
  `;

  await renderReportPdf({
    title: 'Check-Group Stacking Test',
    subtitle: `Golden model &middot; ${GOLDEN_TRIALS_PER_SEASON.toLocaleString()}/season golden, ${FAIRCOIN_TRIALS_PER_SEASON.toLocaleString()}/season fair-coin &middot; generated ${new Date().toISOString()}`,
    bodyHtml: `
      <h2>Summary</h2>${summaryHtml}
      <h2>Overall results</h2>
      <table><tr><th>Stack</th><th>+Candidates</th><th>Overall accuracy</th><th>Golden-bank kept %</th><th>Added-alone % of raw universe surviving</th><th>Joint survivors (existing 402 AND added)</th></tr>
      ${stackRows}</table>
      <h2>Estimated brackets remaining out of 2<sup>63</sup></h2>
      ${universeEstHtml}
      <table><tr><th>Stack</th><th>Estimated brackets remaining</th><th>Estimated % of 2<sup>63</sup> remaining</th></tr>
      ${universeEstRows}</table>
      <h2>Round-by-round accuracy</h2>
      <table><tr><th>Round</th>${stackResults.map(s => `<th>${esc(s.label)}</th>`).join('')}</tr>
      ${roundRows}</table>
    `,
    footer: `Groups file: ${path.basename(GROUPS_PATH)}. PATH-kind candidates (8 of 1,400, all negative) are treated as vacuously-true in this script's lighter cohort extraction -- see file header. Console errors: ${consoleErrors.length}.`,
    outPath: OUT_PDF,
  });
  console.log(`Wrote ${OUT_PDF}`);

  await browser.close();
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
