import { test } from "bun:test";
import { check, compare } from "./compare";
import { buildPublicationExample } from "./publication-native";

const fields = ["lateral", "normal", "longitudinal", "bank", "rollRadPerSecond", "speedMps"] as const;
const quantities = ["height", "speed", "normal", "lateral"] as const;
type Observation = Record<typeof fields[number], number>;
type Sample = { value: number; tick: number };
type Pin = {
    id: string;
    header: { endReason: string; count: number; constants: { g: number } };
    ticks: number[];
    queries: (number | string)[];
    observations: (Observation | null)[];
    extrema: Record<typeof quantities[number], { min: Sample; max: Sample }>;
};

// Independent geometry: a straight accelerates at 2 m/s² for one second;
// a level yaw at 1/2 rad/s produces v/2 centripetal acceleration to the left.
// After one second the roll banks the rider by π/2, and the pitch lifts the
// rider by π/6. Gravity projects onto each of these tilted frames.
const theta = Math.PI / 6;
const analytic: Record<string, number[][]> = {
    turn: [[0, 1, 0, 0, 0, 4], [0, 1, 0, 0, 0, 4], [-0.25, 1, 0, 0, 0, 4], [-0.25, 1, 0, 0, 0, 4]],
    straight: [[0, 1, 0.25, 0, 0, 2], [0, 1, 0.25, 0, 0, 4], [0, 1, 0, 0, 0, 4]],
    backing: [[0.25, 1, 0, 0, 0, -4], [0.25, 1, 0, 0, 0, -4]],
    roll: [[0, 1, 0, 0, Math.PI / 2, 4], [-1, 0, 0, Math.PI / 2, Math.PI / 2, 4], [-1, 0, 0, Math.PI / 2, 0, 4]],
    pitch: [[0, 1 + theta / 2, 0, 0, 0, 4], [0, Math.cos(theta) + theta / 2, 0.5, 0, 0, 4],
        [0, Math.cos(theta), 0.5, 0, 0, 4]],
    singleton: [[0, 1, 0, 0, 0, 0]],
    stalled: [],
    unsatisfiable: [],
};

// First min and max ticks, in height/speed/normal/lateral order.
const analyticExtrema: Record<string, [number, number][]> = {
    straight: [[0, 0], [0, 1], [0, 0], [0, 0]],
    turn: [[0, 0], [0, 0], [0, 0], [2, 0]],
    roll: [[0, 0], [0, 0], [1, 0], [1, 0]],
};
const extremaFields = [null, "speedMps", "normal", "lateral"] as const;
const pinRoundoff = 2 ** -44; // f64 unit-scale atan2, no near-vertical probe.
function analyticBound(id: string, tick: number, field: typeof fields[number], expected: number) {
    if (field === "rollRadPerSecond" && expected !== 0) return 2 ** -24; // half an f32 ULP at π/2
    // Each nontrivial quaternion component packs within 2^-25. Propagating
    // through 2zw and 1−2z² (or the pitch equivalents) costs at most 2^-22
    // in either projection, including the pitch term's ≤2^-26 rate error.
    // For bank, the quarter-roll atan2 is conditioned at (1, 0): angle error
    // is at most 2^-22 given each projection's component-wise error ≤ 2^-23.
    if ((id === "roll" && tick > 0 && ["lateral", "normal", "bank"].includes(field)) ||
        (id === "pitch" && (field === "normal" || (tick > 0 && field === "longitudinal"))))
        return 2 ** -22 + pinRoundoff;
    return 0;
}

function scalar(id: string, field: string, actual: number, value: number, bound = 0) {
    // JSON pins and CLI values do not distinguish signed zero.
    if (bound === 0) check(id, field, actual === 0 ? 0 : actual, value);
    else compare(id, field, actual, { kind: "scalar", value, bound });
}

function compareNative(binary: string, pin: Pin) {
    const { header: { endReason, count, constants: { g } }, ticks, queries } = pin;
    const words = [endReason, g, count, queries.length, ...ticks, ...queries];
    const native = Bun.spawnSync([binary], { stdin: Buffer.from(words.join(" ")), stderr: "inherit" });
    const id = `native ${pin.id}`;
    check(id, "exit", native.exitCode, 0);
    const lines = native.stdout.toString().trim().split("\n");
    check(id, "line count", lines.length, queries.length + quantities.length);
    queries.forEach((query, i) => {
        const location = `tick ${query}`;
        const expected = pin.observations[i];
        const geometry = analytic[pin.id][i];
        check(id, `${location} pin eligibility`, expected !== null, geometry !== undefined);
        if (expected === null) return check(id, location, lines[i], "null");
        const actual = lines[i].split(" ").map(Number);
        check(id, `${location} field count`, actual.length, fields.length);
        fields.forEach((field, j) => {
            scalar(id, `${location}.${field} pin`, actual[j], expected[field], field === "bank" && expected.bank !== 0 ? pinRoundoff : 0);
            scalar(id, `${location}.${field} analytic`, actual[j], geometry[j], analyticBound(pin.id, i, field, geometry[j]));
        });
    });
    quantities.forEach((quantity, i) => {
        const values = lines[queries.length + i].split(" ").map(Number);
        check(id, `${quantity} extrema field count`, values.length, 4);
        for (const [j, bound] of (["min", "max"] as const).entries()) {
            const expected = pin.extrema[quantity][bound];
            check(id, `${quantity}.${bound}.tick`, values[2 * j], expected.tick);
            scalar(id, `${quantity}.${bound}.value`, values[2 * j + 1], expected.value);
            const analyticTick = analyticExtrema[pin.id]?.[i][j];
            if (analyticTick !== undefined) {
                check(id, `${quantity}.${bound}.tick analytic`, values[2 * j], analyticTick);
                const field = extremaFields[i];
                const value = field === null ? 0 : analytic[pin.id][analyticTick][fields.indexOf(field)];
                scalar(id, `${quantity}.${bound}.value analytic`, values[2 * j + 1], value,
                    field === null ? 0 : analyticBound(pin.id, analyticTick, field, value));
            }
        }
        if (pin.id === "pitch" && quantity === "height") {
            // Integral of 4 sin(θt) on [0,1], then 4 sin(θ) for a second.
            const peak = 4 * (1 - Math.cos(theta)) / theta + 4 * Math.sin(theta);
            scalar(id, "height.max analytic", values[3], peak, 2 ** -23 + pinRoundoff);
        }
    });
}

test("native reference observation and first extrema", async () => {
    const pins: Pin[] = (await Bun.file(`${import.meta.dir}/observation-reference.jsonl`).text()).trim().split("\n").map(line => JSON.parse(line));
    check("observation", "pinned cases", pins.map(p => p.id), Object.keys(analytic));
    const binary = buildPublicationExample("observe_reference", process.env.KEXEDIT_OBSERVATION_NATIVE_BINARY);
    for (const pin of pins) compareNative(binary, pin);
}, 20_000);
