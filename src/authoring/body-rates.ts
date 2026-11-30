import type { EnergyIntent, ShapeIntent } from "../trajectory/policies";
import { evaluateRide, type RideSource } from "../trajectory/ride";

interface BodyRateParameters {
    readonly pitchRadPerSecond: number;
    readonly yawRadPerSecond: number;
    readonly rollRadPerSecond: number;
}

/** Constant angular rates about the train's local +X, +Y and -Z axes, respectively. */
export const bodyRates = {
    id: "body-rates",
    owns: ["pitch", "yaw", "roll"],
    resolve(parameters: BodyRateParameters): Extract<ShapeIntent, { kind: "rates" }> {
        const { pitchRadPerSecond, yawRadPerSecond, rollRadPerSecond } = parameters;
        const omega = [pitchRadPerSecond, yawRadPerSecond, rollRadPerSecond] as const;
        if (!omega.every(Number.isFinite)) throw new Error("body-rates parameters: expected finite rates");
        return { kind: "rates", omega };
    },
} as const;

/** The single-span headless case owns input ticks [0, end); energy is prescribed separately. */
export interface BodyRateSpan {
    readonly definition: typeof bodyRates.id;
    readonly start: 0;
    readonly end: number;
    readonly parameters: BodyRateParameters;
}

/** Evaluate one constant body-rate span with an existing energy prescription. */
export function solveBodyRates(
    span: BodyRateSpan,
    source: Omit<RideSource, "length" | "intents"> & { energy: EnergyIntent },
) {
    const { definition, start, end, parameters } = span;
    if (definition !== bodyRates.id) throw new Error("body-rates span: unsupported definition");
    if (start !== 0 || !Number.isSafeInteger(end) || end <= start)
        throw new Error("body-rates span: expected [0, end) with a positive integer end tick");
    const { energy, ...motion } = source;
    const shape = bodyRates.resolve(parameters);
    return evaluateRide({ ...motion, length: end, intents: Array.from({ length: end }, () => ({ shape, energy })) });
}
