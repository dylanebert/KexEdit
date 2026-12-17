import type { LaneDocument } from "../../src/authoring/document";
import { shapedCases } from "./shaped-region-cases";

// Argument: absolute path to src in the inventory pin, not the candidate.
const root = process.argv[2];
const { resolveRide } = await import(`${root}/authoring/document.ts`) as typeof import("../../src/authoring/document");
const { run } = await import(`${root}/trajectory/policies.ts`) as typeof import("../../src/trajectory/policies");

function outcome(doc: LaneDocument) {
    let source: ReturnType<typeof resolveRide>;
    try { source = resolveRide(doc); }
    catch (error) {
        if (!(error instanceof Error)) throw error;
        return { error: error.message };
    }
    const { initial, intents, rate, constants } = source;
    const { history, refusal } = run(initial, intents, rate, constants);
    return { verdict: refusal?.reason ?? "complete", accepted: history.inputs.length,
        ...(refusal && { refusal }) };
}

console.log(JSON.stringify(Object.fromEntries(Object.entries(shapedCases).map(([id, doc]) => [id, outcome(doc)])), null, 2));
