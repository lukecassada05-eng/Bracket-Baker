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
// MEMORY NOTE (superseded by the ONLINE GOLDEN SCORING note further down,
// kept here for history): an earlier version of this script kept every
// trial's full ~121-team, 16-stat cohort breakdown in a per-trial JS object,
// for every trial, for all 23 seasons, before building typed rank/z arrays
// at the end. That grew Node's RSS by roughly 450MB/season in testing
// (projected ~10GB+ by season 23). A later version fixed this for the
// GOLDEN bank by building typed rank/z/seed arrays INCREMENTALLY into
// pre-sized global buffers instead -- but that still RETAINED the whole
// bank (needed, at the time, so all 3 stacks could re-filter the same
// trials), which itself became the memory ceiling once the model-comparison
// change (below) doubled the retained data and an expanded-trial-count
// request pushed GOLDEN_TRIALS_PER_SEASON far higher. Golden trials are now
// scored ONLINE instead, exactly like fair-coin trials already were -- see
// the ONLINE GOLDEN SCORING note near the per-model accumulators below.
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
// MODEL COMPARISON (Phase thirty): generalized to drive an arbitrary list of
// models through the same three stacks in one run, instead of being hardcoded
// to "golden" alone. The accuracy-measuring "golden bank" (confusingly named
// after its original single-model use -- kept for backward compat with
// existing result-JSON readers) is now built PER MODEL, each requiring its
// own model-button click and its own typed rank/z/seed buffers. The
// fair-coin universe-minimization measurement is NOT duplicated per model --
// it's model-independent by construction (raw 50/50 coin flips, no
// win-probability model involved at all), so it's generated exactly once
// per season and shared across every model's stack results. This was built
// specifically to answer "is there a real benefit to Golden v2's Round of
// 64/32 swap" with a real multi-stack comparison, not just the single-model
// baseline the original version of this script measured.
//
// Usage: node ci/check_group_test.mjs <goldenTrialsPerSeason> <fairCoinTrialsPerSeason> <outJson> <outPdf> [page.html] [groupsJson] [modelsCsv]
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
// Default stays exactly "golden" for backward compatibility with every prior
// invocation of this script (manual runs, the GitHub Actions workflow).
// Pass e.g. "golden,golden_v2" to compare models in one run.
const MODELS = (process.argv[8] || 'golden').split(',').map(s => s.trim()).filter(Boolean);

// FIXED: this script predated the natrank addition (phases 54/55) and was
// missing 'natrank' -- any candidate referencing index 16 (STATS[16]) got
// `undefined` back from rankMapsSeason/zMapsSeason, crashing with "Cannot
// read properties of undefined (reading 'get')" inside candidatePassesDirect
// the moment a natrank-based candidate actually got scored (surfaced by a
// real CI run once old_all picked up enough natrank candidates to hit this
// path). Same fix already applied to every sibling script that shares this
// STATS/HIGHER_IS_BETTER pattern (ci/stack_dependence_analysis.mjs, ci/
// safety_scheme_live_test.mjs, ci/robust_fragile_threshold_test.mjs, ci/
// imbalance_zscore_*.mjs, ci/champion_check_augmentation_test.mjs) -- this
// was the one script in that family never updated.
const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo', 'natrank'];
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
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true, natrank: false,
};

// ----------------------------------------------------------------- groups
const groupsFile = JSON.parse(fs.readFileSync(GROUPS_PATH, 'utf8'));
const G = groupsFile.groups;
const STACKS = [
  { key: 'old', label: 'OLD (402 shipped checks only)', candidates: [] },
  { key: 'old_pos', label: 'OLD + POSITIVE + NEUTRAL/SHAKY (402 + 735)', candidates: [...G.positive, ...G.neutral_shaky] },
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
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message));

  const harnessPath = buildHarnessCopy(PAGE_PATH);
  await page.goto('file://' + path.resolve(harnessPath));
  await page.waitForSelector('#runBatchBtn');
  // Model buttons are now clicked per-model inside the season loop below
  // (MODEL COMPARISON change) -- but the profile-filter checkbox is a
  // separate, model-independent toggle (`filterChampionProfile`), so it's
  // still checked exactly once here, before any model is even selected.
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

  // ---------------------------------------------- per-model O(1) accumulators
  //
  // ONLINE GOLDEN SCORING (expanded-trial-count change): the original version
  // of this script retained every golden trial's full rank/z/seed data in
  // typed arrays, sized to GOLDEN_TRIALS_PER_SEASON * nSeasons, specifically
  // so all 3 stacks could re-filter the exact same underlying bank after the
  // fact. That's what the old MEMORY NOTE above describes, and it's what
  // capped how high GOLDEN_TRIALS_PER_SEASON could safely go -- doubling the
  // model count (for the Golden-vs-Golden-v2 comparison) already pushed this
  // into an OOM kill in this sandbox at a modest 2,000/season. Explicit
  // follow-up request: push toward 1,000 SURVIVING trials/season on the
  // thinner stacks, which (see the trial-count math in this script's commit
  // message / the chat that drove this change) needs tens of thousands to
  // over a million raw trials/season depending on the stack -- completely
  // incompatible with retaining every trial.
  //
  // Fix: apply the exact same online-scoring idea already used for fair-coin
  // trials below (scoreFairCoinTrialOnline) to golden trials too, via the
  // SAME candidatePassesDirect/trialPassesGroupDirect functions (they don't
  // care whether a trial came from the golden model or a fair coin -- they
  // just take cohorts + this season's rank/z Maps). Each golden trial is
  // scored against all 3 (nested) stacks immediately upon generation, its
  // correct/total counts folded into a few running Float64Array(6)
  // accumulators per model per stack, and then the trial's own data is
  // dropped. Nothing about an individual trial is ever retained, so
  // GOLDEN_TRIALS_PER_SEASON's memory cost is now O(1) per model regardless
  // of size -- bounded by wall-clock time only, exactly like fair-coin
  // trials already were. See candidatePassesDirect/trialPassesGroupDirect
  // and scoreGoldenTrialOnline below (defined after those direct evaluators,
  // which this now depends on for golden trials too, not just fair-coin).
  const modelAcc = {};
  for (const modelId of MODELS) {
    modelAcc[modelId] = {
      count: 0, // total golden trials scored so far, this model
      stacks: STACKS.map(() => ({ kept: 0, correct: new Float64Array(6), total: new Float64Array(6) })),
    };
  }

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
  // STACKS are nested (old subset-of old_pos subset-of old_all), so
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

  // Golden-trial counterpart to scoreFairCoinTrialOnline above -- same
  // nested-stack short-circuit idea, but folding in a SCORE (correct/total
  // per round) for every stack the trial survives, instead of just a
  // pass/fail count. `scoreObj` is computeTrialScore()'s return value
  // ({correct: number[6], total: number[6]}); cohorts/rankMapsSeason/
  // zMapsSeason are the same shapes scoreFairCoinTrialOnline already uses.
  function scoreGoldenTrialOnline(modelId, scoreObj, cohorts, rankMapsSeason, zMapsSeason) {
    const acc = modelAcc[modelId];
    acc.count++;
    let failedAlready = false;
    for (let i = 0; i < STACKS.length; i++) {
      const candidates = STACKS[i].candidates;
      const passes = failedAlready ? false
        : (candidates.length === 0 ? true : trialPassesGroupDirect(candidates, cohorts, rankMapsSeason, zMapsSeason));
      if (!passes) { failedAlready = true; continue; }
      const st = acc.stacks[i];
      st.kept++;
      for (let r = 0; r < 6; r++) { st.correct[r] += scoreObj.correct[r]; st.total[r] += scoreObj.total[r]; }
    }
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

    let seasonFc = 0;
    const seasonGoldenByModel = {};
    for (const modelId of MODELS) {
      await page.click(`button[data-model="${modelId}"]`);
      let seasonGolden = 0;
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
          scoreGoldenTrialOnline(modelId, trial.score, trial.cohorts, rankMapsSeason, zMapsSeason);
          seasonGolden++;
        }
      }
      seasonGoldenByModel[modelId] = seasonGolden;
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

    const modelSummary = MODELS.map(m => `${m}: ${seasonGoldenByModel[m]} (cum ${modelAcc[m].count} generated, ${STACKS.map((s, i) => `${s.key}=${modelAcc[m].stacks[i].kept}`).join('/')} kept)`).join(', ');
    console.log(`season ${yearVal}: golden [${modelSummary}], ${seasonFc} fair-coin trials (cumulative ${fcCount} fair-coin, ${fcBaseSurvivors} existing-402 survivors so far)`);
  }

  // ---------------------------------------------- score each stack: golden
  //
  // ONLINE GOLDEN SCORING change: the typed-array-based candidatePasses/
  // trialPassesGroup pair (and the matching allocTyped/foldCohortsIntoTyped
  // this script used to build) are gone -- golden trials are now scored
  // immediately upon generation via scoreGoldenTrialOnline above, using the
  // same candidatePassesDirect/trialPassesGroupDirect evaluators fair-coin
  // trials already used. What's left here just reads the accumulated
  // running totals out of modelAcc.
  function acc(c, tt) { return tt > 0 ? 100 * c / tt : null; }

  // -------------------------------------------- universe minimization
  //
  // MODEL COMPARISON change: this whole block moved OUTSIDE the per-model
  // loop below, since it's entirely model-independent (fair-coin trials
  // never call any win-probability model) -- computed exactly once here and
  // shared by every model's stack results.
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
  const universeByStack = STACKS.map((stack, stackIdx) => {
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
    };
  });

  // Per-model, per-stack golden-bank accuracy -- the only part of this
  // measurement that actually depends on which win-probability model ran.
  // Everything here was already accumulated online during the season loop
  // (scoreGoldenTrialOnline); this just reads modelAcc's running totals.
  const byModel = {};
  for (const modelId of MODELS) {
    const acc_ = modelAcc[modelId];
    byModel[modelId] = STACKS.map((stack, stackIdx) => {
      const st = acc_.stacks[stackIdx];
      const kept = st.kept;
      const roundAcc = ROUND_LABELS.map((l, i) => acc(st.correct[i], st.total[i]));
      const totC = Array.from(st.correct).reduce((a, b) => a + b, 0), totT = Array.from(st.total).reduce((a, b) => a + b, 0);
      const overall = acc(totC, totT);
      return {
        key: stack.key, label: stack.label, nCandidatesAdded: stack.candidates.length,
        bankSize: acc_.count, kept, keptPct: +(100 * kept / acc_.count).toFixed(3), roundAcc, overall,
        note: kept < 100 ? `only ${kept} trials survived this stack's additions on top of the existing 402 -- accuracy figure has high sample-size variance; treat as directional, not precise` : null,
      };
    });
  }

  const results = {
    generatedAt: new Date().toISOString(),
    goldenTrialsPerSeason: GOLDEN_TRIALS_PER_SEASON,
    fairCoinTrialsPerSeason: FAIRCOIN_TRIALS_PER_SEASON,
    models: MODELS,
    groupCounts: groupsFile.counts,
    nonRedundantBar: groupsFile.nonRedundantBar,
    universeByStack,
    byModel,
    consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 1));
  console.log(`Wrote ${OUT_JSON}`);

  // ======================================================================= PDF
  const MODEL_LABELS = { golden: 'Golden', golden_v2: 'Golden v2', diamond: 'Diamond' };
  const mlabel = (m) => MODEL_LABELS[m] || m;
  const isComparison = MODELS.length > 1;

  const summaryHtml = `
    <p class="section-note">Three candidate groups, drawn from the check/filter sweep's full 10,177-candidate
    universe (<code>candidate_groups.json</code>), restricted to candidates that are non-vacuous, clear this page's
    own non-redundant bar (&ge;${groupsFile.nonRedundantBar.structural_pct}% incremental rejection for the
    structural stages, &ge;${groupsFile.nonRedundantBar.champion_pct}% for champion/champion-path), and are not
    already-shipped re-derivations: <strong>${groupsFile.counts.positive} positive</strong> (overall accuracy delta
    &gt; 0), <strong>${groupsFile.counts.neutral_shaky} neutral</strong> (delta == 0, listed as shaky -- same meaning
    as this page's existing 9 SHAKY checks), <strong>${groupsFile.counts.negative} negative</strong> (delta &lt; 0).</p>
    <p class="section-note">${isComparison
      ? `Model accuracy below is measured for ${MODELS.map(mlabel).join(' and ')}, each as a DISCARD-only proxy
      (one independent bank per model per season, already passing the shipped 402 checks, re-filtered by each
      stack's additional candidates)`
      : `Golden-model accuracy below is a DISCARD-only proxy (one bank per season, already passing the shipped 402
      checks, re-filtered by each stack's additional candidates)`} -- see this file's header for why a live-retry
    test at this scale is not attempted. Universe-minimization is measured directly, ONCE, independent of model
    (fair-coin trials call no win-probability model at all, so this number is identical for every model compared):
    ${FAIRCOIN_TRIALS_PER_SEASON.toLocaleString()} raw, unweighted 50/50-coin-flip brackets per season
    (${(FAIRCOIN_TRIALS_PER_SEASON * 23).toLocaleString()} total, no model, no retry). A raw coin-flip bracket almost
    never clears the existing 402-check stack on its own (favorite-leaning structural checks vs. a 50/50 model), so
    the joint "passes existing 402 AND this stack's additions" rate is typically unmeasurable at this sample size
    (reported anyway, as an honest near-zero/upper-bound). The reliable number is each stack's <strong>added
    candidates checked alone</strong> against the full raw universe -- how much the new candidates by themselves
    shrink the space of possible brackets, independent of the existing-402 base rate.</p>
  `;

  // One row per (stack, model) pair, grouped by stack -- plus, when exactly
  // two models are compared, a Delta column (model 2 minus model 1).
  const stackRows = universeByStack.map((u, stackIdx) => {
    const perModelRows = MODELS.map((m, mi) => {
      const s = byModel[m][stackIdx];
      const cells = `
        <td>${mi === 0 ? esc(u.label) : ''}</td>
        <td>${mi === 0 ? u.nCandidatesAdded.toLocaleString() : ''}</td>
        <td>${esc(mlabel(m))}</td>
        <td>${s.overall != null ? s.overall.toFixed(2) + '%' : 'n/a'}${s.note ? ' (thin: n=' + s.kept + ')' : ''}</td>
        <td>${s.keptPct.toFixed(2)}% (n=${s.kept.toLocaleString()})</td>
      `;
      return { html: `<tr>${cells}</tr>`, overall: s.overall };
    });
    let deltaRow = '';
    if (isComparison && MODELS.length === 2) {
      const [a, b] = perModelRows.map(r => r.overall);
      const delta = (a != null && b != null) ? (b - a) : null;
      deltaRow = `<tr><td></td><td></td><td><em>&Delta; (${esc(mlabel(MODELS[1]))} &minus; ${esc(mlabel(MODELS[0]))})</em></td>
        <td colspan="2"><em>${delta != null ? (delta >= 0 ? '+' : '') + delta.toFixed(2) + 'pp' : 'n/a'}</em></td></tr>`;
    }
    return perModelRows.map(r => r.html).join('') + deltaRow;
  }).join('');

  const universeRows = universeByStack.map(u => `<tr>
    <td>${esc(u.label)}</td>
    <td>${u.addedCandidatesAloneSurvivalPct.toExponential(3)}%</td>
    <td>${u.jointSurvivors}/${u.fairCoinBankSize}${u.note ? ' (thin sample)' : ''}</td>
  </tr>`).join('');

  // Round-by-round table: one sub-table per stack, columns = models, so the
  // comparison reads left-to-right at a glance without an overly wide table.
  const roundTables = universeByStack.map((u, stackIdx) => {
    const rows = ROUND_LABELS.map((l, i) => `<tr>
      <td>${esc(l)}</td>
      ${MODELS.map(m => {
        const ra = byModel[m][stackIdx].roundAcc[i];
        return `<td>${ra != null ? ra.toFixed(2) + '%' : 'n/a'}</td>`;
      }).join('')}
    </tr>`).join('');
    return `<p class="section-note"><strong>${esc(u.label)}</strong></p>
      <table><tr><th>Round</th>${MODELS.map(m => `<th>${esc(mlabel(m))}</th>`).join('')}</tr>${rows}</table>`;
  }).join('');

  // Human-readable magnitude suffix for a huge estimated count, alongside
  // the precise scientific-notation figure (short scale: 10^9=billion,
  // 10^12=trillion, 10^15=quadrillion, 10^18=quintillion).
  function magnitudeLabel(n) {
    if (n < 1e3) return n.toFixed(2);
    const units = [[1e18, 'quintillion'], [1e15, 'quadrillion'], [1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
    for (const [v, label] of units) { if (n >= v) return `~${(n / v).toFixed(2)} ${label}`; }
    return n.toFixed(2);
  }

  const universeEstRows = universeByStack.map(u => {
    const e = u.estimatedOf2to63;
    return `<tr>
      <td>${esc(u.label)}</td>
      <td>${e.estimatedRemaining.toExponential(3)} (${magnitudeLabel(e.estimatedRemaining)})</td>
      <td>${e.estimatedSurvivalPct.toExponential(3)}%</td>
    </tr>`;
  }).join('');

  const universeEstHtml = `
    <p class="section-note">Explicit estimate: of the full raw bracket space (2<sup>63</sup> = 9,223,372,036,854,775,808
    possible brackets, no model, every game a coin flip), roughly how many are left standing after each stack of
    checks. Model-independent, same as the universe-minimization numbers above. The true JOINT survival rate can't
    be measured directly at a feasible sample size here (see above -- direct sampling found 0-2 raw brackets out of
    ~34,500 clearing even the existing 402 alone). This estimate instead multiplies the two separately-measured
    marginals -- <code>passesExisting402Pct</code> &times; <code>addedCandidatesAloneSurvivalPct</code> -- as if they
    were independent. That's a modeling ASSUMPTION, not a measured fact (many checks share underlying stats like
    seed and Elo, so the real joint is likely somewhat different from this product), but it's the best feasible
    estimate when the true joint is unmeasurable. Treat these as order-of-magnitude figures, not precise counts.</p>
  `;

  await renderReportPdf({
    title: isComparison ? `Check-Group Stacking Test: ${MODELS.map(mlabel).join(' vs. ')}` : 'Check-Group Stacking Test',
    subtitle: `${MODELS.map(mlabel).join(' vs. ')} &middot; ${GOLDEN_TRIALS_PER_SEASON.toLocaleString()}/season golden, ${FAIRCOIN_TRIALS_PER_SEASON.toLocaleString()}/season fair-coin &middot; generated ${new Date().toISOString()}`,
    bodyHtml: `
      <h2>Summary</h2>${summaryHtml}
      <h2>Overall results by stack and model</h2>
      <table><tr><th>Stack</th><th>+Candidates</th><th>Model</th><th>Overall accuracy</th><th>Bank kept %</th></tr>
      ${stackRows}</table>
      <h2>Universe minimization (model-independent)</h2>
      <table><tr><th>Stack</th><th>Added-alone % of raw universe surviving</th><th>Joint survivors (existing 402 AND added)</th></tr>
      ${universeRows}</table>
      <h2>Estimated brackets remaining out of 2<sup>63</sup></h2>
      ${universeEstHtml}
      <table><tr><th>Stack</th><th>Estimated brackets remaining</th><th>Estimated % of 2<sup>63</sup> remaining</th></tr>
      ${universeEstRows}</table>
      <h2>Round-by-round accuracy, by stack</h2>
      ${roundTables}
    `,
    footer: `Groups file: ${path.basename(GROUPS_PATH)}. Models compared: ${MODELS.join(', ')}. PATH-kind candidates (8 of 1,400, all negative) are treated as vacuously-true in this script's lighter cohort extraction -- see file header. Console errors: ${consoleErrors.length}.`,
    outPath: OUT_PDF,
  });
  console.log(`Wrote ${OUT_PDF}`);

  await browser.close();
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
