import { evaluateRide } from "../../src/trajectory/ride";
import { run } from "../../src/trajectory/policies";
import type { RideSource } from "../../src/trajectory/ride";
import { cases } from "./motion-execution-cases";
import { constants, sources, word } from "./motion-source-cases";

export function captureSource(source: RideSource) {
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
    return lines;
}

if (import.meta.main) {
    for (const [id, source] of Object.entries(sources)) {
        console.log(JSON.stringify({ id, lines: captureSource(source) }));
    }
    for (const id of ["immediate-ignores-spacing", "authored-capacity", "packed-reverse-travel",
        "packed-capacity-rounding", "path-exact-fit-and-overflow", "infinite-spacing"]) {
        console.log(JSON.stringify({ id, lines: captureSource(cases[id].source) }));
    }
}
