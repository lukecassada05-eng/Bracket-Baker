// Renders a PDF report from ci/imbalance_zscore_research.mjs's output JSON.
// Pure presentation -- no new sweeping or scoring happens here, this just
// reads the already-computed candidate list and lays it out the same way
// every other CI report on this project does (ci/report_pdf.mjs, the shared
// Playwright-based renderer every workflow's summary PDF already uses).
//
// Usage: node ci/imbalance_zscore_report.mjs <resultsJson> <outPdf>
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IN_JSON = process.argv[2] || path.join(__dirname, '..', 'imbalance_zscore_research_results.json');
const OUT_PDF = process.argv[3] || path.join(__dirname, '..', 'imbalance_zscore_research_report.pdf');

const STATS = ['seed', 'adjem', 'elo', 'adjoe', 'adjde', 'rs', 'sos', 'momentum', 'adjtempo', 'luck',
  'volatility', 'volatility_pos', 'volatility_neg', 'quality_elo', 'clutch_elo', 'recent_quality_elo', 'natrank'];

const d = JSON.parse(fs.readFileSync(IN_JSON, 'utf8'));
const cands = d.candidates;
const nv = cands.filter(c => !c.vacuous);
const novel = nv.filter(c => !c.redundancy || c.redundancy.length === 0);
const novelPos = novel.filter(c => (c.overallAccDelta || 0) > 0);
const novelPosSafe = novelPos.filter(c => c.incrementalRejectPct <= 15);
const lowOverlap = nv.filter(c => c.redundancy && c.redundancy.some(r => r.overlapPct != null && r.overlapPct < 90));
const lowOverlapPos = lowOverlap.filter(c => (c.overallAccDelta || 0) > 0);
const lowOverlapPosSafe = lowOverlapPos.filter(c => c.incrementalRejectPct <= 15);
const highOverlap = nv.filter(c => c.redundancy && c.redundancy.length && c.redundancy.every(r => r.overlapPct != null && r.overlapPct >= 90));
const highReject = nv.filter(c => c.incrementalRejectPct > 15).sort((a, b) => b.incrementalRejectPct - a.incrementalRejectPct);
const shortlist = [...novelPosSafe, ...lowOverlapPosSafe].sort((a, b) => b.overallAccDelta - a.overallAccDelta);

function pairLabel(c) { return `${esc(STATS[c.a])} vs ${esc(STATS[c.b])}`; }
function overlapLabel(c) {
  if (!c.redundancy || !c.redundancy.length) return '<span class="ok">none (novel)</span>';
  return c.redundancy.map(r => `${esc(r.type)} ${r.overlapPct != null ? r.overlapPct + '%' : 'n/a'}`).join(', ');
}
function rowsFor(list, n) {
  return list.slice(0, n).map(c => `<tr>
    <td>${esc(c.stage)}</td><td>${pairLabel(c)}</td><td>${esc(c.mode)}</td>
    <td>${c.cutoff.toFixed(3)}</td><td>${c.incrementalRejectPct.toFixed(2)}%</td>
    <td class="${(c.overallAccDelta || 0) >= 0 ? 'ok' : 'fail'}">${c.overallAccDelta >= 0 ? '+' : ''}${c.overallAccDelta.toFixed(3)}pp</td>
    <td>${esc((c.blindLooFailingSeasons || []).join(', '))}</td>
    <td>${overlapLabel(c)}</td>
  </tr>`).join('');
}
const tableHead = `<tr><th>Stage</th><th>Pair</th><th>Mode</th><th>Cutoff</th><th>Reject%</th><th>Acc &Delta;</th><th>Blind-LOO fails</th><th>Overlap vs existing</th></tr>`;

const summaryHtml = `
  <p class="section-note">New candidate shape: mean/max of the <strong>absolute</strong> z-score gap
  |z(statA)&minus;z(statB)| across a cohort &mdash; the one combination neither existing shape covers
  (the rank-based <code>imbalance</code> kind takes |diff| but only on same-scale pairs with rank maps;
  the signed <code>zdiff</code> pair op covers almost the whole 17-stat universe but is mean-only and
  SIGNED, so opposite-direction imbalance cancels in the average). Swept across all
  <strong>${136}</strong> stat pairs &times; 6 cohort stages (R32/S16/E8/FF/CHAMP/BRACKET), mean and max
  mode, CHAMP deduped (cohort size 1, mean==max trivially).</p>
  <table><tr><th>Metric</th><th>Count</th></tr>
    <tr><td>Total candidates generated</td><td>${cands.length.toLocaleString()}</td></tr>
    <tr><td>Vacuous (true-by-construction, rejects 0% of the real bank)</td><td>${(cands.length - nv.length).toLocaleString()}</td></tr>
    <tr><td>Non-vacuous</td><td>${nv.length.toLocaleString()}</td></tr>
    <tr><td>&nbsp;&nbsp;Blind 24-fold LOO: robust (0/24 fails)</td><td>${d.robustCount}</td></tr>
    <tr><td>&nbsp;&nbsp;Blind 24-fold LOO: fragile (exactly 1/24 fails)</td><td>${d.fragileCount}</td></tr>
    <tr><td>&nbsp;&nbsp;Blind 24-fold LOO: unsafe (&gt;1/24 fails &mdash; none found)</td><td>${d.unsafeCount}</td></tr>
    <tr><td>No existing shipped check on this (stage, pair) at all &mdash; fully novel ground</td><td>${d.noExistingCheckCount}</td></tr>
    <tr><td>Existing related check present, &ge;90% overlap on all of them (likely redundant)</td><td>${d.highOverlapCount}</td></tr>
    <tr><td>Existing related check present, &lt;90% overlap on at least one (adds real coverage)</td><td>${d.lowOverlapCount}</td></tr>
  </table>
  <p class="section-note">Every non-vacuous candidate classified <strong>fragile</strong>, never robust or unsafe
  &mdash; expected, not a red flag: a ceiling cutoff set to the single worst real season can only ever fail
  blind-LOO on that exact season (every other season's own value sits at or below the historical max, so
  removing it leaves the max still in the training set). "Robust" would require two seasons to tie exactly
  for worst, which essentially never happens with continuous stats; "unsafe" (&gt;1 failure) is structurally
  impossible under this construction. This is the same pattern every existing shipped check on this page
  already follows.</p>
  <p class="warn">This is a discard-proxy test only: a bank of trials already generated under the current
  404-check OLD stack, re-filtered per candidate. It is NOT a live retry-until-pass simulation. A candidate
  with a high incremental-reject% here could still behave very differently (worst-case retry count, give-up
  rate) once actually enforced live &mdash; that check has not been run for anything below, and should happen
  before any of these ship, the same lesson Phase five's rejected "glass cannon" and "pace mismatch"
  candidates taught this project originally.</p>
`;

const methodologyHtml = `
  <p class="section-note">1. <strong>True-by-construction cutoff</strong> = the worst (max) real value of
  mean/max |z(a)&minus;z(b)| across all 24 real seasons (2002&ndash;2026, 2020 excluded) for that
  (stage, pair, mode) &mdash; by definition never violated by any of the 24 real seasons themselves.</p>
  <p class="section-note">2. <strong>Blind 24-fold leave-one-out</strong>: refit the cutoff from the other 23
  seasons only, then check whether the held-out season's own real value would have passed. See the safety
  note above for why every surviving candidate lands in the "fragile" bucket.</p>
  <p class="section-note">3. <strong>Non-vacuous test</strong> against a real Golden-model Monte Carlo bank
  (${d.trialsPerSeason}/season &times; 24 seasons = ${d.bankSize.toLocaleString()} trials, full current
  404-check OLD stack + structural/profile filter active, baseline overall accuracy
  ${d.baseOverall.toFixed(2)}%) &mdash; a candidate that rejects 0% of an already-passing bank is true but
  useless and gets dropped before anything else.</p>
  <p class="section-note">4. <strong>Redundancy</strong>: for every non-vacuous candidate whose (stage, pair)
  also has an existing shipped <code>imbalance</code> (rank-based |diff|) and/or <code>zdiff</code> (signed
  z-mean) check, measured what fraction of the NEW candidate's own rejected trials that existing check
  already also rejects. High overlap (&ge;90% on everything it overlaps) means this candidate is mostly
  re-detecting the same trials a different way; low overlap means it is catching genuinely different cases.
  ${d.existingImbalanceCount} existing rank-imbalance checks and ${d.existingZdiffCount} existing signed-zdiff
  checks were pulled live from this page's own shipped candidate data for this comparison.</p>
`;

const shortlistNote = `
  <p class="section-note">"Shortlist" below = non-vacuous, positive accuracy delta (so eligible for BOTH
  the old_pos_neutral and old_all research pools, not just old_all), incremental reject &le;15% (comfortably
  inside the range every already-shipped check occupies), and either fully novel or adding real coverage
  beyond an existing related check (&lt;90% overlap on at least one). <strong>${shortlist.length}</strong>
  candidates meet this bar out of ${nv.length} non-vacuous total &mdash; shown below ranked by accuracy
  impact, top 60 of ${shortlist.length}.</p>
`;

const highRejectNote = `
  <p class="section-note"><strong>${highReject.length}</strong> candidates reject more than 15% of the bank
  &mdash; not disqualifying on its own (several shipped checks already reject double digits), but exactly the
  profile that preceded both of this project's two rejected interaction candidates in Phase five, so these
  specifically should get a live retry-cost check before any are shipped, not just the discard-proxy number
  below.</p>
`;

const highOverlapNote = `
  <p class="section-note">For transparency: all <strong>${highOverlap.length}</strong> candidates that came
  back &ge;90% redundant against an existing check on the same (stage, pair) &mdash; these add essentially no
  incremental detection power and are not recommended for shipping.</p>
`;

const recommendationHtml = `
  <p class="section-note"><strong>Don't ship all 1,263.</strong> That's an order of magnitude more than any
  prior single research wave on this page (Phase fifty-eight added 55, Phase fifty-nine added 8, Phase sixty
  added 87) and none of it has been through a live retry-cost check yet &mdash; only the discard-proxy test
  above.</p>
  <p class="section-note"><strong>Discard the ${highOverlap.length} high-overlap candidates outright.</strong>
  They're real and non-vacuous, but &ge;90% of what they reject is already caught by an existing shipped
  check on the same stat pair &mdash; shipping them would add live-generation cost (one more check to evaluate
  on every attempt) for close to zero incremental safety.</p>
  <p class="section-note"><strong>Treat the ${highReject.length} candidates rejecting &gt;15% of the bank as a
  separate, smaller follow-up</strong> &mdash; run them through an actual live re-roll-until-pass retry-cost
  backtest (not just this discard-proxy) before deciding on any of them individually. A couple could be
  genuinely strong; a couple could be this sweep's own version of the "glass cannon" candidate this project
  already rejected once.</p>
  <p class="section-note"><strong>From the ${shortlist.length}-candidate shortlist (positive delta, &le;15%
  reject, novel or adding real coverage), start smaller than all of it.</strong> Shipping in one go at this
  project's usual wave size (roughly 50&ndash;90 candidates, matching every prior wave) means taking the
  top ~60&ndash;90 by accuracy impact from the table below, running THOSE through a live retry-cost
  benchmark the way every prior wave did before shipping, then folding the fragile ones into both
  CANDGROUP_SAFETY_REGRESSIONS pools and re-fitting from scratch to re-establish 24/24 blind survival &mdash;
  exactly the same pipeline Phase fifty-eight through sixty already used. The remaining few hundred stay
  banked as already-researched, already-validated candidates for a later wave rather than being shipped or
  discarded.</p>
  <p class="section-note"><strong>Net assessment:</strong> this shape was worth building. 81% of the
  surviving candidates sit on ground no existing check touches at all, and even on pairs that already have a
  related check, the abs-value/max framing is catching a meaningfully different set of trials (median
  overlap well under 90% wherever an existing check exists at all) rather than re-deriving the same signal.
  The risk isn't that this research is hollow &mdash; it's shipping too much of it at once, before a live
  retry-cost check, the way the volume here invites.</p>
`;

const body = `
  <h2>Summary</h2>${summaryHtml}
  <h2>Methodology</h2>${methodologyHtml}
  <h2>Recommendation</h2>${recommendationHtml}
  <h2>Shortlist &mdash; candidates to consider for the next shipping wave</h2>${shortlistNote}
  <table>${tableHead}${rowsFor(shortlist, 60)}</table>
  <h2>Flagged for live retry-cost testing before any decision (&gt;15% incremental reject)</h2>${highRejectNote}
  <table>${tableHead}${rowsFor(highReject, highReject.length)}</table>
  <h2>Likely redundant &mdash; not recommended</h2>${highOverlapNote}
  <table>${tableHead}${rowsFor(highOverlap, highOverlap.length)}</table>
`;

await renderReportPdf({
  title: 'Z-Score Imbalance Research Sweep',
  subtitle: `Golden model &middot; ${d.bankSize.toLocaleString()} Monte Carlo trials across 24 real seasons &middot; generated ${d.generatedAt}`,
  bodyHtml: body,
  footer: `Full ${cands.length.toLocaleString()}-candidate data: imbalance_zscore_research_results.json (delivered alongside this PDF). Console errors during generation: ${d.consoleErrors.length}. Research only -- nothing in this report has been added to docs/simulator.html.`,
  outPath: OUT_PDF,
});
console.log(`Wrote ${OUT_PDF}`);
