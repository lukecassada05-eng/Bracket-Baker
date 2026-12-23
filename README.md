# Bracket Baker — GitHub Actions workflow package

This is a trimmed package: just the files needed to push to a new GitHub
repo and run its three Actions workflows — not the full research trail
(the complete project, including the 180+ numbered research scripts,
check-derivation PDFs, and this file's own history, is a separate,
larger delivery). `docs/simulator.html` is the real, current simulator
(397 checks) — every workflow drives this exact file.

## Setup

1. Create a new repository on GitHub named **bracket-baker** (private or
   public, your call — everything below works either way).
2. Unzip this package, `cd` into it, then:
   ```bash
   git init
   git add -A
   git commit -m "Bracket Baker: workflow package"
   git branch -M main
   git remote add origin <your new repo's URL>
   git push -u origin main
   ```
3. Confirm Actions is enabled: repo Settings → Actions → General → under
   "Actions permissions," make sure actions/workflows are allowed (on by
   default for a new repo).

## The three workflows

Actions tab → pick one → "Run workflow" (for the two manual ones) →
choose inputs → Run. Results land in that run's job summary (readable
right on the run's page) and as downloadable JSON artifacts.

**`tbc-check.yml`** — automatic, runs on every push that touches
`docs/simulator.html` or `ci/tbc_check.mjs`. Loads the simulator once,
walks all 23 real historical seasons, and confirms every one of the 376
structural checks still accepts every real bracket — the project's core
guarantee ("a check never rejects something that actually happened"),
enforced automatically. Finishes in under a minute. Doesn't cover the 16
champion-profile / 5 champion-path checks (those need manual-research
data that isn't guaranteed present in a bare checkout).

**`backtest.yml`** — manual ("Matrix round-by-round backtest"). The
standard live backtest, as 23 parallel jobs (one per season) instead of
one process looping through all of them, driving the real page UI end to
end (click the model button, load the season, run the batch) — no
scratch-harness shortcuts, so nothing can drift out of sync between runs.
Inputs:
- **trials** per season — 1,000 / 10,000 / 100,000 / 1,000,000.
- **model** — any of the 12 selectable models (`golden`, `baseline`,
  `3way`, `hybrid`, `hybrid2`, `hybrid2recal`, `roundopt`,
  `search1`–`search5`). Run once per model for a clean, no-cross-contamination
  comparison across all of them.
- **fast_preview** — off by default. When on, excludes 2005 and 2014
  (both expensive to satisfy under the current champion-profile checks)
  for faster iteration; the job summary marks any such run as an explicit
  non-official preview, since every real number this project reports
  requires all 23 seasons, not a convenient subset.

**`custom_routing_search.yml`** — manual ("Custom routing search").
Searches for a per-round model routing that beats Golden's current one.
A true brute force over all 6 rounds is 9⁶ = 531,441 combinations — not
plausible at any trial count worth trusting — so this runs one of two
smaller, tractable searches instead:
- **mode: neighborhood** (default) — for each of the 6 rounds, try all 9
  distinct models in just that one round, holding the rest at Golden's
  current pick. 55 combinations total (54 swaps + Golden's own routing
  run again as an explicit in-run reference).
- **mode: restricted_pair** — pick two rounds (`round_a`/`round_b`
  inputs) and fully cross all 9×9 combinations for just those two,
  holding the other 4 fixed. 82 combinations total.

Other inputs: **trials** (1,000 / 10,000 / 100,000 — keep modest, this
multiplies by ~55–82 combos) and **fast_preview** (same as above). The
matrix runs over *combinations*, not seasons, so one slow combination
only costs its own job; the Golden-baseline reference combo is always
included in the same run, so every result's delta is measured against a
number from that same run, never a stale one from somewhere else.

Both manual workflows fit under GitHub's 256-job matrix cap; the Free
plan runs 20 of them at a time, so a 55–82-job run finishes in a few
waves rather than all at once. GitHub-hosted runners are capped at 2 CPUs
and a 6-hour job limit per job. Public repos get unlimited free Actions
minutes on standard runners; private repos get roughly 2,000 minutes/month
included on the Free plan.

## Sending results back

Each workflow run's job summary (on the run's own Actions page) has the
table you want — copy/paste it, or download the run's artifacts (the
"Artifacts" section at the bottom of the run page) and share those files.
