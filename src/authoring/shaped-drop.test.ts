import { expect, test } from "bun:test";
import { evaluateRide } from "../trajectory/ride";
import { TICK_FLOATS } from "../trajectory/trajectory";
import { type HandoffDocument, openSavedRide, solveRide } from "./document";
import { resolveLaneIntent } from "./lane-resolution";
import { builtInShapes } from "./shape-definitions";
import { evaluateLanes, type ShapedTransition } from "./shaped-transitions";

const startNormal = 0.42075552171913877;
const seamNormal = -0.2497659112738484;
const endNormal = 3.5477512392044126;
const first = [2.1056031633421624, -1.4692829768566478] as const;
const second = [0.969751154308951, 6.983671425673361] as const;
const length = 650;

// Independent expanded Bernstein basis, not the built-in's repeated interpolation.
function bernstein(u: number, a: number, [b, c]: readonly [number, number], d: number) {
    const v = 1 - u;
    return v ** 3 * a + 3 * v ** 2 * u * b + 3 * v * u ** 2 * c + u ** 3 * d;
}

test("the shaped drop reproduces independent tick-center commands and the one-tick v4 solve and saves without changing its trajectory", async () => {
    const transitions: ShapedTransition[] = [
        { lane: "pitch", quantity: "normalG", start: 0, end: 325, to: seamNormal,
            shape: { id: "bezier", params: first } },
        { lane: "pitch", quantity: "normalG", start: 325, end: 650, to: endNormal,
            shape: { id: "bezier", params: second } },
    ];
    const initial: HandoffDocument["initial"] = { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 6.7 };
    const constants = { g: 9.81, heartToCom: 0, mass: 500, friction: 0, drag: 0 };
    const energy = { kind: "free" } as const;
    const values = evaluateLanes(length, transitions, builtInShapes, {
        pitch: { quantity: "normalG", value: startNormal },
        yaw: { quantity: "lateralG", value: 0 },
        roll: { quantity: "rollRadPerSecond", value: 0 },
    });
    const intents = values.map((lanes, tick) => resolveLaneIntent(tick, lanes, energy));
    const spans: HandoffDocument["spans"] = intents.map(({ shape }, tick) => {
        const u = (tick % 325 + 0.5) / 325;
        const normalG = tick < 325 ? bernstein(u, startNormal, first, seamNormal)
            : bernstein(u, seamNormal, second, endNormal);
        if (shape.kind !== "forces") throw new Error(`tick ${tick}: expected a force intent`);
        expect(Math.abs(shape.normal - normalG), `normal command at tick ${tick} (g)`).toBeLessThanOrEqual(1e-12);
        return { start: tick, end: tick + 1, definition: "forces",
            parameters: { normalG, lateralG: 0, rollRadPerSecond: 0 } };
    });
    const shaped = evaluateRide({ initial: { ...initial, distance: 0 }, constants, length, rate: 100, intents });
    const saved = solveRide(openSavedRide(await Bun.file(`${import.meta.dir}/first-drop.ride.json`).text()));
    expect(saved.refusal).toBe(shaped.refusal);
    expect(saved.trajectory.header).toEqual(shaped.trajectory.header);
    expect(saved.trajectory.ticks).toEqual(shaped.trajectory.ticks);
    const legacy = solveRide({ version: 4, initial, constants, energy, spans });
    for (const { trajectory, refusal } of [shaped, legacy]) {
        expect(refusal).toBeUndefined();
        expect(trajectory.header).toMatchObject({ count: length + 1, endReason: "complete", endTick: length });
    }
    // An otherwise valid intent stream still gets a structured refusal from the physical march.
    const tooSlow = evaluateRide({ initial: { ...initial, speed: 4, distance: 0 }, constants, length, rate: 100, intents });
    expect(tooSlow.refusal).toMatchObject({ reason: "unsatisfiable", tick: 0, quantity: "speed magnitude" });

    // Absolute tolerance per stored trajectory component in its native units.
    const solveTolerance = 1e-6;
    for (let tick = 0; tick <= length; tick++) {
        const offset = tick * TICK_FLOATS;
        let maxError = 0;
        for (let lane = 0; lane < TICK_FLOATS; lane++) {
            maxError = Math.max(maxError, Math.abs(shaped.trajectory.ticks[offset + lane] -
                legacy.trajectory.ticks[offset + lane]));
        }
        expect(maxError, `trajectory at tick ${tick}`).toBeLessThanOrEqual(solveTolerance);
    }
});
