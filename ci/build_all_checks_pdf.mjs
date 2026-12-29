// "Phase forty-one" explicit request: "could you make me an extensive pdf
// that has every check, grouped by round and if its old, new(+) or new(-)."
//
// Pulls from TWO sources already embedded in docs/simulator.html, both read
// directly from the live page source (not a hand-maintained copy, so this
// script can never silently drift from what the simulator actually runs):
//   1. The `candidate-groups-data` JSON script block -- the complete,
//      already-categorized research-candidate bank (734 positive + 1
//      neutral/shaky + 665 negative = 1,400), each with its own stage,
//      stat(s), transform, direction and cutoff.
//   2. The handful of named JS constants the shipped ("OLD") structural
//      checks are actually built from: CHAMP_PROFILE_THRESHOLDS,
//      {R32,S16,E8,FF}_GROUP_CUTOFFS, {R32,S16,E8,FF,NC}_INTERACTION_CUTOFFS,
//      COMBINED229_TRIPLES_BY_COHORT + COMBINED229_P17 (the Phase-26
//      "combined-229" block, 207 triples + 22 trajectory/spread/gap checks).
// A further ~41 OLD checks (counting/seed-survival floors, named
// cross-region/path checks, the 4 manual champion-profile facts, and the 5
// champion-path checks) have no single named JS constant to mechanically
// expand -- these are hand-encoded below from a direct line-by-line code
// read of regionStageOk()/ncStageOk()/passesChampionProfile()/
// passesPathChecks() (see OLD_NAMED_CHECKS), each tagged with the exact
// source line it was read from so a future discrepancy is easy to re-check.
//
// "Phase forty-five" 2026, explicit request: "add a new column that predicts
// the chance that individual check will fail next year" -- a 3rd source,
// research/check_fragility.json, produced by ci/compute_check_fragility.mjs
// (a Playwright script that walks all 23 real seasons and reads every
// check's own live-computed value off docs/simulator.html directly -- see
// that script's header comment for the full methodology and its honest
// caveats). Covers every row built from a shared, mechanically-expandable
// constant or from the candidate bank; the ~42 hand-coded OLD_NAMED_CHECKS
// rows (no shared constant to read a historical value off of safely) are
// marked "N/A" in the new column rather than guessed. Run
// `node ci/compute_check_fragility.mjs` first (or whenever the checks
// change) to refresh that file; this script falls back to "N/A" everywhere
// if it's missing or stale enough to be structurally mismatched.
//
// Usage: node ci/build_all_checks_pdf.mjs [docs/simulator.html] [out.pdf]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PATH = process.argv[2] || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_PDF = process.argv[3] || 'all_checks_reference.pdf';

const html = fs.readFileSync(PAGE_PATH, 'utf8');

function extractJsonBlock(id) {
  const re = new RegExp(`<script type="application/json" id="${id}">(.*?)</script>`, 's');
  const m = re.exec(html);
  if (!m) throw new Error(`could not find #${id} json block`);
  return JSON.parse(m[1]);
}
function extractConst(name) {
  const re = new RegExp(`const ${name}\\s*=\\s*(\\{[\\s\\S]*?\\})\\s*;`, '');
  const m = re.exec(html);
  if (!m) throw new Error(`could not find const ${name}`);
  return new Function('return ' + m[1])();
}
function extractArrayConst(name) {
  const re = new RegExp(`const ${name}\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;`, '');
  const m = re.exec(html);
  if (!m) throw new Error(`could not find const ${name}`);
  return new Function('return ' + m[1])();
}

const candidateData = extractJsonBlock('candidate-groups-data');
const CHAMP_PROFILE_THRESHOLDS = extractConst('CHAMP_PROFILE_THRESHOLDS');
const GROUP_CUTOFFS = { R32: extractConst('R32_GROUP_CUTOFFS'), S16: extractConst('S16_GROUP_CUTOFFS'), E8: extractConst('E8_GROUP_CUTOFFS'), FF: extractConst('FF_GROUP_CUTOFFS') };
const INTERACTION_CUTOFFS = { R32: extractConst('R32_INTERACTION_CUTOFFS'), S16: extractConst('S16_INTERACTION_CUTOFFS'), E8: extractConst('E8_INTERACTION_CUTOFFS'), FF: extractConst('FF_INTERACTION_CUTOFFS') };
const NC_GROUP_CUTOFFS = extractConst('NC_GROUP_CUTOFFS');
const NC_INTERACTION_CUTOFFS = extractConst('NC_INTERACTION_CUTOFFS');
const COMBINED229_TRIPLES_BY_COHORT = extractConst('COMBINED229_TRIPLES_BY_COHORT');
const COMBINED229_P17 = extractArrayConst('COMBINED229_P17');

// Break-risk data, see the header comment above. Loaded best-effort -- a
// missing/old file degrades to "N/A" everywhere rather than failing the
// whole PDF build.
const FRAGILITY_PATH = path.join(__dirname, '..', 'research', 'check_fragility.json');
let FRAGILITY = null;
try { FRAGILITY = JSON.parse(fs.readFileSync(FRAGILITY_PATH, 'utf8')); } catch { FRAGILITY = null; }
function fmtRisk(entry) {
  if (!entry || entry.p == null) return 'N/A';
  const pct = entry.p * 100;
  if (pct >= 0.1) return pct.toFixed(2) + '%';
  if (pct > 0) return '<0.1%';
  return '~0%';
}
const RISK_NA = 'N/A';

// si (stat index) -> human stat name, recovered from the candidate bank's
// own "single"/"path" entries (every pair/triple candidate references stats
// by this same index).
const SI_NAME = {};
// Skip the non-array `counts` metadata key (added "Phase fifty-six" era)
// alongside positive/neutral_shaky/negative -- iterating it as a group
// would try to for-of a plain tally object.
for (const [catKey, group] of Object.entries(candidateData.groups)) {
  if (catKey === 'counts') continue;
  for (const c of group) if (c.si !== undefined && c.stat) SI_NAME[c.si] = c.stat;
}
const STAT_LABEL = {
  seed: 'Seed', adjem: 'AdjEM', elo: 'Elo', adjoe: 'AdjOE', adjde: 'AdjDE', rs: 'Resume Score',
  sos: 'SOS', momentum: 'Momentum', adjtempo: 'AdjTempo', luck: 'Luck', volatility: 'Volatility',
  volatility_pos: 'Volatility+', volatility_neg: 'Volatility-', quality_elo: 'Quality Elo',
  clutch_elo: 'Clutch Elo', recent_quality_elo: 'Recent Quality Elo', seedRank: 'Seed', volHi: 'Volatility (hi)',
  volLo: 'Volatility (lo)', volposLo: 'Volatility+ (lo)', volnegLo: 'Volatility- (lo)',
};
function label(stat) { return STAT_LABEL[stat] || stat; }
function dirSym(direction) { return direction === 'ceiling' ? '\u2264' : '\u2265'; }
function fmtNum(n) {
  if (n == null) return '';
  const r = Math.round(n * 1000) / 1000;
  return r.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

const STAGE_LABEL = {
  R32: 'Round of 32 (pooled Round-of-64 cohort)', S16: 'Sweet 16', E8: 'Elite Eight', FF: 'Final Four',
  NC: 'Championship (national pair)', CHAMP: 'Champion profile', CHAMP_PATH: "Champion's path",
  BRACKET: 'Whole-bracket / cross-region',
};
const STAGE_ORDER = ['R32', 'S16', 'E8', 'FF', 'NC', 'BRACKET', 'CHAMP', 'CHAMP_PATH'];

const rows = []; // { stage, desc, cat, threshold, note }

// ---- OLD: mechanically expanded from named constants --------------------
for (const [stage, obj] of Object.entries(GROUP_CUTOFFS)) {
  for (const [stat, cutoff] of Object.entries(obj)) {
    const risk = fmtRisk(FRAGILITY && FRAGILITY.group[stage] && FRAGILITY.group[stage][stat]);
    rows.push({ stage, desc: `Cohort average ${label(stat)} ${dirSym('ceiling')} ${fmtNum(cutoff)}`, cat: 'OLD', threshold: fmtNum(cutoff), risk });
  }
}
for (const [stage, obj] of Object.entries(INTERACTION_CUTOFFS)) {
  for (const [key, cutoff] of Object.entries(obj)) {
    const parts = key.split('x');
    const desc = parts.length === 2
      ? `Cohort avg ${label(parts[0])} \u00d7 ${label(parts[1])} \u2264 ${fmtNum(cutoff)}`
      : `${key} \u2264 ${fmtNum(cutoff)}`;
    const risk = fmtRisk(FRAGILITY && FRAGILITY.interaction[stage] && FRAGILITY.interaction[stage][key]);
    rows.push({ stage, desc, cat: 'OLD', threshold: fmtNum(cutoff), risk });
  }
}
for (const [stat, cutoff] of Object.entries(NC_GROUP_CUTOFFS)) {
  const risk = fmtRisk(FRAGILITY && FRAGILITY.group.NC && FRAGILITY.group.NC[stat]);
  rows.push({ stage: 'NC', desc: `Champion+runner-up avg ${label(stat)} \u2264 ${fmtNum(cutoff)}`, cat: 'OLD', threshold: fmtNum(cutoff), risk });
}
for (const [key, cutoff] of Object.entries(NC_INTERACTION_CUTOFFS)) {
  const m = /^(vol(?:hi|neg))x(.+)$/.exec(key);
  const desc = m ? `Champion+runner-up avg ${label(m[1] === 'volhi' ? 'volHi' : 'volnegLo')} \u00d7 ${label(m[2])} \u2264 ${fmtNum(cutoff)}` : `${key} \u2264 ${fmtNum(cutoff)}`;
  const risk = fmtRisk(FRAGILITY && FRAGILITY.interaction.NC && FRAGILITY.interaction.NC[key]);
  rows.push({ stage: 'NC', desc, cat: 'OLD', threshold: fmtNum(cutoff), risk });
}
for (const [stage, list] of Object.entries(COMBINED229_TRIPLES_BY_COHORT)) {
  list.forEach((spec, idx) => {
    const volLabel = (stage === 'FF' || stage === 'NC') ? 'Volatility (lo)' : 'Volatility (hi)';
    const risk = fmtRisk(FRAGILITY && FRAGILITY.combined229[stage] && FRAGILITY.combined229[stage][idx]);
    rows.push({
      stage, cat: 'OLD',
      desc: `"Combined-229" triple: cohort avg ${volLabel}\u00d7${label(spec.p)}\u00d7${label(spec.q)} \u2264 ${fmtNum(spec.cutoff)}`,
      threshold: fmtNum(spec.cutoff), note: 'Phase 26 block', risk,
    });
  });
}
for (const spec of COMBINED229_P17) {
  let desc;
  if (spec.key.startsWith('delta_')) { const [, stat, a, b] = spec.key.match(/^delta_(\w+)_([A-Z0-9]+)_([A-Z0-9]+)$/); desc = `"Combined-229": |change in cohort avg ${label(stat)} rank, ${a}\u2192${b}| \u2264 ${fmtNum(spec.cutoff)}`; }
  else if (spec.key.startsWith('spread_')) { const [, stat, stage] = spec.key.match(/^spread_(\w+)_([A-Z0-9]+)$/); desc = `"Combined-229": spread across 4 regions' ${stage}-cohort avg ${label(stat)} \u2264 ${fmtNum(spec.cutoff)}`; }
  else if (spec.key === 'nc_adjtempo_gap') desc = `"Combined-229": |champion \u2212 runner-up AdjTempo rank gap| \u2264 ${fmtNum(spec.cutoff)}`;
  else if (spec.key === 'ff_semiA_adjem_gap') desc = `"Combined-229": |AdjEM rank gap between the two semifinal-A Final Four teams| \u2264 ${fmtNum(spec.cutoff)}`;
  else if (spec.key === 'e8_trigger_worst_sos_rank') desc = `"Combined-229": worst SOS rank among seed\u226545 Elite-Eight teams with top-20 Volatility+ \u2264 ${fmtNum(spec.cutoff)}`;
  else desc = `"Combined-229": ${spec.key} \u2264 ${fmtNum(spec.cutoff)}`;
  const risk = fmtRisk(FRAGILITY && FRAGILITY.p17[spec.key]);
  rows.push({ stage: spec.key.includes('nc_') ? 'NC' : (spec.key.startsWith('ff_') || /_FF$/.test(spec.key) ? 'FF' : (/_E8/.test(spec.key) || spec.key.startsWith('e8_') ? 'E8' : (/_S16/.test(spec.key) ? 'S16' : 'R32'))), cat: 'OLD', desc, threshold: fmtNum(spec.cutoff), note: 'Phase 26 block', risk });
}
// CHAMP_PROFILE_THRESHOLDS keys are in the exact same order as the first 13
// entries of CHAMP_FRAGILITY_DATA (both built from the same original list,
// never reordered since -- confirmed by direct comparison of the two lists'
// labels when this column was added); the 14th key
// (momentumAdjtempoProductMin) is the one CHAMP_FRAGILITY_DATA doesn't carry
// (added after that table was last regenerated), covered instead by
// FRAGILITY.champExtra from a live re-derivation.
{
  let champIdx = 0;
  for (const [key, max] of Object.entries(CHAMP_PROFILE_THRESHOLDS)) {
    const floor = /Min$/.test(key);
    const name = key.replace(/Max$|Min$/, '');
    const risk = key === 'momentumAdjtempoProductMin'
      ? fmtRisk(FRAGILITY && FRAGILITY.champExtra)
      : fmtRisk(FRAGILITY && FRAGILITY.champ[champIdx]);
    if (key !== 'momentumAdjtempoProductMin') champIdx++;
    rows.push({ stage: 'CHAMP', cat: 'OLD', desc: `Champion profile: ${name} ${floor ? '\u2265' : '\u2264'} ${fmtNum(max)}`, threshold: fmtNum(max), risk });
  }
}

// ---- OLD: hand-encoded from direct code read (no single named constant) -
// Source: regionStageOk()/ncStageOk()/passesChampionProfile()/
// passesPathChecks() in docs/simulator.html, read line-by-line.
const OLD_NAMED_CHECKS = [
  { stage: 'R32', desc: 'Round-of-64 upset envelope: count of R64 winners seeded 9-15 in range 4-13', threshold: '4-13' },
  { stage: 'R32', desc: 'Round-of-64 one-seed survival floor: \u22653 of the 4 #1 seeds win their R64 game', threshold: '\u22653' },
  { stage: 'R32', desc: 'Round-of-64 two-seed survival floor: \u22652 of the 4 #2 seeds win their R64 game', threshold: '\u22652' },
  { stage: 'R32', desc: 'Round-of-64 three-seed survival floor: \u22652 of the 4 #3 seeds win their R64 game', threshold: '\u22652' },
  { stage: 'S16', desc: 'Sweet 16 one-seed floor: \u22652 #1 seeds reach the Sweet 16', threshold: '\u22652' },
  { stage: 'S16', desc: 'Sweet 16 two-seed floor: \u22652 #2 seeds reach the Sweet 16', threshold: '\u22652' },
  { stage: 'S16', desc: 'Sweet 16 three-seed floor: \u22651 #3 seed reaches the Sweet 16', threshold: '\u22651' },
  { stage: 'S16', desc: 'Sweet 16 seed ceiling: no team worse than this seed has ever reached the Sweet 16', threshold: '\u226415' },
  { stage: 'E8', desc: 'Elite Eight two-seed floor: \u22651 #2 seed reaches the Elite Eight', threshold: '\u22651' },
  { stage: 'E8', desc: 'Elite Eight seed ceiling: no team worse than this seed has ever reached the Elite Eight', threshold: '\u226415' },
  { stage: 'FF', desc: 'Final Four seed-line floor: \u22651 team seeded 1-4 reaches the Final Four', threshold: '\u22651' },
  { stage: 'FF', desc: 'Final Four seed ceiling: no team worse than this seed has ever reached the Final Four', threshold: '\u226412' },
  { stage: 'FF', desc: "Final Four path-weakness: product of a region's FF team's weak-opponent counts across its 4 wins", threshold: '\u22649' },
  { stage: 'S16', desc: "Sweet 16 cross-region AdjTempo: one region's avg vs. the other 3, directional", threshold: '22.333' },
  { stage: 'S16', desc: "Sweet 16 cross-region AdjDE: one region's avg vs. the other 3, directional", threshold: '16.083' },
  { stage: 'E8', desc: 'Elite Eight triple: cohort avg Volatility(lo)\u00d7Quality-Elo(lo)\u00d7Recent-Quality-Elo(hi) \u2264 53245.625', threshold: '53245.625' },
  { stage: 'FF', desc: 'Final Four triple: cohort avg Luck\u00d7Volatility(lo)\u00d7Recent-Quality-Elo(hi) \u2264 27750.5', threshold: '27750.5' },
  { stage: 'S16', desc: 'Sweet 16 cross-region triple: AdjEM\u00d7AdjOE\u00d7Momentum \u2264 23309.75', threshold: '23309.75' },
  { stage: 'S16', desc: 'Sweet 16 cross-region triple: Resume Score\u00d7Volatility(hi)\u00d7Recent-Quality-Elo(lo) \u2264 21311.333', threshold: '21311.333' },
  { stage: 'E8', desc: 'Elite Eight interaction floor (anti-chalk): cohort avg Luck\u00d7Momentum \u2265 525.125', threshold: '\u2265525.125' },
  { stage: 'FF', desc: 'Final Four triple floor (anti-chalk): cohort avg SOS\u00d7AdjTempo\u00d7Luck \u2265 8375.5', threshold: '\u22658375.5' },
  { stage: 'R32', desc: 'Round-of-32-stage AdjTempo Z (SHAKY): pooled-cohort z-score floor', threshold: '\u2265-0.780' },
  { stage: 'R32', desc: 'Round-of-32-stage AdjDE Z (SHAKY): pooled-cohort z-score floor', threshold: '\u2265-0.087' },
  { stage: 'FF', desc: 'Final Four Momentum Z (SHAKY): pooled-cohort z-score floor', threshold: '\u2265-1.463' },
  { stage: 'FF', desc: 'Final Four Luck Z (SHAKY): pooled-cohort z-score floor', threshold: '\u2265-1.529' },
  { stage: 'S16', desc: 'Trajectory delta (SHAKY): change in a region\u2019s avg seed, R64 entrants \u2192 Sweet-16 survivors, within range', threshold: '-4.125 to 2.125' },
  { stage: 'E8', desc: 'Path-strength ceiling (SHAKY): sum of AdjEM rank of each Elite-Eight team\u2019s 3 real opponents beaten', threshold: '\u2264154' },
  { stage: 'BRACKET', desc: 'Whole-bracket chalk total (SHAKY): sum of upset-magnitude across all 4 regions\u2019 R64 winners', threshold: '\u226471.000001' },
  { stage: 'E8', desc: 'Full-E8 protected-seed floor (SHAKY): \u22653 seeds \u22644 across the full 8-team Elite-Eight cohort', threshold: '\u22653' },
  { stage: 'BRACKET', desc: 'Cross-region chalk spread (SHAKY): max\u2212min of the 4 regions\u2019 own chalk deviation', threshold: '\u226432' },
  { stage: 'R32', desc: "Round-of-32-stage AdjTempo per-region: one region's own R64-cohort AdjTempo avg", threshold: '\u226446.875' },
  { stage: 'E8', desc: "Elite Eight cross-region Momentum: one region's S16-cohort avg vs. the other 3, directional", threshold: '\u226432.833' },
  { stage: 'S16', desc: "Sweet 16 cross-region Resume Score: one region's R32-cohort avg vs. the other 3, directional", threshold: '\u226414.25' },
  { stage: 'R32', desc: "Round-of-32-stage AdjDE per-region (SHAKY): one region's own R64-cohort AdjDE avg", threshold: '\u226435.5' },
  { stage: 'R32', desc: "Round-of-32-stage cross-region SOS (SHAKY): one region's R64-cohort avg vs. the other 3, directional", threshold: '\u226411.792' },
  { stage: 'E8', desc: "Elite Eight cross-region AdjDE (SHAKY): one region's S16-cohort avg vs. the other 3, directional", threshold: '\u226427.0' },
  { stage: 'CHAMP', desc: 'Manual fact: champion was AP Top 12 by week 5-6, plus \u2265 3 of 4 hand-researched facts (see code)', threshold: '\u22653 of 4' },
  { stage: 'CHAMP_PATH', desc: 'Champion-path: \u22643 weak-Volatility+ opponents (bottom-15 by field rank) among the 6 real opponents beaten', threshold: '\u22643' },
  { stage: 'CHAMP_PATH', desc: 'Champion-path: \u22645 weak-Momentum opponents among the 6 real opponents beaten', threshold: '\u22645' },
  { stage: 'CHAMP_PATH', desc: 'Champion-path: \u22645 weak-Luck opponents among the 6 real opponents beaten', threshold: '\u22645' },
  { stage: 'CHAMP_PATH', desc: 'Champion-path: \u22641 weak-AdjEM opponent among the 6 real opponents beaten', threshold: '\u22641' },
  { stage: 'CHAMP_PATH', desc: 'Champion-path product floor: (AdjTempo-top-15 count+1)\u00d7(Momentum-bottom-15 count+1)\u00d7(AdjDE-bottom-15 count+1)', threshold: '\u226424' },
];
// The 5 CHAMP_PATH entries above are contiguous and, in this exact order,
// map 1:1 onto the last 5 entries of CHAMP_FRAGILITY_DATA (champ[13..17] --
// confirmed by direct label comparison when this column was added); every
// other OLD_NAMED_CHECKS row is a bespoke hand-written function with no
// shared constant to read a historical value off of, so it stays "N/A".
const CHAMP_PATH_FRAGILITY_START = 13;
{
  let pathIdx = 0;
  for (const c of OLD_NAMED_CHECKS) {
    const risk = c.stage === 'CHAMP_PATH'
      ? fmtRisk(FRAGILITY && FRAGILITY.champ[CHAMP_PATH_FRAGILITY_START + pathIdx++])
      : RISK_NA;
    rows.push({ ...c, cat: 'OLD', risk });
  }
}

// ---- NEW (+/neutral/-): mechanically expanded from the candidate bank ----
const CAT_LABEL = { positive: 'NEW (+)', neutral_shaky: 'NEW (neutral)', negative: 'NEW (\u2212)' };
function describeCandidate(c) {
  const stat = (si) => label(SI_NAME[si] || si);
  if (c.kind === 'single') return `Cohort avg ${stat(c.si)} (${c.transform}) ${dirSym(c.direction)} ${fmtNum(c.cutoff)}`;
  if (c.kind === 'seedcount') return `Count of seed-${c.seed} teams across the whole bracket ${dirSym(c.direction)} ${fmtNum(c.cutoff)}`;
  if (c.kind === 'path') return `Champion-path: count of ${c.band === 'top15' ? 'top-15' : 'bottom-15'} ${stat(c.si)} opponents ${dirSym(c.direction)} ${fmtNum(c.cutoff)}`;
  if (c.kind === 'pair') { const opSym = c.op === 'product' ? '\u00d7' : '(z-diff)'; return `Cohort avg ${stat(c.a)} ${opSym} ${stat(c.b)} ${dirSym(c.direction)} ${fmtNum(c.cutoff)}`; }
  if (c.kind === 'triple') { const opSym = c.op === 'product' ? '\u00d7' : '(z-diff)'; return `Cohort avg ${stat(c.a)} ${opSym} ${stat(c.b)} ${opSym} ${stat(c.c)} ${dirSym(c.direction)} ${fmtNum(c.cutoff)}`; }
  return JSON.stringify(c);
}
// Positional: FRAGILITY.cand is built in exactly this iteration order
// (positive, then neutral_shaky, then negative, each in original array
// order) by both ci/compute_check_fragility.mjs and
// docs/simulator.html's own window.__probeCheckValues() hook.
{
  let candIdx = 0;
  for (const [catKey, list] of Object.entries(candidateData.groups)) {
    if (catKey === 'counts') continue; // non-array metadata tally, not a candidate list
    for (const c of list) {
      const stage = c.stage || 'CHAMP_PATH';
      const risk = fmtRisk(FRAGILITY && FRAGILITY.cand[candIdx++]);
      rows.push({
        stage, cat: CAT_LABEL[catKey], desc: describeCandidate(c), threshold: fmtNum(c.cutoff),
        note: `overall acc ${c.overallAccDelta >= 0 ? '+' : ''}${c.overallAccDelta}pp`, risk,
        // "Phase fifty-eight" 2026, explicit follow-up request ("update the
        // checks pdf"), right after the Phase fifty-six/fifty-seven safety
        // scheme shipped: c.robust is the live blind-leave-one-out
        // classification now embedded directly on every candidate in
        // candidate-groups-data (see that block's own
        // robust_fragile_safety_scheme_2026_phase56 changelog note for the
        // full methodology). true = never fails a blind fold across the 24
        // real seasons, stays a hard gate under old_pos_neutral/old_all
        // exactly like every OLD check. false = fails exactly 1 of 24 blind
        // folds and is now only a hard gate up to this season's own live
        // safety threshold T -- see CANDGROUP_SAFETY_REGRESSIONS in
        // docs/simulator.html. c.robust is undefined for the 18 "path"-kind
        // candidates (not covered by the blind-LOO study), which default to
        // robust/hard-gate the same conservative way the live page does.
        robustLabel: c.robust === false ? 'Fragile (tolerant, up to live T)' : 'Robust (hard gate)',
      });
    }
  }
}

// ---- Render ---------------------------------------------------------------
const CAT_ORDER = ['OLD', 'NEW (+)', 'NEW (neutral)', 'NEW (\u2212)'];
const CAT_CLASS = { 'OLD': 'cat-old', 'NEW (+)': 'cat-pos', 'NEW (neutral)': 'cat-neu', 'NEW (\u2212)': 'cat-neg' };

// Every OLD (shipped 404) row is, and always has been, an unconditional
// hard gate -- the Phase fifty-six/fifty-seven safety scheme only ever
// applies to the research-candidate bank (NEW +/neutral/-), so OLD rows
// default to "Robust (hard gate)" here rather than being left blank.
for (const r of rows) { if (r.robustLabel === undefined) r.robustLabel = 'Robust (hard gate)'; }

let body = '';
const totalByCat = {};
for (const cat of CAT_ORDER) totalByCat[cat] = rows.filter(r => r.cat === cat).length;
body += '<div class="warn"><strong>Totals:</strong> ' +
  CAT_ORDER.map(c => `${c}: ${totalByCat[c].toLocaleString()}`).join(' &middot; ') +
  ` &middot; grand total: ${rows.length.toLocaleString()}</div>`;

const fragileCount = rows.filter(r => r.robustLabel.startsWith('Fragile')).length;
body += '<div class="warn" style="margin-top:6px;"><strong>"Robust / Fragile" column:</strong> added this phase, right after the ' +
  'safety-first adaptive-threshold scheme shipped into docs/simulator.html. Robust means the check never fails a genuinely blind ' +
  '24-fold leave-one-out test (recompute from the other 23 real seasons, check whether the held-out season\u2019s real outcome would ' +
  'have passed) and stays an unconditional hard gate, exactly as every check always has been. Fragile means it fails exactly 1 of ' +
  '24 blind folds (isolated single-season outliers, never clustered) and is now only a hard gate up to this season\u2019s own live ' +
  'safety threshold T -- computed from pre-game seed-strength-gap features (AdjEM 1-vs-4-seed gap for old_pos_neutral; AdjDE ' +
  '4-vs-13-seed gap + natrank 1-vs-5-seed gap for old_all), not a flat constant, which is what lets both research stacks reach ' +
  'literal 24/24 blind survival instead of the 23/24 ceiling a flat threshold is mathematically unable to beat. This only ever ' +
  'applies to NEW (research-candidate) rows -- every OLD row is, and always was, a hard gate. ' + fragileCount.toLocaleString() +
  ' of ' + rows.length.toLocaleString() + ' rows are fragile under this classification. See ' +
  'ci/robust_fragile_threshold_test.mjs / ci/safety_scheme_live_test.mjs for the measured Monte Carlo selectivity/accuracy cost of ' +
  'this choice.</div>';

const riskModeled = rows.filter(r => r.risk && r.risk !== RISK_NA).length;
body += '<div class="warn" style="margin-top:6px;"><strong>"Est. break risk" column:</strong> the heuristic chance a genuinely ' +
  'new real season ties or exceeds this check\u2019s historical worst case, derived from the same 23 real seasons every ' +
  'cutoff on this page is built from (treating seasons as exchangeable: a check with zero padding beyond its historical ' +
  'worst case gets roughly 1-in-24, 4.17%; more padding relative to the check\u2019s own typical year-to-year movement ' +
  'near the edge lowers that estimate). This is a heuristic extrapolation from 23 seasons, not a rigorous statistical ' +
  'forecast, and checks are not independent of each other (many share the same underlying stat) -- read it as a relative ' +
  'ranking of which checks sit closest to their historical edge, not a precise probability. ' + riskModeled.toLocaleString() +
  ' of ' + rows.length.toLocaleString() + ' rows have a modeled value; the rest (bespoke hand-coded checks with no shared ' +
  'constant to read a historical value off of, plus "path"-kind research candidates) are marked N/A rather than guessed. ' +
  'Notably, almost every research candidate (NEW, not yet shipped) comes back at exactly the 4.17% base rate -- unlike ' +
  'shipped (OLD) checks, which get a deliberate margin added before they ship, research candidates\u2019 cutoffs are set ' +
  'at the bare historical worst case with zero padding by construction, so this column shows them all sitting right at ' +
  'that edge. See ci/compute_check_fragility.mjs for the full methodology.</div>';

for (const stage of STAGE_ORDER) {
  const stageRows = rows.filter(r => r.stage === stage);
  if (!stageRows.length) continue;
  body += `<h2>${esc(STAGE_LABEL[stage])} <span class="stagecount">(${stageRows.length.toLocaleString()} checks)</span></h2>`;
  for (const cat of CAT_ORDER) {
    const catRows = stageRows.filter(r => r.cat === cat);
    if (!catRows.length) continue;
    body += `<h3 class="${CAT_CLASS[cat]}">${esc(cat)} <span class="stagecount">(${catRows.length.toLocaleString()})</span></h3>`;
    body += '<table class="checktable"><thead><tr><th>Check</th><th>Threshold</th><th title="Heuristic chance a new real season breaks this check -- see the legend above">Est. break risk</th>' +
      '<th title="Hard gate always, or tolerant up to this season\'s live safety threshold -- see the legend above">Robust / Fragile</th><th>Note</th></tr></thead><tbody>';
    for (const r of catRows) {
      const riskClass = r.risk === RISK_NA ? 'fine' : 'num risk';
      const robustClass = r.robustLabel.startsWith('Fragile') ? 'fragile' : 'fine';
      body += `<tr><td>${esc(r.desc)}</td><td class="num">${esc(r.threshold || '')}</td><td class="${riskClass}">${esc(r.risk || RISK_NA)}</td>` +
        `<td class="${robustClass}">${esc(r.robustLabel)}</td><td class="fine">${esc(r.note || '')}</td></tr>`;
    }
    body += '</tbody></table>';
  }
}

const css = `
  h2 { page-break-before: always; }
  h2:first-of-type { page-break-before: auto; }
  h3 { font-size: 11px; margin: 10px 0 4px; }
  .stagecount { font-weight: normal; color: #8a8f99; font-size: 10px; }
  .cat-old { color: #1b2a4a; } .cat-pos { color: #1c7a3c; } .cat-neu { color: #8a6d00; } .cat-neg { color: #a23; }
  table.checktable { font-size: 8.5px; }
  table.checktable th, table.checktable td { padding: 2px 6px; }
  table.checktable td.num { white-space: nowrap; text-align: right; font-variant-numeric: tabular-nums; }
  table.checktable td.risk { font-weight: 600; }
  table.checktable td.fine { color: #8a8f99; font-size: 8px; white-space: nowrap; }
  table.checktable td.fragile { color: #a23; font-size: 8px; white-space: nowrap; font-weight: 600; }
`;

await renderReportPdf({
  title: 'Every Check in Bracket Baker',
  subtitle: `Grouped by round/stage, then by status: OLD (${totalByCat['OLD']} shipped) / NEW (+) (${totalByCat['NEW (+)']} research, improved accuracy) / ` +
    `NEW (neutral) (${totalByCat['NEW (neutral)']}, no measured effect) / NEW (\u2212) (${totalByCat['NEW (\u2212)']} research, hurt accuracy but non-vacuous &amp; non-redundant, ` +
    `only live under + ALL qualifying) &middot; ${fragileCount.toLocaleString()} of ${rows.length.toLocaleString()} rows are Fragile under the live safety scheme (see legend) ` +
    `&middot; source: docs/simulator.html's own embedded check data, read live, not hand-copied -- these counts are computed from that data, never hardcoded`,
  bodyHtml: `<style>${css}</style>${body}`,
  footer: esc('Generated by ci/build_all_checks_pdf.mjs. "Combined-229" rows are a Phase-26 block shipped together, ' +
    'not individually named in the UI -- each row here is still one real, individually-evaluated check, reconstructed ' +
    'from the exact spec table the simulator itself uses (COMBINED229_TRIPLES_BY_COHORT / COMBINED229_P17). A small ' +
    'number of other OLD checks (~41) have no single named JS constant to expand mechanically and were hand-encoded ' +
    'from a direct line-by-line read of regionStageOk()/ncStageOk()/passesChampionProfile()/passesPathChecks() -- see ' +
    'that script\'s source comments for exactly which. "Est. break risk" is a heuristic from ci/compute_check_fragility.mjs, ' +
    'run separately against docs/simulator.html\'s own window.__probeCheckValues() hook -- see the legend near the top of ' +
    'this PDF for the full methodology and its caveats. "Robust / Fragile" reflects the safety-first adaptive-threshold ' +
    'scheme shipped this session (see that legend entry above); research/check_fragility.json and this PDF were both ' +
    'regenerated after fixing a bug where natrank was never actually copied onto the live page\'s working team data when ' +
    'loading a real season (loadHistoricalYear() silently dropped it, same failure mode Phase twenty-two already fixed once ' +
    'for Quality Elo/Clutch Elo/Recent-Quality Elo) -- every natrank-involving row\'s "Est. break risk" here reflects that fix.'),
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF}: ${rows.length} total checks (${CAT_ORDER.map(c => `${c}=${totalByCat[c]}`).join(', ')})`);
