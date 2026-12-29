// "Phase forty-five" 2026, explicit request: "could you update the checks pdf
// and add a new column that predicts the chance that individual check will
// fail next year?"
//
// Walks every real historical season (same #yearSelect/#loadYearBtn loop as
// ci/tbc_check.mjs) and calls docs/simulator.html's own
// window.__probeCheckValues() hook on each one -- it returns the raw scalar
// every structural/research check actually computed for that season, read
// straight off the same rank/Z maps the live checks themselves use (so there
// is no separate reimplementation of any check's formula here, and no way
// for this script's numbers to silently drift from what the page runs).
//
// From the 23 real per-season values for a given check, this script derives
// a heuristic "chance this check rejects a genuinely new season" the same
// way the page's own champion-fragility table already reasons about it
// (see champFragilityHtml()'s comment in docs/simulator.html): treating
// seasons as exchangeable, a check sitting exactly at its historical worst
// case (zero slack) has roughly a 1-in-24 (1/(23+1)) chance of being tied or
// broken by a new, genuinely independent season. A check with real slack
// (padding beyond the worst case) is safer than that in proportion to how
// large the slack is relative to the check's own typical year-to-year
// movement near the edge (the gap between the worst and second-worst of the
// 23) -- estimated here as base_rate * exp(-slack / local_gap), which
// reduces to exactly the established 1/24 figure at slack=0 and decays
// smoothly for larger slack. This is a heuristic extrapolation from 23
// historical seasons, NOT a rigorous statistical forecast -- it has no way
// to see a genuinely unprecedented future season coming, and checks are not
// independent of each other (many share the same underlying stat), so it
// should be read as a relative ranking of which checks sit closest to their
// historical edge, not a precise probability. See the PDF's own legend text
// for the same caveat in context.
//
// Usage: node ci/compute_check_fragility.mjs [docs/simulator.html] [out.json]
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PATH = process.argv[2] || path.join(__dirname, '..', 'docs', 'simulator.html');
const OUT_JSON = process.argv[3] || path.join(__dirname, '..', 'research', 'check_fragility.json');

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
const COMBINED229_TRIPLES_BY_COHORT = extractConst('COMBINED229_TRIPLES_BY_COHORT');
const COMBINED229_P17 = extractArrayConst('COMBINED229_P17');
const CHAMP_FRAGILITY_DATA = extractArrayConst('CHAMP_FRAGILITY_DATA');

const N = 23; // real seasons on file (2003-2026, excl. 2020)
const BASE_RATE = 1 / (N + 1);

// badness-orientation + slack/gap/probability, shared by every numeric
// check derived from a live-probed 23-value series.
function fragilityFromSeries(values, cutoff, direction) {
  const finite = values.filter(v => v != null && isFinite(v));
  if (finite.length < 2) return { n: finite.length, worst: null, second: null, slack: null, p: null, note: 'insufficient historical data' };
  const badness = finite.map(v => direction === 'floor' ? -v : v);
  const cutoffBadness = direction === 'floor' ? -cutoff : cutoff;
  badness.sort((a, b) => b - a); // descending: index 0 = worst (closest to/over cutoff)
  const worstBadness = badness[0], secondBadness = badness[1];
  const slack = cutoffBadness - worstBadness; // >= 0 for a true-by-construction check
  const gap = worstBadness - secondBadness; // >= 0
  let p;
  if (slack <= 0) p = BASE_RATE;
  else if (gap <= 0) p = BASE_RATE;
  else p = BASE_RATE * Math.exp(-slack / gap);
  return {
    n: finite.length,
    worst: direction === 'floor' ? -worstBadness : worstBadness,
    second: direction === 'floor' ? -secondBadness : secondBadness,
    slack: Math.round(slack * 1000) / 1000,
    p,
  };
}
// Pre-oriented version for champ-fragility rows, which already give slack
// directly (read from CHAMP_FRAGILITY_DATA, no live recomputation needed --
// see docs/simulator.html's own comment on that table).
function fragilityFromSlackGap(slack, gap) {
  if (slack == null) return { p: null, note: 'insufficient historical data' };
  let p;
  if (slack <= 0) p = BASE_RATE;
  else if (gap == null || gap <= 0) p = BASE_RATE;
  else p = BASE_RATE * Math.exp(-slack / gap);
  return { slack, p };
}

(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] }); // same fix as ci/multi_year_backtest.mjs -- real CI failure traced to Chromium's renderer exhausting Linux CI's default /dev/shm during a long session
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push(String(err)));

  await page.goto('file://' + path.resolve(PAGE_PATH));
  await page.waitForSelector('#yearSelect');
  const years = await page.evaluate(() => Array.from(document.getElementById('yearSelect').options).map(o => parseInt(o.value, 10)));

  // Accumulate one series per check across all 23 seasons.
  const groupSeries = {}; // groupSeries[stage][stat] = [values]
  const interactionSeries = {};
  const combined229Series = {}; // combined229Series[cohort] = [[v_season0...], ...] indexed by spec position
  const p17Series = {};
  const champMomTempo = [];
  // candidate-groups-data's `groups` object carries a non-array `counts`
  // metadata key alongside positive/neutral_shaky/negative (added "Phase
  // fifty-six" era) -- exclude it here so this reduce doesn't try to read
  // .length off a plain {positive,neutral_shaky,negative} tally object.
  const candSeries = Array(Object.entries(candidateData.groups).filter(([k]) => k !== 'counts').reduce((s, [, g]) => s + g.length, 0)).fill(null).map(() => []);

  let seasonsProbed = 0;
  for (const season of years) {
    await page.selectOption('#yearSelect', { value: String(season) });
    await page.click('#loadYearBtn');
    const r = await page.evaluate(() => window.__probeCheckValues());
    if (r.error) { console.error(`season ${season}: ${r.error}`); continue; }
    seasonsProbed++;
    for (const stage in r.group) {
      groupSeries[stage] = groupSeries[stage] || {};
      for (const stat in r.group[stage]) {
        (groupSeries[stage][stat] = groupSeries[stage][stat] || []).push(r.group[stage][stat]);
      }
    }
    for (const stage in r.interaction) {
      interactionSeries[stage] = interactionSeries[stage] || {};
      for (const key in r.interaction[stage]) {
        (interactionSeries[stage][key] = interactionSeries[stage][key] || []).push(r.interaction[stage][key]);
      }
    }
    for (const cohort in r.combined229) {
      combined229Series[cohort] = combined229Series[cohort] || r.combined229[cohort].map(() => []);
      r.combined229[cohort].forEach((v, i) => combined229Series[cohort][i].push(v));
    }
    for (const key in r.p17) {
      (p17Series[key] = p17Series[key] || []).push(r.p17[key]);
    }
    champMomTempo.push(r.champ.momentumAdjtempoProduct);
    r.cand.forEach((v, i) => candSeries[i].push(v));
  }

  console.log(`Probed ${seasonsProbed}/${years.length} seasons. Console errors: ${consoleErrors.length}`);
  if (consoleErrors.length) console.error(consoleErrors);

  // ---- OLD: GROUP_CUTOFFS (all ceiling) ----
  const GROUP_CUTOFFS = { R32: extractConst('R32_GROUP_CUTOFFS'), S16: extractConst('S16_GROUP_CUTOFFS'), E8: extractConst('E8_GROUP_CUTOFFS'), FF: extractConst('FF_GROUP_CUTOFFS'), NC: extractConst('NC_GROUP_CUTOFFS') };
  const group = {};
  for (const stage in GROUP_CUTOFFS) {
    group[stage] = {};
    for (const stat in GROUP_CUTOFFS[stage]) {
      const series = (groupSeries[stage] || {})[stat] || [];
      group[stage][stat] = fragilityFromSeries(series, GROUP_CUTOFFS[stage][stat], 'ceiling');
    }
  }

  // ---- OLD: INTERACTION_CUTOFFS (all ceiling) ----
  const INTERACTION_CUTOFFS = { R32: extractConst('R32_INTERACTION_CUTOFFS'), S16: extractConst('S16_INTERACTION_CUTOFFS'), E8: extractConst('E8_INTERACTION_CUTOFFS'), FF: extractConst('FF_INTERACTION_CUTOFFS'), NC: extractConst('NC_INTERACTION_CUTOFFS') };
  const interaction = {};
  for (const stage in INTERACTION_CUTOFFS) {
    interaction[stage] = {};
    for (const key in INTERACTION_CUTOFFS[stage]) {
      const series = (interactionSeries[stage] || {})[key] || [];
      interaction[stage][key] = fragilityFromSeries(series, INTERACTION_CUTOFFS[stage][key], 'ceiling');
    }
  }

  // ---- OLD: Combined-229 triples (all ceiling) + P17 (all ceiling) ----
  const combined229 = {};
  for (const cohort in COMBINED229_TRIPLES_BY_COHORT) {
    combined229[cohort] = COMBINED229_TRIPLES_BY_COHORT[cohort].map((spec, i) =>
      fragilityFromSeries((combined229Series[cohort] || [])[i] || [], spec.cutoff, 'ceiling'));
  }
  const p17 = {};
  for (const spec of COMBINED229_P17) {
    p17[spec.key] = fragilityFromSeries(p17Series[spec.key] || [], spec.cutoff, 'ceiling');
  }

  // ---- CHAMP/CHAMP_PATH: from the page's own precomputed CHAMP_FRAGILITY_DATA, plus the one live-probed extra ----
  const champ = CHAMP_FRAGILITY_DATA.map(row => ({ label: row.label, ...fragilityFromSlackGap(row.slack, row.worstValue - row.secondValue) }));
  const champExtra = fragilityFromSeries(champMomTempo, 42, 'floor'); // momentumAdjtempoProductMin cutoff, see CHAMP_PROFILE_THRESHOLDS

  // ---- NEW: research candidates (positional, same order as CANDIDATE_GROUPS.positive/neutral_shaky/negative) ----
  const candFlat = [...candidateData.groups.positive, ...candidateData.groups.neutral_shaky, ...candidateData.groups.negative];
  const cand = candFlat.map((c, i) => fragilityFromSeries(candSeries[i] || [], c.cutoff, c.direction));

  const result = { generatedAt: new Date().toISOString(), seasonsProbed, baseRate: BASE_RATE, group, interaction, combined229, p17, champ, champExtra, cand };
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(result));
  console.log(`Wrote ${OUT_JSON}`);
  await browser.close();
})();
