import { test } from "bun:test";
import { check, compare } from "./compare";
import { buildPublicationExample } from "./publication-native";

const fields = ["lateral", "normal", "longitudinal", "bank", "rollRadPerSecond", "speedMps"] as const;
type Field = typeof fields[number];
type Reading = Record<Field, number>;
type Pin = {
    id: string;
    header: { endReason: string; count: number; rate: number; constants: { g: number } };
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
// Launch yaw has s=t²: at 1/4 m it has v=1 m/s and curvature 1 rad/m.
const analytic: Record<string, (Reading | string | null)[]> = {
    "truncated-knot": [level(1), level(1), roll(0.25), level(1), level(1), roll(0.25), roll(1 / 256),
        null, null, null, null, null, null, null],
    "accelerating-pitch": [pitch(2, 4), pitch(4, 0)],
    "launch-yaw": [level(0, 0.25), level(2, 0.25, -0.5), null],
    braking: [null],
    "late-hold": [forward, forward, level(2, -0.25), finite],
    "late-reverse": [forward, forward, level(-2, -0.75), finite],
    "immediate-refusal": [null, null, finite],
    "complete-singleton": [level(2), null],
};

function compareNative(binary: string, pin: Pin) {
    const { header: { endReason, count, rate, constants: { g } }, ticks, queries } = pin;
    const id = `native ${pin.id}`;
    if (pin.id === "truncated-knot") {
        check(id, "pinned verdict and prefix", [endReason, count], ["unsatisfiable", 3]);
        check(id, "ending/departing roll", [ticks[16 + 12], ticks[32 + 12]], [0, 1]);
    }
    if (pin.id === "late-reverse" || pin.id === "late-hold") {
        // Each validation clause has its own isolated failure on the last row.
        const speedDistance = Array.from({ length: count }, (_, i) => ticks.slice(16 * i + 8, 16 * i + 10));
        check(id, "packed speed/distance", speedDistance, pin.id === "late-reverse" ? [[4, 0], [4, 4], [-2, 5]] : [[2, 0], [0, 1], [0, 1]]);
    }
    const words = ["displaced", endReason, g, count, queries.length, rate, ...ticks, ...queries.flat()];
    const native = Bun.spawnSync([binary], { stdin: Buffer.from(words.join(" ")), stderr: "inherit" });
    check(id, "exit", native.exitCode, 0);
    const lines = native.stdout.toString().trim().split("\n");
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
        const actual = lines[i].split(" ").map(Number);
        check(id, `${location} field count`, actual.length, fields.length);
        fields.forEach((field, j) => {
            // The start frame, input lanes and queried stations are exact f32.
            // Only the rotated projections and bank need a bound: reserve
            // 2^-42 for unit-scale f64 rotation, projection and atan2 with
            // fewer than 64 rounded operations and no ill-conditioned divisor.
            const computed = (geometry.bank !== 0 && ["lateral", "normal", "bank"].includes(field)) ||
                (pin.id === "accelerating-pitch" && ["normal", "longitudinal"].includes(field));
            const scalar = (source: string, value: number) => {
                const key = `${location}.${field} ${source}`;
                if (computed) compare(id, key, actual[j], { kind: "scalar", value, bound: 2 ** -42 });
                else check(id, key, actual[j] === 0 ? 0 : actual[j], value);
            };
            if (field !== "bank") scalar("pin", (expected as Omit<Reading, "bank">)[field]);
            scalar("analytic", geometry[field]);
        });
    });
}

test("native displaced observations agree with the pin and independent geometry", async () => {
    const text = await Bun.file(`${import.meta.dir}/observation-displaced.jsonl`).text();
    const pins: Pin[] = text.trim().split("\n").map(line => JSON.parse(line));
    check("displaced observation", "pinned cases", pins.map(p => p.id), Object.keys(analytic));
    const binary = buildPublicationExample("observe_reference", process.env.KEXEDIT_OBSERVATION_NATIVE_BINARY);
    for (const pin of pins) compareNative(binary, pin);
}, 20_000);
