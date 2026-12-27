// RESEARCH SCRIPT (not wired into any shipped stack) -- tests the
// "soft-threshold ALL qualifying" idea: instead of requiring a bracket to
// pass EVERY ONE of the 1,400 research candidates (734 positive + 1
// neutral_shaky + 665 negative) the way the live "+ ALL qualifying" stack
// does, score each trial by how much of that candidate set it passes
// (unweighted fraction, and a version weighted by each candidate's own
// measured |overallAccDelta|) and sweep a pass threshold instead of
// requiring 100%.
//
// Method: build one Golden-model, OLD-stack-only Monte Carlo bank (same
// harness-patching technique as ci/check_filter_sweep.mjs), evaluate all
// 1,400 already-categorized candidates (read live from docs/simulator.html's
// own candidate-groups-data block, not re-swept) against every trial, and
// for each trial record (a) how many candidates it fails and (b) the sum of
// |overallAccDelta| over the candidates it fails. Then re-filter the SAME
// bank at several thresholds and recompute round/overall accuracy on the
// surviving subset.
//
// Same DISCARD-only caveat as check_filter_sweep.mjs: a trial that fails is
// dropped from the bank, not re-rolled the way a live retry-until-pass
// generator would do it -- so absolute accuracy/survival numbers here will
// not exactly match a live "Run batch"/Analyze run under any real stack.
// The question this script can answer honestly is the SHAPE of the
// tradeoff as the threshold relaxes from 100% down toward 0%, which is
// exactly what matters for deciding whether a soft-threshold stack is worth
// building for real.
//
// Usage: node ci/soft_threshold_research.mjs <trialsPerSeason> <outJson> [page.html]
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRIALS_PER_SEASON = parseInt(process.argv[2] || '500', 10);
const OUT_JSON = process.argv[3] || 'soft_threshold_results.json';
const PAGE_PATH = process.argv[4] || path.join(__dirname, '..', 'docs', 'simulator.html');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo'];
const NSTATS = STATS.length;
const HIGHER_IS_BETTER = {
  seed: false, adjem: true, elo: true, adjoe: true, adjde: false, rs: true, sos: true,
  momentum: false, adjtempo: true, luck: false, volatility: false, volatility_pos: false,
  volatility_neg: false, quality_elo: true, clutch_elo: true, recent_quality_elo: true,
};
const REGION_STAGES = ['R32', 'S16', 'E8', 'FF'];
const STAGES = [...REGION_STAGES, 'CHAMP', 'BRACKET'];
const STAGE_SIZES = { R32: 32, S16: 16, E8: 8, FF: 4, CHAMP: 1, BRACKET: 60 };

function mean(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }
function stdev(arr) { const m = mean(arr); return Math.sqrt(mean(arr.map(x => (x - m) ** 2))); }
function cohortMeanFromMap(teams, m) {
  const vals = teams.map(t => m.get(t.name)).filter(v => v != null);
  return vals.length ? mean(vals) : null;
}

const CLOSER = '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);';
function buildHarnessCopy(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  const count = (html.match(new RegExp(CLOSER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  if (count !== 1) throw new Error(`expected exactly 1 occurrence of the IIFE closer anchor, found ${count}`);
  const inject = `\n  window.__sweepHarness = { currentProbFn, simulateFilteredSim, buildTrialRecord, computeTrialScore };\n`;
  const patched = html.replace(CLOSER, inject + CLOSER);
  const tmpPath = path.join(os.tmpdir(), `soft_threshold_harness_${Date.now()}.html`);
  fs.writeFileSync(tmpPath, patched);
  return tmpPath;
}

// Load the 1,400 already-categorized research candidates straight from the
// live page -- same source of truth as the all-checks PDF, no re-deriving.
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

(async () => {
  const candidates = loadCandidates(PAGE_PATH);
  console.log(`Loaded ${candidates.length} research candidates (positive/neutral/negative).`);
  const totalWeight = candidates.reduce((a, c) => a + Math.abs(c.overallAccDelta || 0), 0);
  console.log(`Total |overallAccDelta| weight across all candidates: ${totalWeight.toFixed(3)}`);

  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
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

  const bank = []; // { season, score, cohorts:{R32,S16,E8,FF,CHAMP,BRACKET,PATH} }
  const rankMapsBySeason = {}, zMapsBySeason = {};

  for (const yearVal of years) {
    await page.selectOption('#yearSelect', { value: yearVal });
    await page.click('#loadYearBtn');

    const { seasonField, trials } = await page.evaluate(({ N, STATS }) => {
      const ENGINE_DATA = JSON.parse(document.getElementById('engine-data').textContent);
      const season = ENGINE_DATA.historical_data[document.getElementById('yearSelect').value];
      const field = season.regions.flatMap(r => r.teams);
      const pick = (t) => { const o = { name: t.name }; STATS.forEach(s => { o[s] = t[s]; }); return o; };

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
      return { seasonField: field.map(pick), trials: trialsOut };
    }, { N: TRIALS_PER_SEASON, STATS });

    rankMapsBySeason[yearVal] = {};
    zMapsBySeason[yearVal] = {};
    STATS.forEach(stat => {
      const finite = seasonField.filter(t => typeof t[stat] === 'number' && isFinite(t[stat]));
      const sorted = finite.slice().sort((a, b) => HIGHER_IS_BETTER[stat] ? b[stat] - a[stat] : a[stat] - b[stat]);
      const rk = new Map(); sorted.forEach((t, i) => rk.set(t.name, i + 1));
      rankMapsBySeason[yearVal][stat] = rk;
      const vals = finite.map(t => t[stat]);
      const mu = mean(vals), sd = stdev(vals) || 1e-9;
      const zOf = (v) => HIGHER_IS_BETTER[stat] ? (v - mu) / sd : -(v - mu) / sd;
      const zMap = new Map();
      finite.forEach(t => zMap.set(t.name, zOf(t[stat])));
      zMapsBySeason[yearVal][stat] = zMap;
    });

    trials.forEach(t => { t.season = yearVal; bank.push(t); });
    console.log(`season ${yearVal}: ${trials.length} trials banked`);
  }
  await browser.close();

  const bankSize = bank.length;
  console.log(`Total bank size: ${bankSize}`);

  // flat rank/z buffers, same fast-path architecture as check_filter_sweep.mjs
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

  const STAT_IDX = {}; STATS.forEach((s, i) => { STAT_IDX[s] = i; });

  // per-trial accumulators
  const failCount = new Float64Array(bankSize);
  const failWeight = new Float64Array(bankSize);
  const failCountPosOnly = new Float64Array(bankSize); // for the Pos&Neutral-equivalent anchor

  function evalCandidateOnTrial(c, t) {
    const season = bank[t].season;
    if (c.kind === 'single' || c.kind === 'pair' || c.kind === 'triple') {
      const size = STAGE_SIZES[c.stage], base = t * size * NSTATS;
      const rArr = typedRank[c.stage], zArr = typedZ[c.stage];
      let sum = 0, cnt = 0;
      if (c.kind === 'single') {
        const si = c.si != null ? c.si : STAT_IDX[c.stat];
        const arr = c.transform === 'rank' ? rArr : zArr;
        for (let i = 0; i < size; i++) { const v = arr[base + i * NSTATS + si]; if (!isNaN(v)) { sum += v; cnt++; } }
      } else if (c.kind === 'pair') {
        if (c.op === 'product') {
          for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b]; if (!isNaN(x) && !isNaN(y)) { sum += x * y; cnt++; } }
        } else {
          for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = zArr[o + c.a], y = zArr[o + c.b]; if (!isNaN(x) && !isNaN(y)) { sum += x - y; cnt++; } }
        }
      } else { // triple
        for (let i = 0; i < size; i++) { const o = base + i * NSTATS; const x = rArr[o + c.a], y = rArr[o + c.b], z = rArr[o + c.c]; if (!isNaN(x) && !isNaN(y) && !isNaN(z)) { sum += x * y * z; cnt++; } }
      }
      const mval = cnt ? sum / cnt : null;
      return mval == null ? true : (c.direction === 'ceiling' ? mval <= c.cutoff : mval >= c.cutoff);
    }
    if (c.kind === 'seedcount') {
      const count = bank[t].cohorts[c.stage].filter(x => x.seed === c.seed).length;
      return c.direction === 'ceiling' ? count <= c.cutoff : count >= c.cutoff;
    }
    // path
    const pth = bank[t].cohorts.PATH;
    if (!pth.length) return true;
    const stat = c.stat;
    const rk = rankMapsBySeason[season][stat];
    const n = rk.size;
    let count = 0;
    pth.forEach(tm => { const r = rk.get(tm.name); if (r == null) return; if (c.band === 'bottom15' && r > n - 15) count++; if (c.band === 'top15' && r <= 15) count++; });
    return count <= c.cutoff;
  }

  console.time('score all 1400 candidates against bank');
  for (const c of candidates) {
    const w = Math.abs(c.overallAccDelta || 0);
    for (let t = 0; t < bankSize; t++) {
      const pass = evalCandidateOnTrial(c, t);
      if (!pass) {
        failCount[t] += 1;
        failWeight[t] += w;
        if (c._cat !== 'negative') failCountPosOnly[t] += 1; // positive+neutral only
      }
    }
  }
  console.timeEnd('score all 1400 candidates against bank');

  const N_CAND = candidates.length;
  const unweightedScore = Array.from(failCount).map(f => 1 - f / N_CAND);
  const weightedScore = Array.from(failWeight).map(f => 1 - f / totalWeight);

  const ROUND_LABELS = ['Round of 64', 'Round of 32', 'Sweet 16', 'Elite 8', 'Final Four', 'Championship'];
  function acc(correct, total) { return total > 0 ? 100 * correct / total : null; }
  function scoreSubset(idxs) {
    const C = [0, 0, 0, 0, 0, 0], T = [0, 0, 0, 0, 0, 0];
    idxs.forEach(t => { for (let r = 0; r < 6; r++) { C[r] += bank[t].score.correct[r]; T[r] += bank[t].score.total[r]; } });
    const roundAcc = ROUND_LABELS.map((l, i) => acc(C[i], T[i]));
    const tc = C.reduce((a, b) => a + b, 0), tt = T.reduce((a, b) => a + b, 0);
    return { n: idxs.length, survivalPct: 100 * idxs.length / bankSize, roundAcc, overallAcc: tt > 0 ? 100 * tc / tt : null };
  }

  const allIdx = Array.from({ length: bankSize }, (_, i) => i);

  const thresholds = [0, 0.80, 0.90, 0.95, 0.97, 0.99, 1.0];
  const resultsUnweighted = thresholds.map(th => {
    const idxs = allIdx.filter(t => unweightedScore[t] >= th - 1e-9);
    return { threshold: th, ...scoreSubset(idxs) };
  });
  const resultsWeighted = thresholds.map(th => {
    const idxs = allIdx.filter(t => weightedScore[t] >= th - 1e-9);
    return { threshold: th, ...scoreSubset(idxs) };
  });

  // Anchors: OLD-only (full bank, no extra filter) and Pos&Neutral-equivalent
  // (require passing every positive/neutral candidate, ignore negative ones).
  const oldAnchor = scoreSubset(allIdx);
  const posNeutralAnchor = scoreSubset(allIdx.filter(t => failCountPosOnly[t] === 0));
  const allQualifyingHard = scoreSubset(allIdx.filter(t => failCount[t] === 0));

  const out = {
    generatedAt: new Date().toISOString(),
    trialsPerSeason: TRIALS_PER_SEASON,
    bankSize,
    nCandidates: N_CAND,
    totalWeight,
    anchors: { old: oldAnchor, posNeutralEquivalent: posNeutralAnchor, allQualifyingHardEquivalent: allQualifyingHard },
    unweightedThresholdSweep: resultsUnweighted,
    weightedThresholdSweep: resultsWeighted,
    consoleErrors,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 1));
  console.log(`\nWrote ${OUT_JSON}`);
  console.log('\n=== ANCHORS ===');
  console.log('OLD (no extra filter):        overall=%s%%  survival=100%%', oldAnchor.overallAcc.toFixed(3));
  console.log('Pos&Neutral-equivalent:       overall=%s%%  survival=%s%%', posNeutralAnchor.overallAcc?.toFixed(3), posNeutralAnchor.survivalPct.toFixed(2));
  console.log('ALL-qualifying-equivalent:    overall=%s%%  survival=%s%%', allQualifyingHard.overallAcc?.toFixed(3), allQualifyingHard.survivalPct.toFixed(2));
  console.log('\n=== UNWEIGHTED threshold sweep (fraction of 1400 candidates passed) ===');
  resultsUnweighted.forEach(r => console.log(`  >=${(r.threshold * 100).toFixed(0)}%:  survival=${r.survivalPct.toFixed(2)}%  n=${r.n}  overall=${r.overallAcc != null ? r.overallAcc.toFixed(3) : 'n/a'}%`));
  console.log('\n=== WEIGHTED threshold sweep (fraction of |overallAccDelta| weight passed) ===');
  resultsWeighted.forEach(r => console.log(`  >=${(r.threshold * 100).toFixed(0)}%:  survival=${r.survivalPct.toFixed(2)}%  n=${r.n}  overall=${r.overallAcc != null ? r.overallAcc.toFixed(3) : 'n/a'}%`));
  process.exitCode = consoleErrors.length > 0 ? 1 : 0;
})();
