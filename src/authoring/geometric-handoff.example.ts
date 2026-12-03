import { frameQuat } from "../path/path";
import type { Intent } from "../trajectory/policies";
import { evaluateRide } from "../trajectory/ride";
import { tickAt } from "../trajectory/trajectory";
import { forces } from "./forces";
import { geometry, type GeometryParameters } from "./geometry";

export const HELIX_GEOMETRY = {
    pitchRadPerMeter: -0.048,
    yawRadPerMeter: 0.064,
    rollRadPerMeter: 0.06,
} as const satisfies GeometryParameters;

export function helixForces(speed: 10 | 15) {
    const W = speed / 10;
    return { normalG: 0.64 - 0.42096 * W ** 2, lateralG: -0.48 - 0.60928 * W ** 2, rollRadPerSecond: 0.6 * W };
}

/** Explicit intervals; the caller supplies the geometry and return force, not a continuity rule. */
export function helixHandoff(speed: 10 | 15, middle: GeometryParameters = HELIX_GEOMETRY, returnNormalG?: number) {
    const force = helixForces(speed);
    const entry = forces.resolve(force);
    const turn = geometry.resolve(middle);
    const exit = forces.resolve({ ...force, normalG: returnNormalG ?? force.normalG });
    const energy = { kind: "driven", target: speed, accel: 1 } as const;
    const intents = Array.from({ length: 75 }, (_, tick): Intent => ({
        shape: tick < 20 ? entry : tick < 50 ? turn : exit,
        energy,
    }));
    return evaluateRide({
        length: intents.length,
        intents,
        rate: 100,
        initial: { position: [0, 0, 0], rotation: frameQuat([0, 0.6, -0.8], [0.6, 0.64, 0.48]),
            speed, distance: 0 },
        constants: { g: 10, heartToCom: -1, mass: 500, friction: 0, drag: 0 },
    });
}

// Run from the repository root: bun src/authoring/geometric-handoff.example.ts
if (import.meta.main) {
    for (const speed of [10, 15] as const) {
        const { length, trajectory, refusal } = helixHandoff(speed);
        const { rate, endTick, endReason } = trajectory.header;
        console.log(JSON.stringify({ speed, length, rate, endTick, endReason, refusal: refusal ?? null,
            final: tickAt(trajectory, endTick) }));
    }
}
