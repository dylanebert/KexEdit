import { evaluateRide } from "../trajectory/ride";
import { resolveLaneIntent } from "./lane-resolution";
import type { ShapeDefinition } from "./shape";
import { builtInShapes } from "./shape-definitions";
import { evaluateLanes } from "./shaped-transitions";

// openFVD's exponential plateau is an excursion, not a fraction of the endpoint delta.
const plateau: ShapeDefinition = amplitude => {
    if (typeof amplitude !== "number" || !Number.isFinite(amplitude)) throw new Error("expected a finite amplitude");
    return (u, from, to) => (1 - u) * from + u * to - amplitude * Math.expm1(-15 * (1 - Math.abs(2 * u - 1)) ** 3);
};

export const plateauShapes = { ...builtInShapes, plateau };

if (import.meta.main) {
    const length = 100;
    const samples = evaluateLanes(length, [
        { lane: "pitch", quantity: "normalG", start: 0, end: length, to: 1,
            shape: { id: "plateau", params: 0.5 } },
    ], plateauShapes, {
        pitch: { quantity: "normalG", value: 1 },
        yaw: { quantity: "lateralG", value: 0 },
        roll: { quantity: "rollRadPerSecond", value: 0 },
    });
    const { trajectory: { header }, refusal } = evaluateRide({
        initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 8, distance: 0 },
        constants: { g: 9.81, heartToCom: 0, mass: 500, friction: 0, drag: 0 },
        length, rate: 100,
        intents: samples.map((lanes, tick) => resolveLaneIntent(tick, lanes, { kind: "free" })),
    });
    if (header.endReason !== "complete") throw new Error(JSON.stringify(refusal));
    console.log(`${header.endReason} at tick ${header.endTick}`);
}
