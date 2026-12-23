// Shared combination-generation logic for the custom-routing search workflow
// (custom_routing_search.yml). Used both by generate_combos.mjs (which just
// lists/counts combos for the matrix-generation step) and by
// custom_routing_backtest.mjs (which looks up one specific combo by index
// for its own matrix job) -- one definition, so the list a job counts and
// the combo a job actually runs can never drift apart.
//
// ROUND_NAMES / BASE mirror the real simulator's own round order and
// Golden's own GOLDEN_ROUTING constant exactly (R64, R32, S16, E8, FF,
// Championship) -- see simulator's winProbGolden / GOLDEN_ROUTING.
//
// POOL is the 9 genuinely distinct per-round models (see CHECK_INVENTORY /
// the project's own model-comparison work): Baseline, 3-way, Hybrid,
// Hybrid 2.0, and Search 1-5. "Hybrid 2.0 Recalibrated" is deliberately
// EXCLUDED -- it's identical to Hybrid 2.0 at 4 of 6 rounds (only Elite
// Eight + Final Four are swapped to Baseline), so it contributes nothing a
// free per-round search over this same POOL wouldn't already reach by
// picking Hybrid 2.0 at those 4 rounds and Baseline at the other 2. Golden's
// own two round-specific special formulas (golden_r64/golden_r32) are valid
// ROUTING values but are NOT in the sweep pool -- they only make sense at
// R64/R32 respectively, so sweeping them into other rounds would be
// meaningless, and at R64/R32 themselves they're already the project's
// current best-known pick (that's what "golden_baseline" tests against).
export const ROUND_NAMES = ["round64", "round32", "sweet16", "elite8", "finalfour", "championship"];
export const BASE_ROUTING = ["golden_r64", "golden_r32", "hybrid2", "hybrid", "search5", "search4"]; // Golden's actual routing
export const POOL = ["baseline", "threeway", "hybrid", "hybrid2", "search1", "search2", "search3", "search4", "search5"];

export function generateCombos(mode, roundA, roundB) {
  const combos = [];
  combos.push({ label: "golden_baseline", routing: BASE_ROUTING.slice() });

  if (mode === "neighborhood") {
    for (let ri = 0; ri < 6; ri++) {
      for (const cand of POOL) {
        const routing = BASE_ROUTING.slice();
        routing[ri] = cand;
        combos.push({ label: `${ROUND_NAMES[ri]}=${cand}`, routing });
      }
    }
  } else if (mode === "restricted_pair") {
    const ia = ROUND_NAMES.indexOf(roundA);
    const ib = ROUND_NAMES.indexOf(roundB);
    if (ia < 0) throw new Error(`round_a "${roundA}" must be one of: ${ROUND_NAMES.join(", ")}`);
    if (ib < 0) throw new Error(`round_b "${roundB}" must be one of: ${ROUND_NAMES.join(", ")}`);
    if (ia === ib) throw new Error(`round_a and round_b must be different rounds (both were "${roundA}")`);
    for (const ca of POOL) {
      for (const cb of POOL) {
        const routing = BASE_ROUTING.slice();
        routing[ia] = ca;
        routing[ib] = cb;
        combos.push({ label: `${roundA}=${ca},${roundB}=${cb}`, routing });
      }
    }
  } else {
    throw new Error(`mode must be "neighborhood" or "restricted_pair", got "${mode}"`);
  }
  return combos;
}
