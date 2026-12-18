import type { Path, Vec3 } from "../../src/path/path";
import { TICK_FLOATS, TICK_LANES } from "../../src/trajectory/trajectory";
import { packed, stationCases } from "./station-cases";

const zero = [0, 0, 0] as const;
const offset = [0.25, -0.5, 0.125] as const;
const identity = [0, 0, 0, 1] as const;
const straight = (length: number, z: (s: number) => number) =>
    packed(1, length, s => ({ position: [3, 2, z(s)], rotation: identity }));

export type Query = { id: string; tick: number; center: number; wheelbase: number; offset: Vec3 };
const query = (id: string, tick: number, center: number, wheelbase = 0, local = zero as Vec3): Query =>
    ({ id, tick, center, wheelbase, offset: local });
type Case = {
    id: string; path: Path; distances: number[]; stations: number[]; order: number;
    directions: readonly [number, number]; z?: (s: number) => number; queries: Query[];
};
const forward = (s: number) => -s;
const backing = (s: number) => s;
const backThenForward = (s: number) => 1 - Math.abs(s - 1);
const forwardThenBack = (s: number) => -backThenForward(s);
export const placementCases: Case[] = [
    { id: "singleton-hold", path: stationCases[2].path, distances: [-3, -3, -3], stations: [0, 0, 0],
        order: 1, directions: [1, 1], z: forward, queries: [query("origin", 0, 0), query("overhang", 2, 0.5, 2, offset)] },
    { id: "straight", path: stationCases[0].path, distances: [8, 8, 9, 10.25, 10.25], stations: [0, 0, 1, 2.25, 2.25],
        order: 1, directions: [1, 1], z: forward,
        queries: [query("short-final", 3, -0.125), query("overhang", 4, 0, 1, offset)] },
    { id: "backing", path: straight(2.25, backing), distances: [8, 8, 7, 5.75, 5.75], stations: [0, 0, 1, 2.25, 2.25],
        order: -1, directions: [-1, -1], z: backing,
        queries: [query("rear-axle", 1, 0.5), query("split-start", 1, 0, 1, offset),
            query("split-end", 4, 0, 1, offset), query("nose-order", 2, 0.25)] },
    { id: "back-then-forward", path: straight(2.25, backThenForward), distances: [8, 8, 7, 7, 8.25, 8.25],
        stations: [0, 0, 1, 1, 2.25, 2.25], order: 1, directions: [-1, 1], z: backThenForward,
        queries: [query("across-turn", 3, 0.125, 1, offset), query("past-reversal", 5, 0.25), query("before-start", 0, -0.25)] },
    { id: "forward-then-back", path: straight(2.25, forwardThenBack), distances: [-8, -7, -7, -8.25, -8.25],
        stations: [0, 1, 1, 2.25, 2.25], order: 1, directions: [1, -1], z: forwardThenBack,
        queries: [query("across-turn", 2, -0.125, 1), query("past-reversal", 4, 0.25, 0, offset)] },
    ...stationCases.slice(3).map(({ id, path }): Case => ({ id, path, distances: [16, 16.25, 16.5, 17, 17],
        stations: [0, 0.25, 0.5, 1, 1], order: 1, directions: [1, 1],
        queries: [query("quarter-chord", 0, 3 / 128), query("averaged-axles", 2, 1 / 32, 11 / 16),
            query("blended-offset", 2, 1 / 32, 11 / 16, offset), query("split-end", 4, 1 / 32, 1 / 4, offset)] })),
];

export function packedTicks(distances: number[]): Float32Array {
    const ticks = new Float32Array(distances.length * TICK_FLOATS);
    for (const [i, distance] of distances.entries()) ticks[i * TICK_FLOATS + TICK_LANES.distance] = distance;
    return ticks;
}
