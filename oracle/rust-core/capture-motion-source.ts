import { evaluateRide } from "../../src/trajectory/ride";
import { run } from "../../src/trajectory/policies";
import { constants, sources, word } from "./motion-source-cases";

for (const [id, source] of Object.entries(sources)) {
    let lines: string[];
    try {
        const { length, trajectory, refusal } = evaluateRide(source);
        const { history } = run(source.initial, source.intents, source.rate, source.constants);
        const h = trajectory.header;
        lines = [
            [length, h.version, h.count, word(h.rate), h.endTick, h.endReason, ...constants(h.constants)].join(" "),
            refusal ? [refusal.tick, refusal.lane, "quantity" in refusal ? refusal.quantity : "-", word(refusal.need), word(refusal.have)].join(" ") : "none",
            Array.from(trajectory.ticks, word).join(" "),
            ...history.inputs.map(({ omega, a }) => [...omega, a].map(word).join(" ")),
        ];
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        lines = [`error ${error.message}`];
    }
    console.log(JSON.stringify({ id, lines }));
}
