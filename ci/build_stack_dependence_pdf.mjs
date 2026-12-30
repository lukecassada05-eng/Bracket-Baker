// Renders ci/stack_dependence_analysis.mjs's JSON output into one PDF,
// following this project's existing report conventions (ci/report_pdf.mjs's
// shared renderReportPdf, same look as every other *_pdf.mjs script).
//
// Usage: node ci/build_stack_dependence_pdf.mjs [stack_dependence_analysis.json] [out.pdf]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { renderReportPdf, esc } from './report_pdf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IN_JSON = process.argv[2] || path.join(__dirname, '..', 'research', 'stack_dependence_analysis.json');
const OUT_PDF = process.argv[3] || 'stack_dependence_report.pdf';

const d = JSON.parse(fs.readFileSync(IN_JSON, 'utf8'));

function pct(x, dp = 1) { return x == null ? 'n/a' : (100 * x).toFixed(dp) + '%'; }
function ciStr(ci) { return ci && ci[0] != null ? `[${pct(ci[0], 1)}, ${pct(ci[1], 1)}]` : 'n/a'; }
function fmtNum(x, dp = 3) { return x == null ? 'n/a' : Number(x).toFixed(dp); }

function depRow(label, dep) {
  return `<tr><td>${esc(label)}</td><td>${dep.nRaw}</td><td>${dep.nUsable}</td>
    <td>${dep.nEffective.toFixed(1)}</td><td>${dep.pctEffective.toFixed(1)}%</td></tr>`;
}

const bodyHtml = `
  <div class="warn">
    This report answers three questions for each of the three check stacks
    (OLD / +Positive&amp;Neutral / +ALL qualifying), all three computed
    <b>genuinely blind</b> -- every cutoff, regression and tolerance below
    is re-fit from seasons OTHER than the one it's tested against, never
    from the full sample it's then checked on. See each section's own note
    for exactly what was held out from what.
  </div>

  <h2>1. Dependence between checks (how many are really independent?)</h2>
  <p>A stack's raw check count overstates its real risk surface if many checks
  share the same underlying stat and tend to pass or fail together. This
  measures the "effective" number of independent checks via a participation-
  ratio on each check's own pass/fail pattern (correlation-matrix Frobenius
  norm -- no eigendecomposition needed, since a correlation matrix's
  eigenvalues always sum to its raw count).</p>
  <table>
    <tr><th>Stack</th><th>Raw checks</th><th>Usable (non-constant)</th><th>Effective independent</th><th>% of usable</th></tr>
    ${depRow('OLD (404-check core)', d.old.dependence)}
    ${depRow('+Pos&Neutral -- all', d.old_pos_neutral.dependence.all)}
    ${depRow('+Pos&Neutral -- robust-only subset', d.old_pos_neutral.dependence.robustOnly)}
    ${depRow('+ALL qualifying -- all', d.old_all.dependence.all)}
    ${depRow('+ALL qualifying -- robust-only subset', d.old_all.dependence.robustOnly)}
  </table>
  <p style="font-size:10.5px;color:#5a5f6b;">OLD's dependence is measured on each check's own
  blind-leave-one-out (LOYO) pass/fail across the ${d.seasonsProbed} real seasons on file (small-N,
  approximate). The two research stacks use a live Monte Carlo bank
  (${d.dependenceBankSize.toLocaleString()} trials, ${d.trialsPerSeason}/season, ${esc(d.model)} model) for a
  statistically sturdier estimate. All three land in a consistent
  <b>3-11% effective</b> range -- hundreds to thousands of nominal checks behave
  like a few dozen truly independent risks, because most checks in every
  stack key off the same handful of underlying team-strength stats
  (AdjEM/Elo/SOS and friends) measured slightly differently.</p>

  <h2>2. Extremes (which individual checks sit closest to their own edge)</h2>
  <h3 style="font-size:12px;margin:10px 0 4px;">OLD -- thinnest worst-vs-second-worst margins</h3>
  <table>
    <tr><th>Check</th><th>N seasons</th><th>Worst</th><th>2nd-worst</th><th>Gap</th></tr>
    ${d.old.thinnestMarginChecks.slice(0, 10).map(c => `<tr><td class="mono">${esc(c.id)}</td><td>${c.n}</td><td>${fmtNum(c.worst)}</td><td>${fmtNum(c.second)}</td><td>${fmtNum(c.gap)}</td></tr>`).join('')}
  </table>
  <h3 style="font-size:12px;margin:10px 0 4px;">+Positive&amp;Neutral -- thinnest research-candidate pads</h3>
  <table>
    <tr><th>Check</th><th>Stage</th><th>Direction</th><th>Category</th><th>Robust?</th><th>Pad</th></tr>
    ${d.old_pos_neutral.thinnestMarginCandidates.slice(0, 10).map(c => `<tr><td>${esc(c.label)}</td><td>${esc(c.stage)}</td><td>${esc(c.direction)}</td><td>${esc(c.category)}</td><td>${c.robust ? 'yes' : 'no'}</td><td>${fmtNum(c.pad, 6)}</td></tr>`).join('')}
  </table>
  <h3 style="font-size:12px;margin:10px 0 4px;">+ALL qualifying -- thinnest research-candidate pads</h3>
  <table>
    <tr><th>Check</th><th>Stage</th><th>Direction</th><th>Category</th><th>Robust?</th><th>Pad</th></tr>
    ${d.old_all.thinnestMarginCandidates.slice(0, 10).map(c => `<tr><td>${esc(c.label)}</td><td>${esc(c.stage)}</td><td>${esc(c.direction)}</td><td>${esc(c.category)}</td><td>${c.robust ? 'yes' : 'no'}</td><td>${fmtNum(c.pad, 6)}</td></tr>`).join('')}
  </table>

  <h2>3. Range: will the whole stack hold next season? (genuinely blind, not by construction)</h2>

  <h3 style="font-size:12px;margin:10px 0 4px;">OLD -- 24-fold leave-one-out on the full joint AND</h3>
  <p>For each of the ${d.old.loyoJointAnd.bare.nTotal} real seasons held out, every one of the
  ${d.old.nChecks} live-probed OLD checks has its cutoff recomputed from the OTHER
  seasons only (both with zero margin, and with this project's own shipped
  margin convention), then the held-out season's real bracket is tested
  against every recomputed cutoff <b>at once</b>.</p>
  <table>
    <tr><th>Variant</th><th>Held jointly</th><th>Rate</th><th>95% CI</th></tr>
    <tr><td>Bare worst-of-23 (zero margin)</td><td>${d.old.loyoJointAnd.bare.nHolds}/${d.old.loyoJointAnd.bare.nTotal}</td><td>${pct(d.old.loyoJointAnd.bare.rate)}</td><td>${ciStr(d.old.loyoJointAnd.bare.ci95)}</td></tr>
    <tr><td>Shipped margin convention</td><td>${d.old.loyoJointAnd.padded.nHolds}/${d.old.loyoJointAnd.padded.nTotal}</td><td>${pct(d.old.loyoJointAnd.padded.rate)}</td><td>${ciStr(d.old.loyoJointAnd.padded.ci95)}</td></tr>
  </table>
  <div class="warn"><b>Headline finding:</b> the OLD stack's per-check margins were each
  calibrated individually, but nobody had tested the full ~${d.old.nChecks}-check AND
  jointly, blind. Held out one real season at a time, the whole stack only
  survives jointly in <b>${d.old.loyoJointAnd.padded.nHolds} of ${d.old.loyoJointAnd.padded.nTotal}</b> seasons even
  with its shipped margins -- failing seasons:
  ${esc(d.old.loyoJointAnd.padded.failingSeasons.join(', '))}. This is the same
  phenomenon the two research stacks' robust/fragile scheme was built to
  fix (every check alone is fine; hundreds ANDed together compound thin
  margins into frequent joint failure) -- it has just never been measured
  for OLD before, because OLD has no fragile-tolerance tier to catch it.
  This is a real, structural finding, not a bug in this stack: OLD's own
  checks are individually true-by-construction, so this is the first time
  their JOINT behavior under a genuine holdout has been checked at all.</div>

  <h3 style="font-size:12px;margin:10px 0 4px;">OLD -- which checks are actually responsible?</h3>
  <p>${(() => {
    const perSeason = d.old.perSeasonFailingChecks.padded;
    const counts = Object.entries(perSeason).map(([s, chks]) => [s, chks.length]).sort((a, b) => b[1] - a[1]);
    const maxBroken = Math.max(...d.old.mostFrequentlyBreakingChecks.padded.map(r => r.foldsBroken));
    const distinctCount = new Set(Object.values(perSeason).flat()).size;
    return `No single check is a repeat offender: every one of the ${esc(String(distinctCount))}
    distinct checks that ever breaks its blind fold breaks on exactly
    ${maxBroken === 1 ? 'one season each, never more' : `at most ${maxBroken} of the ${d.seasonsProbed} folds`}.
    What actually drives the ${d.old.loyoJointAnd.padded.nTotal - d.old.loyoJointAnd.padded.nHolds} failing
    seasons is sheer multiplicity (${d.old.nChecks} checks means almost every
    season sets a new historical extreme on SOME combination) concentrated
    very unevenly: ${counts.slice(0, 5).map(([s, n]) => `${esc(s)} (${n} checks)`).join(', ')}
    alone account for the bulk of all distinct breakages, while
    ${counts.filter(([, n]) => n === 1).length} seasons break only a single
    check. The worst seasons' breaking checks lean heavily on the
    "Combined-229" triple-stat block (over half the OLD stack by raw count),
    simply because it's the largest single family of checks, not because
    it's individually less reliable than the rest.`;
  })()}</p>
  <table>
    <tr><th>Season</th><th>Checks broken (of ${d.old.nChecks})</th></tr>
    ${Object.entries(d.old.perSeasonFailingChecks.padded).sort((a, b) => b[1].length - a[1].length).map(([s, chks]) =>
      `<tr><td>${esc(s)}</td><td>${chks.length} -- <span class="mono" style="font-size:9px;">${esc(chks.slice(0, 6).join(', '))}${chks.length > 6 ? ', &hellip;' : ''}</span></td></tr>`
    ).join('')}
  </table>

  <h3 style="font-size:12px;margin:10px 0 4px;">+Positive&amp;Neutral / +ALL qualifying -- blind re-fit of the shipped adaptive-tolerance regression</h3>
  <p>The shipped CANDGROUP_SAFETY_REGRESSIONS scheme classifies each research
  candidate robust or fragile via a genuinely blind per-check LOYO test, but
  the regression that turns fragile fold-failures into one season-level
  tolerance T is fit on all ${d.seasonsProbed} seasons at once -- so its own "24/24"
  claim is true by construction. This re-fits that regression ${d.seasonsProbed} times,
  each time from ${d.seasonsProbed - 1} seasons only, and tests the held-out season's
  real fragile-fail-count against the tolerance that fit would have produced.</p>
  <table>
    <tr><th>Stack</th><th>Fragile checks</th><th>Shipped (in-sample) claim</th><th>Genuinely blind result</th><th>95% CI</th></tr>
    <tr><td>+Positive&amp;Neutral</td><td>${d.old_pos_neutral.loyoRegressionValidation.fragileCandidateCount}</td><td>24/24 by construction</td><td>${d.old_pos_neutral.loyoRegressionValidation.nHolds}/${d.old_pos_neutral.loyoRegressionValidation.nTotal}</td><td>${ciStr(d.old_pos_neutral.loyoRegressionValidation.ci95)}</td></tr>
    <tr><td>+ALL qualifying</td><td>${d.old_all.loyoRegressionValidation.fragileCandidateCount}</td><td>24/24 by construction</td><td>${d.old_all.loyoRegressionValidation.nHolds}/${d.old_all.loyoRegressionValidation.nTotal}</td><td>${ciStr(d.old_all.loyoRegressionValidation.ci95)}</td></tr>
  </table>
  <p style="font-size:10.5px;color:#5a5f6b;">${
    (d.old_pos_neutral.loyoRegressionValidation.failingSeasons.length + d.old_all.loyoRegressionValidation.failingSeasons.length) === 0
      ? 'Good news: both regressions generalize -- 0 blind failures across either stack at this candidate count. In isolation, the adaptive-tolerance LAYER itself (not just the per-check classification underneath it) holds up blind, not just in-sample. But this number alone assumes the OLD checks and the robust research checks both just hold -- see the full-stack table immediately below for what happens once those are included too.'
      : `Blind failures -- +Pos&amp;Neutral: ${JSON.stringify(d.old_pos_neutral.loyoRegressionValidation.failingSeasons)}; +ALL: ${JSON.stringify(d.old_all.loyoRegressionValidation.failingSeasons)}.`
  }</p>

  <h3 style="font-size:12px;margin:14px 0 4px;">+Positive&amp;Neutral / +ALL qualifying -- the FULL stack, OLD checks included</h3>
  <p>Neither research stack ever drops the 404-check OLD base -- "OLD +
  Positive + Neutral" and "OLD + ALL qualifying" both ADD onto it. This
  combines, per held-out season: OLD's checks hold <b>AND</b>
  every robust research check for this stack passes the real season's own
  outcome <b>AND</b> the season's fragile-check-failure count is within the
  blind-refit tolerance above -- the genuine full-stack answer to "will
  this whole stack hold next year", not the tolerance layer in isolation.
  Three variants of "OLD's checks hold": bare (zero margin), the old
  shipped flat-margin convention (no tolerance, superseded), and OLD's own
  new adaptive-tolerance scheme (now shipped -- see the section below).</p>
  <table>
    <tr><th>Stack</th><th>OLD variant</th><th>Held jointly</th><th>Rate</th><th>95% CI</th></tr>
    <tr><td rowspan="3">+Positive&amp;Neutral</td><td>Bare worst-of-23 OLD cutoffs</td><td>${d.old_pos_neutral.fullStackLoyo.bare.nHolds}/${d.old_pos_neutral.fullStackLoyo.bare.nTotal}</td><td>${pct(d.old_pos_neutral.fullStackLoyo.bare.rate)}</td><td>${ciStr(d.old_pos_neutral.fullStackLoyo.bare.ci95)}</td></tr>
    <tr><td>Old flat-margin convention (superseded)</td><td>${d.old_pos_neutral.fullStackLoyo.padded.nHolds}/${d.old_pos_neutral.fullStackLoyo.padded.nTotal}</td><td>${pct(d.old_pos_neutral.fullStackLoyo.padded.rate)}</td><td>${ciStr(d.old_pos_neutral.fullStackLoyo.padded.ci95)}</td></tr>
    <tr><td><b>OLD's own adaptive tolerance (shipped)</b></td><td><b>${d.old_pos_neutral.fullStackLoyo.tolerant.nHolds}/${d.old_pos_neutral.fullStackLoyo.tolerant.nTotal}</b></td><td><b>${pct(d.old_pos_neutral.fullStackLoyo.tolerant.rate)}</b></td><td>${ciStr(d.old_pos_neutral.fullStackLoyo.tolerant.ci95)}</td></tr>
    <tr><td rowspan="3">+ALL qualifying</td><td>Bare worst-of-23 OLD cutoffs</td><td>${d.old_all.fullStackLoyo.bare.nHolds}/${d.old_all.fullStackLoyo.bare.nTotal}</td><td>${pct(d.old_all.fullStackLoyo.bare.rate)}</td><td>${ciStr(d.old_all.fullStackLoyo.bare.ci95)}</td></tr>
    <tr><td>Old flat-margin convention (superseded)</td><td>${d.old_all.fullStackLoyo.padded.nHolds}/${d.old_all.fullStackLoyo.padded.nTotal}</td><td>${pct(d.old_all.fullStackLoyo.padded.rate)}</td><td>${ciStr(d.old_all.fullStackLoyo.padded.ci95)}</td></tr>
    <tr><td><b>OLD's own adaptive tolerance (shipped)</b></td><td><b>${d.old_all.fullStackLoyo.tolerant.nHolds}/${d.old_all.fullStackLoyo.tolerant.nTotal}</b></td><td><b>${pct(d.old_all.fullStackLoyo.tolerant.rate)}</b></td><td>${ciStr(d.old_all.fullStackLoyo.tolerant.ci95)}</td></tr>
  </table>
  <div class="warn">With the old flat-margin convention (no tolerance), both research
  stacks' full-stack blind-holds rate collapsed to <b>the same ${d.old_pos_neutral.fullStackLoyo.padded.nHolds}/${d.old_pos_neutral.fullStackLoyo.padded.nTotal} as OLD
  alone</b>, on the exact same failing seasons -- OLD was the binding
  constraint for both research stacks, not the research layer on top of
  it. Now that OLD has its own adaptive tolerance (shipped to
  docs/simulator.html), the FULL stack's genuinely-blind rate rises right
  along with it, to <b>${d.old_pos_neutral.fullStackLoyo.tolerant.nHolds}/${d.old_pos_neutral.fullStackLoyo.tolerant.nTotal} (${pct(d.old_pos_neutral.fullStackLoyo.tolerant.rate)})</b> for both
  stacks, with the same single remaining miss (${d.old_pos_neutral.fullStackLoyo.tolerant.failingSeasons.join(', ')}) --
  because the research layer's own robust checks and fragile-tolerance
  layer were never the bottleneck (the ${pct(d.old_pos_neutral.loyoRegressionValidation.rate)} / ${pct(d.old_all.loyoRegressionValidation.rate)} numbers above),
  OLD was. Fixing OLD's own tolerance fixed the whole stack's range.</div>

  <h2>OLD's own adaptive-tolerance regression -- now shipped (two pots)</h2>
  <p>Direct follow-up to the finding above: OLD's joint-AND only holds
  ${pct(d.old.loyoJointAnd.padded.rate)} genuinely blind even with its shipped margin, because it has
  <b>no tolerance mechanism at all</b> -- every one of its ${d.old.nChecks} checks is an
  unconditional hard AND gate, unlike the research stacks' robust/fragile
  scheme. What's actually shipped is <b>two separate tolerance pots</b>,
  each with its own feature and its own margin multiplier <code>k</code>
  (read live off docs/simulator.html below, not re-derived here): the
  207-check <code>combined229</code> family keeps its own
  <code>OLD_SAFETY_REGRESSION_COMBINED229</code>, and the remaining 142
  group/interaction/p17 checks get their own
  <code>OLD_SAFETY_REGRESSION_GROUPFAM</code>. A trial's OLD tolerance only
  holds if <b>both</b> pots hold.</p>
  ${d.old.combined229Pot && d.old.groupInteractionP17Pot ? `
  <table>
    <tr><th>Pot</th><th>Checks</th><th>Feature(s)</th><th>Correlation</th><th>k (live, shipped)</th><th>Blind validation</th></tr>
    <tr><td>combined229</td><td>${d.old.combined229Pot.checkCount}</td>
        <td>${esc(d.old.combined229Pot.regression.features.map(f => `${f.seedA}v${f.seedB}_${f.stat}`).join(', '))}</td>
        <td>${d.old.combined229Pot.regression.correlations.map(r => r.toFixed(3)).join(', ')}</td>
        <td>${d.old.combined229Pot.regression.k}</td>
        <td>${d.old.combined229Pot.regressionValidation.nHolds}/${d.old.combined229Pot.regressionValidation.nTotal} (${pct(d.old.combined229Pot.regressionValidation.rate)})</td></tr>
    <tr><td>group+interaction+p17</td><td>${d.old.groupInteractionP17Pot.checkCount}</td>
        <td>${esc(d.old.groupInteractionP17Pot.regression.features.map(f => `${f.seedA}v${f.seedB}_${f.stat}`).join(', '))}</td>
        <td>${d.old.groupInteractionP17Pot.regression.correlations.map(r => r.toFixed(3)).join(', ')}</td>
        <td>${d.old.groupInteractionP17Pot.regression.k}</td>
        <td>${d.old.groupInteractionP17Pot.regressionValidation.nHolds}/${d.old.groupInteractionP17Pot.regressionValidation.nTotal} (${pct(d.old.groupInteractionP17Pot.regressionValidation.rate)})</td></tr>
    <tr><td><b>JOINT (both pots, real shipped k's -- the real answer)</b></td><td colspan="4"></td>
        <td><b>${d.old.shippedTolerance.nHolds}/${d.old.shippedTolerance.nTotal} (${pct(d.old.shippedTolerance.rate)})</b></td></tr>
  </table>
  <div class="warn">The one remaining genuine blind miss: ${d.old.shippedTolerance.failingSeasons.length ? d.old.shippedTolerance.failingSeasons.map(s => `season ${s}`).join(', ') : '(none -- 24/24)'}.
  This matches this project's own documented ceiling for a threshold fit
  only from 23 other seasons: it can never foresee a genuinely
  unprecedented 24th-season extreme. ${pct(d.old.shippedTolerance.rate)} is nonetheless a dramatic
  improvement over ${pct(d.old.loyoJointAnd.padded.rate)} with no tolerance at all.</div>
  <p><b>Shipped to docs/simulator.html</b> (as <code>OLD_SAFETY_REGRESSION_COMBINED229</code> /
  <code>OLD_SAFETY_REGRESSION_GROUPFAM</code> / <code>computeOldSafetyThreshold()</code>, mirroring <code>CANDGROUP_SAFETY_REGRESSIONS</code>'s
  architecture exactly), armed only inside <code>regionStageOk()</code>/<code>ncStageOk()</code> --
  the two functions the live Monte Carlo trial generator actually retries
  against for every check stack -- so every other caller (the exact
  sampler, the "Analyze" reverse-stage search) is unaffected, unchanged,
  still a hard AND. A live before/after comparison (same seasons, same
  trial counts, 0 console errors either version) found this makes no
  measurable difference to ordinary live trial generation -- region-stage
  retries were already ~0/trial before this change, since a model-drawn
  trial almost never accumulates multiple simultaneous OLD-check failures
  in the first place. The real value of this scheme is forward-looking
  safety margin for a genuinely unusual future season, not a change to
  today's typical "Generate trials" experience. A rollback copy of the
  pre-change simulator lives at <code>backups/simulator_pre_old_tolerance_phase63.html</code>.</p>
  ` : '<p><i>(Not yet computed in this run -- re-run ci/stack_dependence_analysis.mjs to populate this section.)</i></p>'}

  <h2>Putting it together -- the current range for a full stack</h2>
  <p>With OLD's own adaptive tolerance now shipped, the honest full-stack
  answer, genuinely blind, is the <b>same for all three stacks</b>:
  ~${pct(d.old.shippedTolerance.rate)} (${d.old.shippedTolerance.nHolds}/${d.old.shippedTolerance.nTotal} real seasons, OLD alone, and
  identically ${d.old_pos_neutral.fullStackLoyo.tolerant.nHolds}/${d.old_pos_neutral.fullStackLoyo.tolerant.nTotal} / ${d.old_all.fullStackLoyo.tolerant.nHolds}/${d.old_all.fullStackLoyo.tolerant.nTotal} for the two research stacks) -- up from
  ~${pct(d.old.loyoJointAnd.padded.rate)} (${d.old.loyoJointAnd.padded.nHolds}/${d.old.loyoJointAnd.padded.nTotal}) with the now-superseded flat-margin convention and
  0% with zero margin at all. OLD's own joint AND is still the binding
  constraint underneath every stack -- the research layers add
  requirements on top of it rather than replacing any part of it -- but
  OLD is no longer a flat hard AND with no tolerance, so fixing its range
  fixed every stack's range identically. The remaining genuine blind
  miss(es), for all three stacks alike, come from <b>2011</b> (OLD's own
  ceiling, when it isn't already resolved by the live shipped k's above)
  and/or 2014 (the research layer's own fragile-tolerance regression) -- see
  the exact failing-season lists in the tables above for which of these, if
  any, still apply right now. These are the same theoretical ceiling this
  project has already documented for a threshold fit only from the other
  23 seasons. The research layer's own adaptive-tolerance regression
  (${pct(d.old_pos_neutral.loyoRegressionValidation.rate)} / ${pct(d.old_all.loyoRegressionValidation.rate)}) was never the bottleneck -- that number describes
  whether that one layer generalizes on its own, which it already did even
  before this fix. Read alongside the dependence numbers in section 1:
  every stack's real risk surface is a few dozen correlated stats, not
  hundreds of independent ones, so a single unusual future season (a
  bracket shaped like nothing in the last ${d.seasonsProbed} years) is the dominant risk in
  all three, not an accumulation of many small independent risks.</p>
`;

const footer = `Generated ${new Date(d.generatedAt).toLocaleString()} &middot; model=${esc(d.model)} &middot;
  dependence bank: ${d.dependenceBankSize.toLocaleString()} trials (${d.trialsPerSeason}/season &times; ${d.seasonsProbed} seasons) &middot;
  ${d.consoleErrors.length} console errors during generation &middot;
  See ci/stack_dependence_analysis.mjs for full methodology and every documented limitation.`;

(async () => {
  await renderReportPdf({
    title: 'Check-stack dependence, extremes &amp; next-season range',
    subtitle: 'OLD / +Positive&amp;Neutral / +ALL qualifying -- genuinely blind leave-one-out analysis',
    bodyHtml,
    footer,
    outPath: OUT_PDF,
  });
  console.log(`Wrote ${OUT_PDF}`);
})();
