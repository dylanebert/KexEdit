// Run at the inventory pin with publication-cases.ts and packed-cases.ts.
import assert from "node:assert/strict";
import { run } from "../../src/trajectory/policies";
import { bits, headerWords, word } from "./packed-cases";
import { publicationCases } from "./publication-cases";

for (const { id, initial, intents, rate, constants, error: kind } of publicationCases) {
    let result: ReturnType<typeof run>;
    try {
        result = run(initial, intents, rate, constants);
    } catch (error) {
        assert(kind && error instanceof Error, `${id}: unexpected failure ${error}`);
        console.log(JSON.stringify({ id, kind, error: error.message }));
        continue;
    }
    assert(!kind, `${id}: expected ${kind}`);
    const { trajectory, refusal } = result;
    console.log(JSON.stringify({ id, header: headerWords(trajectory.header).map(word), rows: bits(trajectory.ticks),
        ...(refusal && { refusal: { ...refusal, need: word(refusal.need), have: word(refusal.have) } }) }));
}
