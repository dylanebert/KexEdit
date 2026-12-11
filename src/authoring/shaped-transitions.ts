import type { Shape, ShapeDefinitions, ShapeParams } from "./shape";

export const quantities = {
    pitch: ["normalG", "pitchRadPerSecond", "pitchRad"],
    yaw: ["lateralG", "yawRadPerSecond", "yawRad"],
    roll: ["rollRadPerSecond", "rollRad"],
    speed: ["accelerationMps2", "speedMps"],
} as const;

type Lane = keyof typeof quantities;
type Prescription<L extends Lane> = { quantity: typeof quantities[L][number]; value: number };
export type LaneValues = { [L in Lane]?: Prescription<L> };
export type ShapedTransition = {
    [L in Lane]: {
        lane: L;
        quantity: Prescription<L>["quantity"];
        start: number;
        end: number;
        to: number;
        shape: { id: string; params: ShapeParams };
    }
}[Lane];

/** Absolute tolerance in the prescribed quantity's units. */
export const ENDPOINT_TOLERANCE = 1e-12;

/** A thrown value's message; never throws, since the value is arbitrary user code's. */
function describe(cause: unknown): string {
    try {
        return String(cause instanceof Error ? cause.message : cause);
    } catch {
        return "unprintable thrown value";
    }
}

/** Evaluate [0, length) at tick centers. Unspecified lanes have no prescription;
 * a transition requires an initial value in its own quantity (handoffs are unsupported).
 * Invalid authoring throws before any physical solve.
 */
export function evaluateLanes(
    length: number,
    transitions: readonly ShapedTransition[],
    definitions: ShapeDefinitions,
    initial: Readonly<LaneValues>,
): LaneValues[] {
    if (!Number.isSafeInteger(length) || length < 1) throw new Error("expected a positive integer tick length");
    for (const { lane } of transitions) {
        if (!Object.hasOwn(quantities, lane)) throw new Error(`unknown lane ${lane}`);
    }
    const samples: LaneValues[] = Array.from({ length }, () => ({}));
    for (const lane of Object.keys(quantities) as Lane[]) {
        const owned = transitions.filter(span => span.lane === lane).sort((a, b) => a.start - b.start);
        const seed = initial[lane];
        if (!seed) {
            if (owned.length) throw new Error(`${lane}: missing initial value`);
            continue;
        }
        const { quantity } = seed;
        if (!(quantities[lane] as readonly string[]).includes(quantity) || !Number.isFinite(seed.value))
            throw new Error(`${lane}: invalid initial prescription`);
        let from = seed.value;
        let tick = 0;
        const emit = (value: number) => Object.assign(samples[tick++], { [lane]: { quantity, value } });
        for (const { start, end, to, shape, quantity: next } of owned) {
            const where = `${lane} [${start}, ${end})`;
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > length)
                throw new Error(`${where}: invalid tick bounds`);
            if (start < tick) throw new Error(`${where}: overlapping transitions`);
            if (next !== quantity) throw new Error(`${where}: unsupported quantity handoff from ${quantity} to ${next}`);
            if (!Number.isFinite(to)) throw new Error(`${where}: non-finite destination`);
            const { id, params } = shape;
            if (!Object.hasOwn(definitions, id)) throw new Error(`${where}: unknown shape ${id}`);
            const fail = (cause: unknown) => new Error(`${where}: shape ${id}: ${describe(cause)}`, { cause });
            let shaped: Shape;
            try { shaped = definitions[id](params); } catch (cause) { throw fail(cause); }
            const sample = (u: number) => {
                try { return shaped(u, from, to); } catch (cause) { throw fail(cause); }
            };
            if (!(Math.abs(sample(0) - from) <= ENDPOINT_TOLERANCE))
                throw new Error(`${where}: shape ${id} violates incoming endpoint`);
            if (!(Math.abs(sample(1) - to) <= ENDPOINT_TOLERANCE))
                throw new Error(`${where}: shape ${id} violates destination endpoint`);
            while (tick < start) emit(from);
            while (tick < end) {
                const value = sample((tick - start + 0.5) / (end - start));
                if (!Number.isFinite(value)) throw new Error(`${where}: shape ${id} is non-finite at tick ${tick}`);
                emit(value);
            }
            from = to;
        }
        while (tick < length) emit(from);
    }
    return samples;
}
