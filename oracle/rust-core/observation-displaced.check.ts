import { test } from "bun:test";
import { check, compare } from "./compare";
import { mutant, observationTargets, queryExample, queryRelease, type ResultRow } from "./observation-target";

const fields = ["lateral", "normal", "longitudinal", "bank", "rollRadPerSecond", "speedMps"] as const;
type Field = typeof fields[number];
type Reading = Record<Field, number>;
type Pin = {
    id: string;
    header: { endReason: string; endTick: number; count: number; rate: number; constants: { g: number } };
    ticks: number[];
    queries: [number | string, number | string][];
    observations: (Omit<Reading, "bank"> | { error: string } | null)[];
};

const forward = "error: nonzero offset requires a forward traversal (nonnegative speed and strictly increasing distance)";
const finite = "error: offset: expected finite meters";
const level = (speedMps: number, longitudinal = 0, lateral = 0): Reading =>
    ({ lateral, normal: 1, longitudinal, bank: 0, rollRadPerSecond: 0, speedMps });
const roll = (angle: number): Reading => ({ ...level(1), bank: angle, rollRadPerSecond: 1,
    normal: Math.cos(angle), lateral: -Math.sin(angle) });
const pitch = (speed: number, acceleration: number): Reading => ({ ...level(speed),
    normal: Math.cos(0.25) + speed ** 2 / (3 * 8), longitudinal: acceleration / 8 + Math.sin(0.25) });

// Closed forms from motion.test.ts: on the unit-speed seam, angle equals
// elapsed time into the second interval. For accelerating pitch, t=1/4 s
// gives s=2t+2t²=5/8 m, v=3 m/s and angle=1/4 rad. Curvature is 1/3 rad/m,
// so normal acceleration at the requested tick is its current v²/3.
// Accelerating roll has the same t, s and v, with roll angle t and rate
// v_current/v_station. At the ending knot t=1/2 s, s=3/2 m and v=4 m/s;
// the frame has rolled by 1/2 rad, not the initial row's zero angle.
// Launch yaw has s=t²: at 1/4 m it has v=1 m/s and curvature 1 rad/m.
const analytic: Record<string, (Reading | string | null)[]> = {
    "truncated-knot": [level(1), level(1), roll(0.25), level(1), level(1), roll(0.25), roll(1 / 256),
        null, null, null, null, null, null, null],
    "accelerating-pitch": [pitch(2, 4), pitch(4, 0)],
    "accelerating-roll": [
        { ...roll(0.25), speedMps: 2, longitudinal: 0.5, rollRadPerSecond: 2 / 3 },
        { ...roll(0.5), speedMps: 2, longitudinal: 0.5, rollRadPerSecond: 2 / 4 },
    ],
    "launch-yaw": [level(0, 0.25), level(2, 0.25, -0.5), null],
    braking: [null],
    "late-hold": [forward, forward, level(2, -0.25), finite],
    "late-reverse": [forward, forward, level(-2, -0.75), finite],
    "immediate-refusal": [null, null, finite],
    "complete-singleton": [level(2), null],
};

function compareDisplaced(id: string, pin: Pin, lines: ResultRow[]) {
    const { header: { endReason, count }, ticks, queries } = pin;
    if (pin.id === "truncated-knot") {
        check(id, "pinned verdict and prefix", [endReason, count], ["unsatisfiable", 3]);
        check(id, "ending/departing roll", [ticks[16 + 12], ticks[32 + 12]], [0, 1]);
    }
    if (pin.id === "late-reverse" || pin.id === "late-hold") {
        // Each validation clause has its own isolated failure on the last row.
        const speedDistance = Array.from({ length: count }, (_, i) => ticks.slice(16 * i + 8, 16 * i + 10));
        check(id, "packed speed/distance", speedDistance, pin.id === "late-reverse" ? [[4, 0], [4, 4], [-2, 5]] : [[2, 0], [0, 1], [0, 1]]);
    }
    check(id, "line count", lines.length, queries.length);
    check(id, "analytic case count", analytic[pin.id].length, queries.length);
    queries.forEach(([tick, offset], i) => {
        const location = `tick ${tick} offset ${offset}`;
        const geometry = analytic[pin.id][i];
        const expected = pin.observations[i];
        if (geometry === null || typeof geometry === "string") {
            const value = geometry ?? "null";
            check(id, `${location} pin`, expected === null ? "null" : expected && "error" in expected ? `error: ${expected.error}` : expected, value);
            return check(id, location, lines[i], value);
        }
        check(id, `${location} pin reading`, !!expected && !("error" in expected), true);
        const actual = lines[i];
        if (!Array.isArray(actual)) throw new Error(`${id} ${location}: expected reading, got ${actual}`);
        check(id, `${location} field count`, actual.length, fields.length);
        fields.forEach((field, j) => {
            // Reserve 2^-42 for unit-scale f64 rotation, projection and atan2
            // with fewer than 64 operations and no ill-conditioned divisor.
            const rollProjection = geometry.bank !== 0 && ["lateral", "normal", "bank"].includes(field);
            const roundoff = rollProjection || (pin.id === "accelerating-pitch" && ["normal", "longitudinal"].includes(field))
                ? 2 ** -42 : 0;
            // At the accelerating knot the endpoint quaternion is packed.
            // Each component has error ≤2^-25; propagation through 2zw and
            // 1−2z² costs ≤2^-23 per component and ≤2^-22 in atan2 near a
            // unit vector. The pin and native reader use the same packed row.
            const packing = rollProjection && pin.id === "accelerating-roll" && offset === 1.5 ? 2 ** -22 : 0;
            const scalar = (source: string, value: number, bound: number) => {
                const key = `${location}.${field} ${source}`;
                if (bound) compare(id, key, actual[j], { kind: "scalar", value, bound });
                else check(id, key, actual[j] === 0 ? 0 : actual[j], value);
            };
            scalar("analytic", geometry[field], roundoff + packing);
            if (field !== "bank") scalar("pin", (expected as Omit<Reading, "bank">)[field], roundoff);
        });
    });
}

const binary = process.env.KEXEDIT_OBSERVATION_NATIVE_BINARY;
for (const target of binary && !mutant ? ["native"] as const : observationTargets) {
    test(`${target} displaced observations agree with the pin and independent geometry`, async () => {
        const text = await Bun.file(`${import.meta.dir}/observation-displaced.jsonl`).text();
        const pins: Pin[] = text.trim().split("\n").map(line => JSON.parse(line));
        check("displaced observation", "pinned cases", pins.map(p => p.id), Object.keys(analytic));
        for (const pin of pins) {
            if (mutant && pin.id !== "accelerating-pitch") continue;
            const id = `${target} ${pin.id}`;
            const { header: { endReason, count, rate, constants: { g } }, ticks, queries } = pin;
            compareDisplaced(id, pin, binary && !mutant
                ? queryExample(binary, id, ["displaced", endReason, g, count, queries.length, rate, ...ticks, ...queries.flat()])
                : await queryRelease(target, id, pin, queries, true));
        }
    }, 60_000);
}
