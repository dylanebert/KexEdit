// Run at the inventory pin. Transport raw Float32 words, not JSON numbers.
import { TICK_FLOATS, TICK_LANES as lanes, readTrajectory, type TrajectoryHeader } from "../../src/trajectory/trajectory";
import { bits, word } from "./packed-cases";

const base: TrajectoryHeader = {
    version: 1, count: 2, rate: 100, endReason: "stalled", endTick: 1,
    constants: { g: 10, heartToCom: -1, mass: 500, friction: 0, drag: 0 },
};

function capture(id: string, overrides: Partial<TrajectoryHeader> = {},
    edits: Record<number, number> = {}, length = base.count * TICK_FLOATS) {
    const header = { ...base, ...overrides };
    const ticks = new Float32Array(length);
    for (let i = lanes.rotation + 3; i < length; i += TICK_FLOATS) ticks[i] = 1;
    for (const [lane, value] of Object.entries(edits)) ticks[Number(lane)] = value;
    let diagnostic = "ok";
    try { readTrajectory({ header, ticks }); }
    catch (error) { if (!(error instanceof Error)) throw error; diagnostic = error.message; }
    const { version, count, rate, endTick, constants: c } = header;
    console.log(JSON.stringify({ id, input: [version, count, rate, endTick, c.g, c.heartToCom,
        c.mass, c.heartToRail ?? "absent", c.friction, c.drag, ...bits(ticks)].map(word).join(" "), diagnostic }));
}

const c = base.constants;
capture("version first", { version: 2, count: 0, rate: 0 });
capture("count before rate", { count: 0, rate: 0 });
capture("rate before end tick", { rate: Infinity, endTick: 0 });
capture("negative zero rate", { rate: -0 });
capture("stale end tick before constants and length", { endTick: 0, constants: { ...c, g: 0 } }, {}, TICK_FLOATS - 1);
capture("gravity before COM", { constants: { ...c, g: 0, heartToCom: NaN } });
capture("COM before mass", { constants: { ...c, heartToCom: -Infinity, mass: 0 } });
capture("mass before rail", { constants: { ...c, mass: -1, heartToRail: NaN } });
capture("rail before friction", { constants: { ...c, heartToRail: NaN, friction: -1 } });
capture("friction before drag", { constants: { ...c, friction: -1e-8, drag: -1 } });
capture("drag before length", { constants: { ...c, drag: Infinity } }, {}, TICK_FLOATS);
capture("length before lanes", {}, { [lanes.speed]: NaN }, 2 * TICK_FLOATS - 1);
capture("length rejects extra floats", {}, {}, 2 * TICK_FLOATS + 1);
capture("finite field order", {}, { [lanes.position + 1]: -Infinity, [lanes.speed]: NaN });
capture("float32 overflow before norm", {}, { [lanes.rotation + 3]: 0, [lanes.a]: 2 ** 128 });
capture("norm before w", {}, { [lanes.rotation + 3]: 0, [lanes.w]: 1 });
capture("w before reserved", {}, { [lanes.w]: -1, [lanes.reserved]: 3 });
capture("first reserved lane", {}, { [lanes.reserved]: 3 });
capture("second reserved lane", {}, { [lanes.reserved + 1]: -2, [TICK_FLOATS + lanes.distance]: NaN });
capture("second tick lanes", {}, { [TICK_FLOATS + lanes.omega + 2]: NaN });
capture("second tick rotation", {}, { [TICK_FLOATS + lanes.rotation + 3]: 2 });
// Consecutive f32 values bracketing each f64 norm threshold.
for (const [label, w] of [["low inside", Math.fround(1 - 1677 * 2 ** -24)],
    ["low outside", Math.fround(1 - 1678 * 2 ** -24)], ["high inside", Math.fround(1 + 838 * 2 ** -23)],
    ["high outside", Math.fround(1 + 839 * 2 ** -23)]] as const) {
    capture(label, {}, { [lanes.rotation + 3]: w });
}
capture("four component norm", {}, { [lanes.rotation]: 0.5, [lanes.rotation + 1]: -0.5,
    [lanes.rotation + 2]: 0.5, [lanes.rotation + 3]: -0.5 });
capture("non-axis invalid norm", {}, { [lanes.rotation]: 1, [lanes.rotation + 1]: 1 });
capture("initial-only with signed zeros", { count: 1, endTick: 0, endReason: "unsatisfiable",
    rate: Number.MIN_VALUE, constants: { ...c, heartToRail: -0, friction: -0, drag: -0 } },
    { [lanes.rotation + 3]: -1, [lanes.w]: -0, [lanes.reserved]: -0 }, TICK_FLOATS);
