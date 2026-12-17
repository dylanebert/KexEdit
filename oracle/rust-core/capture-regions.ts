import { regionCases } from "./region-cases";
import { capture } from "./regions";

// Argument: absolute path to prescriptions.ts in the reference worktree.
const { resolvePrescriptions } = await import(process.argv[2]);
const results = Object.fromEntries(regionCases.map(({ id, length, lanes }) =>
    [id, capture(resolvePrescriptions, length, lanes)]));
console.log(JSON.stringify(results, (_, value) => Object.is(value, -0) ? "-0" : value, 2));
