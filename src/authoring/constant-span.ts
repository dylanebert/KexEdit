import type { EnergyIntent, ShapeIntent } from "../trajectory/policies";
import { evaluateRide, type RideSource } from "../trajectory/ride";

/** A constant shape over the input ticks [0, end); energy is prescribed separately. */
export interface ConstantSpan<Id extends string, Parameters> {
    readonly definition: Id;
    readonly start: 0;
    readonly end: number;
    readonly parameters: Parameters;
}

export type ConstantSpanSource = Omit<RideSource, "length" | "intents"> & { energy: EnergyIntent };

export function resolveConstantSpan<Id extends string, Parameters>(
    definition: { id: Id; resolve(parameters: Parameters): ShapeIntent },
    span: ConstantSpan<Id, Parameters>,
    source: ConstantSpanSource,
): RideSource {
    const { id, resolve } = definition;
    const { start, end, parameters } = span;
    if (span.definition !== id) throw new Error(`${id} span: unsupported definition`);
    if (start !== 0 || !Number.isSafeInteger(end) || end <= start)
        throw new Error(`${id} span: expected [0, end) with a positive integer end tick`);
    const { energy, ...motion } = source;
    const shape = resolve(parameters);
    return { ...motion, length: end, intents: Array.from({ length: end }, () => ({ shape, energy })) };
}

export function solveConstantSpan<Id extends string, Parameters>(
    definition: { id: Id; resolve(parameters: Parameters): ShapeIntent },
    span: ConstantSpan<Id, Parameters>,
    source: ConstantSpanSource,
) {
    return evaluateRide(resolveConstantSpan(definition, span, source));
}
