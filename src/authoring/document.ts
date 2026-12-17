import { type Quat, UNIT_TOLERANCE, type Vec3 } from "../path/path";
import type { EnergyIntent } from "../trajectory/policies";
import { evaluateRide, type RideSource } from "../trajectory/ride";
import type { RideConstants } from "../trajectory/trajectory";
import { bodyRates, type BodyRateSpan } from "./body-rates";
import type { ConstantSpan } from "./constant-span";
import { forces, type ForceSpan } from "./forces";
import { geometry, type GeometryParameters } from "./geometry";
import { checkJsonMembers } from "./json-members";
import { checkShapedLanes, laneNames, type Lane, type PrescriptionLanes, type Region, resolvePrescriptions,
    type SampledLanes, sampledQuantities } from "./prescriptions";
import { builtInShapes } from "./shape-definitions";
import { evaluateLanes, type LaneValues, quantities, type ShapedTransition } from "./shaped-transitions";

const RATE = 100;
// Only the parameters of the force/driven witness, not a motion channel registry.
const parameters = ["normal", "lateral", "roll", "target", "accel"] as const;
export type Parameter = typeof parameters[number];

export function isParameter(value: string): value is Parameter {
    return parameters.some(name => name === value);
}

export interface RideKey {
    tick: number;
    value: number;
    /** Outgoing interpolation to the next key; the last value holds. */
    ease: "hold" | "linear";
}

export type RideSpan = { start: number; end: number } & Record<Parameter, RideKey[]>;

export type TargetShape = "linear" | "cubic" | "custom";
export type TargetSeed = readonly [0, number, number, number, 1];

/** Normalized quartic Bernstein controls, independent of the transition endpoints. */
export function isTargetSeed(value: unknown): value is TargetSeed {
    return Array.isArray(value) && value.length === 5 && value[0] === 0 && value[4] === 1 &&
        [value[1], value[2], value[3]].every(n => typeof n === "number" && n >= 0 && n <= 1);
}

export function isTargetShape(value: unknown): value is TargetShape {
    return value === "linear" || value === "cubic" || value === "custom";
}

export function isTargetBias(value: unknown): value is number {
    return typeof value === "number" && value >= -1 && value <= 1;
}

export interface TargetKey {
    /** Integer ticks from the start of the transition. */
    offset: number;
    /** Absolute target in m/s. */
    value: number;
}

/** A present key list is nonempty and strictly ordered inside the transition. */
export function isTargetKeys(value: unknown, duration: number): value is TargetKey[] {
    if (!Array.isArray(value) || value.length === 0) return false;
    let previous = 0;
    for (const key of value) {
        if (!key || typeof key !== "object" || Array.isArray(key) || Object.keys(key).length !== 2 ||
            !Object.hasOwn(key, "offset") || !Object.hasOwn(key, "value") ||
            !Number.isSafeInteger(key.offset) || key.offset <= previous || key.offset >= duration ||
            !Number.isFinite(key.value)) return false;
        previous = key.offset;
    }
    return true;
}

export interface TargetTransition {
    start: number;
    end: number;
    destination: number;
    /** Absent only for unshaped legacy entries, which sample linearly. */
    shape?: TargetShape;
    /** Cubic bias; positive advances progress toward the destination. */
    bias?: number;
    seed?: TargetSeed;
    keys?: TargetKey[];
}

export type RollTransition = Pick<TargetTransition, "start" | "end" | "destination"> & { shape: "cubic" };

type RideState = {
    initial: { position: Vec3; rotation: Quat; speed: number };
    constants: RideConstants;
};
type RideBase = RideState & { spans: RideSpan[] };

/** Force/driven motion at 100 Hz. Spans own [start, end) input ticks. */
export type RideDocument = RideBase & (
    { version: 1 } | { version: 2; targetTransitions: TargetTransition[]; rollTransitions?: RollTransition[] }
);

/** One constant body-rate span at 100 Hz, with an independent energy prescription. */
export type BodyRateDocument = RideState & { version: 3; span: BodyRateSpan; energy: EnergyIntent };
type HandoffSpan = { start: number } & (
    Omit<ForceSpan, "start"> | Omit<ConstantSpan<typeof geometry.id, GeometryParameters>, "start">
);

/** Contiguous constant force or geometry spans at 100 Hz, with ride-wide energy. */
export type HandoffDocument = RideState & { version: 4; spans: HandoffSpan[]; energy: EnergyIntent };
/** Shaped transitions and initial lane prescriptions at 100 Hz, with ride-wide energy. */
export type LaneDocument = RideState & {
    version: 5;
    length: number;
    initialLanes: LaneValues;
    transitions: ShapedTransition[];
    energy: EnergyIntent;
};
/** Manual per-tick prescriptions at 100 Hz. Every lane covers [0, length). */
export type SampledDocument = RideState & { version: 6; length: number; lanes: SampledLanes };
export type SavedRideDocument = RideDocument | BodyRateDocument | HandoffDocument | LaneDocument | SampledDocument;

function invalid(field: string, message: string): never {
    throw new Error(`ride document ${field}: ${message}`);
}

function object(value: unknown, field: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid(field, "expected an object");
    return value as Record<string, unknown>;
}

function fields(value: unknown, field: string, names: readonly string[]) {
    const record = object(value, field);
    for (const key of Object.keys(record)) {
        if (!names.includes(key)) invalid(`${field}.${key}`, "unknown member");
    }
    for (const key of names) {
        if (!Object.hasOwn(record, key)) invalid(`${field}.${key}`, "missing member");
    }
    return record;
}

function finite(value: unknown, field: string): number {
    if (typeof value !== "number" || !Number.isFinite(value)) invalid(field, "expected a finite number");
    return value;
}

function tuple(value: unknown, size: number, field: string): number[] {
    if (!Array.isArray(value) || value.length !== size) invalid(field, `expected ${size} components`);
    return Array.from(value, (item, i) => finite(item, `${field}[${i}]`));
}

function tick(value: unknown, field: string): number {
    const n = finite(value, field);
    if (!Number.isSafeInteger(n) || n < 0) invalid(field, "expected a nonnegative safe integer tick");
    return n;
}

function keys(value: unknown, field: string, start: number, end: number, parameter: Parameter): RideKey[] {
    if (!Array.isArray(value) || value.length === 0) invalid(field, "expected at least one key");
    let previous = start - 1;
    return Array.from(value, (item, i) => {
        const at = `${field}[${i}]`;
        const key = fields(item, at, ["tick", "value", "ease"]);
        const time = tick(key.tick, `${at}.tick`);
        if (i === 0 && time !== start) invalid(`${at}.tick`, "first key must be at the span start");
        if (time <= previous || time > end) invalid(`${at}.tick`, "keys must increase through the span end at most");
        previous = time;
        const number = finite(key.value, `${at}.value`);
        if (parameter === "accel" && number < 0) invalid(`${at}.value`, "acceleration limit must be nonnegative");
        const { ease } = key;
        if (ease !== "hold" && ease !== "linear") invalid(`${at}.ease`, "expected hold or linear");
        return { tick: time, value: number, ease };
    });
}

function readState(doc: Record<string, unknown>): RideState {
    const init = fields(doc.initial, "initial", ["position", "rotation", "speed"]);
    const position = tuple(init.position, 3, "initial.position") as unknown as Vec3;
    const rotation = tuple(init.rotation, 4, "initial.rotation") as unknown as Quat;
    if (Math.abs(Math.hypot(...rotation) - 1) > UNIT_TOLERANCE) invalid("initial.rotation", "expected a unit quaternion");
    const speed = finite(init.speed, "initial.speed");
    // Tick zero is checked after Float32 packing. Check that representation too,
    // but preserve the authored doubles; this says nothing about later solved rows.
    if (!position.every(n => Number.isFinite(Math.fround(n))))
        invalid("initial.position", "expected finite Float32 components");
    if (!Number.isFinite(Math.fround(speed))) invalid("initial.speed", "expected a finite Float32 value");
    if (Math.abs(Math.hypot(...rotation.map(Math.fround)) - 1) > UNIT_TOLERANCE)
        invalid("initial.rotation", "expected a unit quaternion after Float32 packing");
    const names = ["g", "heartToCom", "mass", "friction", "drag"];
    if (Object.hasOwn(object(doc.constants, "constants"), "heartToRail")) names.push("heartToRail");
    const c = fields(doc.constants, "constants", names);
    const constants = {
        g: finite(c.g, "constants.g"), heartToCom: finite(c.heartToCom, "constants.heartToCom"),
        mass: finite(c.mass, "constants.mass"), friction: finite(c.friction, "constants.friction"),
        drag: finite(c.drag, "constants.drag"),
        ...(Object.hasOwn(c, "heartToRail") ? { heartToRail: finite(c.heartToRail, "constants.heartToRail") } : {}),
    };
    for (const name of ["g", "mass"] as const) {
        if (constants[name] <= 0) invalid(`constants.${name}`, "expected a positive number");
    }
    for (const name of ["friction", "drag"] as const) {
        if (constants[name] < 0) invalid(`constants.${name}`, "expected a nonnegative number");
    }
    return { initial: { position, rotation, speed }, constants };
}

function readBase(doc: Record<string, unknown>): RideBase {
    const state = readState(doc);
    if (!Array.isArray(doc.spans) || doc.spans.length === 0) invalid("spans", "expected at least one span");
    let nextStart = 0;
    const spans = Array.from(doc.spans, (item, i): RideSpan => {
        const at = `spans[${i}]`;
        const span = fields(item, at, ["start", "end", ...parameters]);
        const start = tick(span.start, `${at}.start`);
        const end = tick(span.end, `${at}.end`);
        if (start !== nextStart) invalid(`${at}.start`, `expected ${nextStart}`);
        if (end <= start) invalid(`${at}.end`, "expected end after start");
        nextStart = end;
        const read = (name: Parameter) => keys(span[name], `${at}.${name}`, start, end, name);
        return { start, end, normal: read("normal"), lateral: read("lateral"), roll: read("roll"),
            target: read("target"), accel: read("accel") };
    });
    return { ...state, spans };
}

type TransitionProperty = "target" | "roll";

function readTransitionBounds(entry: Record<string, unknown>, at: string) {
    const start = tick(entry.start, `${at}.start`);
    const end = tick(entry.end, `${at}.end`);
    if (end <= start) invalid(at, "expected end after start");
    return { start, end };
}

function checkTransitionPlacement({ start, end }: Pick<TargetTransition, "start" | "end">, at: string,
    spans: readonly RideSpan[], property: TransitionProperty, previousEnd: number) {
    const span = spans.find(span => span.start < start && end < span.end);
    if (!span) invalid(at, "start and end must be inside one span");
    if (start <= previousEnd) invalid(at, "transitions must be ordered and cannot share ticks");
    const keys = span[property];
    const next = keys.findIndex(key => key.tick >= start);
    if (next !== -1) {
        if (keys[next].tick <= end) invalid(at, `conflicts with a ${property} key`);
        if (keys[next - 1].ease === "linear") invalid(at, `conflicts with ${property} interpolation`);
    }
}

/** Read one strict cubic roll entry; placement is validated against the ride separately. */
export function readRollTransition(value: unknown, at: string): RollTransition {
    const entry = fields(value, at, ["start", "end", "destination", "shape"]);
    const { start, end } = readTransitionBounds(entry, at);
    if (entry.shape !== "cubic") invalid(`${at}.shape`, "expected cubic");
    return { start, end, destination: finite(entry.destination, `${at}.destination`), shape: "cubic" };
}

function readRollTransitions(value: unknown, spans: readonly RideSpan[]): RollTransition[] {
    if (!Array.isArray(value)) invalid("rollTransitions", "expected an array");
    let previousEnd = -1;
    return Array.from(value, (item, i) => {
        const at = `rollTransitions[${i}]`;
        const entry = readRollTransition(item, at);
        checkTransitionPlacement(entry, at, spans, "roll", previousEnd);
        previousEnd = entry.end;
        return entry;
    });
}

/** Read one target entry; placement is validated against the ride separately. */
export function readTargetTransition(value: unknown, at: string): TargetTransition {
    const names = ["start", "end", "destination"];
    const record = object(value, at);
    if (Object.hasOwn(record, "shape")) names.push("shape");
    if (Object.hasOwn(record, "bias")) names.push("bias");
    if (Object.hasOwn(record, "seed")) names.push("seed");
    const hasKeys = Object.hasOwn(record, "keys");
    if (hasKeys) names.push("keys");
    const entry = fields(record, at, names);
    const { shape, bias, seed } = entry;
    if (Object.hasOwn(entry, "shape") && !isTargetShape(shape)) invalid(`${at}.shape`, "expected linear, cubic or custom");
    if (shape === "custom") {
        if (!isTargetSeed(seed)) invalid(`${at}.seed`, "expected [0, a, b, c, 1] with controls in [0, 1]");
    } else if (Object.hasOwn(entry, "seed")) invalid(`${at}.seed`, "requires custom shape");
    if (Object.hasOwn(entry, "bias")) {
        if (shape !== "cubic") invalid(`${at}.bias`, "requires explicit cubic shape");
        if (!isTargetBias(bias)) invalid(`${at}.bias`, "expected a finite number in [-1, 1]");
    }
    const { start, end } = readTransitionBounds(entry, at);
    let pins: TargetKey[] | undefined;
    if (hasKeys) {
        if (shape !== "custom" || !isTargetKeys(entry.keys, end - start))
            invalid(`${at}.keys`, "expected custom shape with ordered interior integer offsets and finite values");
        pins = entry.keys.map(({ offset, value }) => ({ offset, value }));
    }
    return { start, end, destination: finite(entry.destination, `${at}.destination`),
        ...(isTargetShape(shape) ? { shape } : {}), ...(isTargetBias(bias) ? { bias } : {}),
        ...(isTargetSeed(seed) ? { seed: [...seed] } : {}),
        ...(pins ? { keys: pins } : {}) };
}

function readTargetTransitions(value: unknown, spans: readonly RideSpan[]): TargetTransition[] {
    if (!Array.isArray(value)) invalid("targetTransitions", "expected an array");
    let previousEnd = -1;
    return Array.from(value, (item, i) => {
        const at = `targetTransitions[${i}]`;
        const entry = readTargetTransition(item, at);
        checkTransitionPlacement(entry, at, spans, "target", previousEnd);
        previousEnd = entry.end;
        return entry;
    });
}

function readBodyRateDocument(value: unknown): BodyRateDocument {
    const doc = fields(value, "root", ["version", "initial", "constants", "span", "energy"]);
    const state = readState(doc);
    const span = fields(doc.span, "span", ["definition", "start", "end", "parameters"]);
    if (span.definition !== bodyRates.id) invalid("span.definition", "expected body-rates");
    if (span.start !== 0) invalid("span.start", "expected tick 0");
    const end = tick(span.end, "span.end");
    if (end === 0) invalid("span.end", "expected end after start");
    const names = ["pitchRadPerSecond", "yawRadPerSecond", "rollRadPerSecond"];
    const p = fields(span.parameters, "span.parameters", names);
    const parameters = {
        pitchRadPerSecond: finite(p.pitchRadPerSecond, "span.parameters.pitchRadPerSecond"),
        yawRadPerSecond: finite(p.yawRadPerSecond, "span.parameters.yawRadPerSecond"),
        rollRadPerSecond: finite(p.rollRadPerSecond, "span.parameters.rollRadPerSecond"),
    };
    return { version: 3, ...state, span: { definition: bodyRates.id, start: span.start, end, parameters },
        energy: readEnergy(doc.energy) };
}

function readHandoffDocument(value: unknown): HandoffDocument {
    const doc = fields(value, "root", ["version", "initial", "constants", "spans", "energy"]);
    const state = readState(doc);
    if (!Array.isArray(doc.spans) || doc.spans.length === 0) invalid("spans", "expected at least one span");
    let nextStart = 0;
    const spans = Array.from(doc.spans, (item, i): HandoffSpan => {
        const at = `spans[${i}]`;
        const span = fields(item, at, ["definition", "start", "end", "parameters"]);
        const start = tick(span.start, `${at}.start`);
        const end = tick(span.end, `${at}.end`);
        if (start !== nextStart) invalid(`${at}.start`, `expected ${nextStart}`);
        if (end <= start) invalid(`${at}.end`, "expected end after start");
        nextStart = end;
        const path = `${at}.parameters`;
        switch (span.definition) {
            case forces.id: {
                const p = fields(span.parameters, path, ["normalG", "lateralG", "rollRadPerSecond"]);
                return { definition: forces.id, start, end, parameters: {
                    normalG: finite(p.normalG, `${path}.normalG`), lateralG: finite(p.lateralG, `${path}.lateralG`),
                    rollRadPerSecond: finite(p.rollRadPerSecond, `${path}.rollRadPerSecond`),
                } };
            }
            case geometry.id: {
                const p = fields(span.parameters, path, ["pitchRadPerMeter", "yawRadPerMeter", "rollRadPerMeter"]);
                return { definition: geometry.id, start, end, parameters: {
                    pitchRadPerMeter: finite(p.pitchRadPerMeter, `${path}.pitchRadPerMeter`),
                    yawRadPerMeter: finite(p.yawRadPerMeter, `${path}.yawRadPerMeter`),
                    rollRadPerMeter: finite(p.rollRadPerMeter, `${path}.rollRadPerMeter`),
                } };
            }
            default: return invalid(`${at}.definition`, "expected forces or geometry");
        }
    });
    return { version: 4, ...state, spans, energy: readEnergy(doc.energy) };
}

function isLaneQuantity<L extends keyof LaneValues>(lane: L, value: unknown): value is typeof quantities[L][number] {
    return (quantities[lane] as readonly unknown[]).includes(value);
}

/** Validate a v5 lane document and return it in canonical order. */
export function readLaneDocument(value: unknown): LaneDocument {
    const doc = fields(value, "root", ["version", "initial", "constants", "length", "initialLanes", "transitions", "energy"]);
    if (doc.version !== 5) invalid("version", "expected 5");
    const state = readState(doc);
    const length = tick(doc.length, "length");
    if (length === 0) invalid("length", "expected a positive tick length");
    const lanes = Object.keys(quantities) as (keyof LaneValues)[];
    const seeds = object(doc.initialLanes, "initialLanes");
    fields(seeds, "initialLanes", lanes.filter(lane => Object.hasOwn(seeds, lane)));
    const initialLanes: LaneValues = {};
    for (const lane of lanes) {
        if (!Object.hasOwn(seeds, lane)) continue;
        const at = `initialLanes.${lane}`;
        const seed = fields(seeds[lane], at, ["quantity", "value"]);
        const { quantity } = seed;
        if (!isLaneQuantity(lane, quantity)) invalid(`${at}.quantity`, `expected ${quantities[lane].join(", ")}`);
        Object.assign(initialLanes, { [lane]: { quantity, value: finite(seed.value, `${at}.value`) } });
    }
    if (!Array.isArray(doc.transitions)) invalid("transitions", "expected an array");
    const transitions = Array.from(doc.transitions, (item, i): ShapedTransition => {
        const at = `transitions[${i}]`;
        const entry = fields(item, at, ["lane", "quantity", "start", "end", "to", "shape"]);
        if (typeof entry.lane !== "string" || !Object.hasOwn(quantities, entry.lane))
            invalid(`${at}.lane`, `expected ${lanes.join(", ")}`);
        const lane = entry.lane as keyof LaneValues;
        const { quantity } = entry;
        if (!isLaneQuantity(lane, quantity)) invalid(`${at}.quantity`, `expected ${quantities[lane].join(", ")}`);
        const seed = initialLanes[lane];
        if (!seed) invalid(`${at}.lane`, `missing initial value for ${lane}`);
        if (quantity !== seed.quantity) invalid(`${at}.quantity`, `unsupported handoff from ${seed.quantity} to ${quantity}`);
        const start = tick(entry.start, `${at}.start`);
        const end = tick(entry.end, `${at}.end`);
        if (end <= start || end > length) invalid(`${at}.end`, "expected end after start and at most length");
        const to = finite(entry.to, `${at}.to`);
        const { id, params } = fields(entry.shape, `${at}.shape`, ["id", "params"]);
        if (typeof id !== "string" || !Object.hasOwn(builtInShapes, id)) invalid(`${at}.shape.id`, "expected a built-in shape");
        if (id !== "bezier" && params !== null) invalid(`${at}.shape.params`, `expected null for ${id}`);
        return { lane, quantity, start, end, to,
            shape: { id, params: id === "bezier" ? tuple(params, 2, `${at}.shape.params`) : null } } as ShapedTransition;
    });
    // Keep source indices for diagnostics even when the input is out of order.
    const ordered = [...transitions.entries()].sort(([, a], [, b]) =>
        a.start - b.start || lanes.indexOf(a.lane) - lanes.indexOf(b.lane));
    const ends: Partial<Record<keyof LaneValues, number>> = {};
    for (const [i, { lane, start, end }] of ordered) {
        if (start < (ends[lane] ?? 0)) invalid(`transitions[${i}].start`, "overlapping transitions in the same lane");
        ends[lane] = end;
    }
    return { version: 5, ...state, length, initialLanes, transitions: ordered.map(([, transition]) => transition),
        energy: readEnergy(doc.energy) };
}

/** Read an explicit saved energy prescription. */
export function readEnergy(value: unknown): EnergyIntent {
    switch (object(value, "energy").kind) {
        case "free":
            fields(value, "energy", ["kind"]);
            return { kind: "free" };
        case "driven": {
            const energy = fields(value, "energy", ["kind", "target", "accel"]);
            const target = finite(energy.target, "energy.target");
            const accel = finite(energy.accel, "energy.accel");
            if (accel < 0) invalid("energy.accel", "acceleration limit must be nonnegative");
            return { kind: "driven", target, accel };
        }
        default: return invalid("energy.kind", "expected driven or free");
    }
}

/** Validate a legacy force/driven document in canonical member order. */
export function validateRide(value: unknown): RideDocument {
    const names = ["version", "initial", "constants", "spans"];
    switch (object(value, "root").version) {
        case 1: return { version: 1, ...readBase(fields(value, "root", names)) };
        case 2: {
            const hasRoll = Object.hasOwn(object(value, "root"), "rollTransitions");
            const doc = fields(value, "root", [...names, "targetTransitions", ...(hasRoll ? ["rollTransitions"] : [])]);
            const base = readBase(doc);
            const targetTransitions = readTargetTransitions(doc.targetTransitions, base.spans);
            const rollTransitions = hasRoll ? readRollTransitions(doc.rollTransitions, base.spans) : [];
            return { version: 2, ...base, targetTransitions, ...(hasRoll ? { rollTransitions } : {}) };
        }
        case 3: return invalid("version", "body-rates documents are not supported here; expected version 1 or 2");
        default: return invalid("version", "unsupported version; expected 1 or 2");
    }
}

/** File revisions advance independently of motion schemas. Unmarked .ride.json
 * is revision zero: importing it adds only the kex stamp on native save.
 * Future steps must validate the source and preserve authored parameters and
 * sampling, never promote one motion schema to another by baking samples. */
function parseRide(text: string) {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        invalid("JSON", "malformed JSON text");
    }
    checkJsonMembers(text, path => invalid(path, "duplicate JSON member"));
    const root = object(value, "root");
    if (Object.hasOwn(root, "track")) invalid("root.track", "Kex2D documents are not KexEdit rides");
    if (!Object.hasOwn(root, "kex")) return root;
    const { kex, ...ride } = root;
    if (kex !== 1) invalid("kex", "unsupported file revision; expected 1");
    return ride;
}

function readSampledDocument(value: unknown): SampledDocument {
    const doc = fields(value, "root", ["version", "initial", "constants", "length", "lanes"]);
    const state = readState(doc);
    const length = tick(doc.length, "length");
    if (length === 0) invalid("length", "expected a positive tick length");
    const source = fields(doc.lanes, "lanes", laneNames);
    function readLane<L extends Lane>(lane: L): SampledLanes[L] {
        const regions = source[lane];
        if (!Array.isArray(regions)) invalid(`lanes.${lane}`, "expected an array");
        let cursor = 0;
        const canonical = Array.from(regions, (item, i) => {
            const path = `lanes.${lane}[${i}]`;
            const { quantity } = object(item, path);
            if (!(sampledQuantities[lane] as readonly unknown[]).includes(quantity)) {
                invalid(`${path}.quantity`, `expected ${sampledQuantities[lane].join(", ")}`);
            }
            const bounds = ["start", "end", "quantity"];
            const region = fields(item, path, quantity === "free" ? bounds :
                [...bounds, "values", ...(lane === "speed" ? ["accelerationLimit"] : [])]);
            const start = tick(region.start, `${path}.start`);
            const end = tick(region.end, `${path}.end`);
            if (start !== cursor) invalid(`${path}.start`, `expected contiguous coverage starting at tick ${cursor}`);
            if (end <= start || end > length) invalid(`${path}.end`, "expected end after start and at most length");
            cursor = end;
            if (quantity === "free") return { start, end, quantity };
            const values = tuple(region.values, end - start, `${path}.values`);
            if (lane !== "speed") return { start, end, quantity, values };
            const limit = (value: unknown, field: string) => {
                const n = finite(value, field);
                if (n < 0) invalid(field, "acceleration limit must be nonnegative");
                return n;
            };
            const at = `${path}.accelerationLimit`;
            const raw = region.accelerationLimit;
            const accelerationLimit = Array.isArray(raw)
                ? tuple(raw, end - start, at).map((n, i) => limit(n, `${at}[${i}]`))
                : limit(raw, at);
            return { start, end, quantity, values, accelerationLimit };
        });
        if (cursor !== length) invalid(`lanes.${lane}`, `missing coverage at tick ${cursor}`);
        return canonical as SampledLanes[L];
    }
    return { version: 6, ...state, length, lanes: {
        pitch: readLane("pitch"), yaw: readLane("yaw"), roll: readLane("roll"), speed: readLane("speed"),
    } };
}

function validateSavedRide(value: unknown): SavedRideDocument {
    switch (object(value, "root").version) {
        case 1: case 2: return validateRide(value);
        case 3: return readBodyRateDocument(value);
        case 4: return readHandoffDocument(value);
        case 5: return readLaneDocument(value);
        case 6: return readSampledDocument(value);
        default: return invalid("version", "unsupported version; expected 1, 2, 3, 4, 5 or 6");
    }
}

/** Open a saved document for headless evaluation, without running motion policies. */
export function openSavedRide(text: string): SavedRideDocument {
    return validateSavedRide(parseRide(text));
}

/** Open a legacy force/driven document. */
export function openRide(text: string): RideDocument {
    return validateRide(parseRide(text));
}

// All string members in a validated ride are enums, none equal to "-0".
// JSON.stringify emits shortest round-trip doubles except for signed zero.
function emitRide(ride: SavedRideDocument) {
    const json = JSON.stringify(ride, (_, value) => Object.is(value, -0) ? "-0" : value, 2);
    return json.replaceAll('"-0"', '-0') + "\n";
}

/** Canonical .kex: file revision first, then the validated authored fields in schema order. */
export function saveKex(document: SavedRideDocument): string {
    const native = { kex: 1, ...validateSavedRide(document) };
    return emitRide(native);
}

/** Canonical unmarked .ride.json for legacy clients. */
export function saveRide(document: SavedRideDocument): string {
    return emitRide(validateSavedRide(document));
}

type SamplingKey = Omit<RideKey, "ease"> & {
    ease: "hold" | TargetShape; bias?: number; seed?: TargetSeed; pins?: TargetKey[];
};

function mix(a: number, b: number, t: number) {
    // For like signs, step from the nearer endpoint. For unlike signs,
    // weight before combining so the endpoint difference cannot overflow.
    if (Math.sign(a) === Math.sign(b)) {
        return t <= 0.5 ? a + t * (b - a) : b + (1 - t) * (a - b);
    }
    return (1 - t) * a + t * b;
}

function seedAt([p0, p1, p2, p3, p4]: TargetSeed, u: number) {
    // Evaluate the quartic through convex blends, including near flat endpoints.
    const a = mix(p0, p1, u), b = mix(p1, p2, u), c = mix(p2, p3, u), d = mix(p3, p4, u);
    const e = mix(a, b, u), f = mix(b, c, u), g = mix(c, d, u);
    return mix(mix(e, f, u), mix(f, g, u), u);
}

// Called at increasing ticks inside one span. A key at end can be the right endpoint only.
function sampler(keys: readonly SamplingKey[]) {
    let i = 0;
    let pin = 0;
    return (tick: number) => {
        while (keys[i + 1]?.tick <= tick) {
            i++;
            pin = 0;
        }
        const a = keys[i];
        const b = keys[i + 1];
        if (a.ease === "hold" || !b || tick === a.tick) return a.value;
        const offset = tick - a.tick;
        const duration = b.tick - a.tick;
        const u = offset / duration;
        const { seed } = a;
        if (seed) {
            if (!a.pins?.length) return mix(a.value, b.value, seedAt(seed, u));
            while (a.pins[pin]?.offset < offset) pin++;
            const right = a.pins[pin];
            if (right?.offset === offset) return right.value;
            const left = a.pins[pin - 1];
            const from = left?.offset ?? 0;
            const to = right?.offset ?? duration;
            const t = (offset - from) / (to - from);
            // Pin chord plus the seed's departure from its own chord on this interval.
            const chord = mix(left?.value ?? a.value, right?.value ?? b.value, t);
            const delta = seedAt(seed, u) - mix(seedAt(seed, from / duration), seedAt(seed, to / duration), t);
            const end = delta * b.value;
            const start = -delta * a.value;
            const departure = start + end;
            // If the departure alone overflows, first sum with the chord, which
            // can offset it even when the departure is outside the finite range.
            const value = Number.isFinite(departure) ? chord + departure : (chord + start) + end;
            if (!Number.isFinite(value)) throw new Error(`target tick ${tick}: nonfinite prescribed speed`);
            return value;
        }
        let t = a.ease === "cubic" ? u * u * (3 - 2 * u) : u;
        if (a.bias) t += 3 * a.bias * (u * (1 - u)) ** 2;
        return mix(a.value, b.value, t);
    };
}

// Derive sampling keys without modifying or serializing the legacy keys.
function transitionKeys(document: RideDocument, span: RideSpan, property: TransitionProperty): readonly SamplingKey[] {
    const base = span[property];
    if (document.version === 1) return base;
    const transitions: readonly TargetTransition[] | undefined =
        property === "target" ? document.targetTransitions : document.rollTransitions;
    if (!transitions?.length) return base;
    const keys: SamplingKey[] = [];
    let i = 0;
    for (const { start, end, destination, shape, bias, seed, keys: pins } of transitions) {
        if (start < span.start) continue;
        if (start >= span.end) break;
        while (i < base.length && base[i].tick < start) keys.push(base[i++]);
        // A legacy last key with linear ease had no endpoint; keep it holding.
        const incoming = keys[keys.length - 1];
        if (incoming.ease === "linear") keys[keys.length - 1] = { ...incoming, ease: "hold" };
        keys.push({ tick: start, value: incoming.value, ease: shape ?? "linear", bias, seed, pins },
            { tick: end, value: destination, ease: "hold" });
    }
    return keys.concat(base.slice(i));
}

/** Sample the prescribed target at an owned tick of a validated document. */
export function targetAt(document: RideDocument, time: number): number {
    return prescribedAt(document, "target", time);
}

/** Sample the prescribed roll rate in rad/s at an owned tick. */
export function rollAt(document: RideDocument, time: number): number {
    return prescribedAt(document, "roll", time);
}

function prescribedAt(document: RideDocument, property: TransitionProperty, time: number): number {
    const span = document.spans.find(span => span.start <= time && time < span.end);
    if (!span || !Number.isSafeInteger(time)) throw new Error(`${property} tick: expected an owned integer tick`);
    return sampler(transitionKeys(document, span, property))(time);
}

function energyRegion(start: number, end: number, energy: EnergyIntent): Region<"speed"> {
    return energy.kind === "free" ? { start, end, quantity: "free" }
        : { start, end, quantity: "speedMps", value: energy.target, accelerationLimit: energy.accel };
}

function samplesBetween(start: number, end: number, sample: (tick: number) => number): number[] {
    return Array.from({ length: end - start }, (_, i) => sample(start + i));
}

// Keep authored transition edges even when the values on both sides are equal.
function regionsBetween(start: number, end: number, transitions: readonly { start: number; end: number }[]) {
    const regions: { start: number; end: number; transition: boolean }[] = [];
    let cursor = start;
    for (const span of transitions) {
        if (span.start < start || span.end > end) continue;
        if (cursor < span.start) regions.push({ start: cursor, end: span.start, transition: false });
        regions.push({ start: span.start, end: span.end, transition: true });
        cursor = span.end;
    }
    if (cursor < end) regions.push({ start: cursor, end, transition: false });
    return regions;
}

function legacyRegions(document: RideDocument, span: RideSpan, parameter: Parameter) {
    const keys = parameter === "target" || parameter === "roll" ? transitionKeys(document, span, parameter) : span[parameter];
    const sample = sampler(keys);
    // The Speed prescription changes at both target and acceleration-limit keys.
    const limitKeys = parameter === "target" ? span.accel : [];
    let limit = 0;
    return keys.flatMap((key, i) => {
        let start = key.tick;
        const next = keys[i + 1];
        const end = next?.tick ?? span.end;
        // An end key shapes the previous interval but never owns a tick.
        if (start === end) return [];
        const region = (end: number) => ({ start, end, ...(key.ease === "hold" || !next ? { value: key.value }
            : { values: samplesBetween(start, end, sample), transition: true as const }) });
        const regions: ReturnType<typeof region>[] = [];
        while (limitKeys[limit]?.tick <= start) limit++;
        while (limitKeys[limit]?.tick < end) {
            const edge = limitKeys[limit++].tick;
            regions.push(region(edge));
            start = edge;
        }
        regions.push(region(end));
        return regions;
    });
}

/** Read the authoritative lane regions without solving motion. */
export function readPrescriptions(input: SavedRideDocument): { length: number; lanes: PrescriptionLanes } {
    const document = validateSavedRide(input);
    if (document.version === 6) return document;
    if (document.version === 5) {
        const { length, transitions, initialLanes, energy } = document;
        checkShapedLanes(0, initialLanes);
        const samples = evaluateLanes(length, transitions, builtInShapes, initialLanes);
        const regions = <L extends "pitch" | "yaw" | "roll", Q extends string>(lane: L, quantity: Q) =>
            regionsBetween(0, length, transitions.filter(span => span.lane === lane)).map(({ start, end, transition }) => ({
                start, end, quantity, ...(transition ? { transition: true as const,
                    values: samplesBetween(start, end, tick => samples[tick][lane]!.value) }
                    : { value: samples[start][lane]!.value }),
            }));
        return { length, lanes: {
            pitch: regions("pitch", "normalG"), yaw: regions("yaw", "lateralG"), roll: regions("roll", "rollRadPerSecond"),
            speed: [energyRegion(0, length, energy)],
        } };
    }
    if (document.version === 3) {
        const { start, end, parameters: p } = document.span;
        return { length: end, lanes: {
            pitch: [{ start, end, quantity: "pitchRadPerSecond", value: p.pitchRadPerSecond }],
            yaw: [{ start, end, quantity: "yawRadPerSecond", value: p.yawRadPerSecond }],
            roll: [{ start, end, quantity: "rollRadPerSecond", value: p.rollRadPerSecond }],
            speed: [energyRegion(start, end, document.energy)],
        } };
    }
    const lanes: { [L in Lane]: Region<L>[] } = { pitch: [], yaw: [], roll: [], speed: [] };
    const length = document.spans.at(-1)!.end;
    if (document.version === 4) {
        for (const span of document.spans) {
            const { start, end } = span;
            if (span.definition === forces.id) {
                const p = span.parameters;
                lanes.pitch.push({ start, end, quantity: "normalG", value: p.normalG });
                lanes.yaw.push({ start, end, quantity: "lateralG", value: p.lateralG });
                lanes.roll.push({ start, end, quantity: "rollRadPerSecond", value: p.rollRadPerSecond });
            } else {
                const p = span.parameters;
                lanes.pitch.push({ start, end, quantity: "pitchRadPerMeter", value: p.pitchRadPerMeter });
                lanes.yaw.push({ start, end, quantity: "yawRadPerMeter", value: p.yawRadPerMeter });
                lanes.roll.push({ start, end, quantity: "rollRadPerMeter", value: p.rollRadPerMeter });
            }
        }
        lanes.speed.push(energyRegion(0, length, document.energy));
    } else {
        for (const span of document.spans) {
            for (const region of legacyRegions(document, span, "normal")) lanes.pitch.push({ ...region, quantity: "normalG" });
            for (const region of legacyRegions(document, span, "lateral")) lanes.yaw.push({ ...region, quantity: "lateralG" });
            for (const region of legacyRegions(document, span, "roll")) lanes.roll.push({ ...region, quantity: "rollRadPerSecond" });
            const accel = sampler(span.accel);
            for (const region of legacyRegions(document, span, "target")) {
                lanes.speed.push({ ...region, quantity: "speedMps", accelerationLimit: samplesBetween(region.start, region.end, accel) });
            }
        }
    }
    return { length, lanes };
}

/** Resolve the same lane regions used for display into one policy intent per tick. */
export function resolveRide(document: SavedRideDocument): RideSource & { lanes: PrescriptionLanes } {
    const { length, lanes } = readPrescriptions(document);
    return { initial: { ...document.initial, distance: 0 }, constants: document.constants, rate: RATE,
        length, lanes, intents: resolvePrescriptions(length, lanes) };
}

/** Solve a validated document through the existing scene-free evaluator. */
export function solveRide(document: SavedRideDocument) {
    return evaluateRide(resolveRide(document));
}
