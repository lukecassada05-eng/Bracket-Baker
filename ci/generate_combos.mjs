// Lists the combinations the custom-routing search workflow will run, as a
// JSON array. Feeds the workflow's "list-combos" job, which just needs the
// COUNT (to build a 0..N-1 matrix) -- the actual per-combo routing is
// re-derived independently inside each matrix job from the same
// combos_lib.mjs, by index, so nothing large has to round-trip through
// GITHUB_OUTPUT.
//
// Usage: node ci/generate_combos.mjs <mode: neighborhood|restricted_pair> [round_a] [round_b]
import { generateCombos } from './combos_lib.mjs';

const mode = process.argv[2];
const roundA = process.argv[3];
const roundB = process.argv[4];

const combos = generateCombos(mode, roundA, roundB);
console.log(JSON.stringify(combos));
