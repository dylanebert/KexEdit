import type { ShapeIntent } from "../trajectory/policies";
import { type ConstantSpan, type ConstantSpanSource, solveConstantSpan } from "./constant-span";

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

export type BodyRateSpan = ConstantSpan<typeof bodyRates.id, BodyRateParameters>;

/** Evaluate one constant body-rate span with an existing energy prescription. */
export function solveBodyRates(span: BodyRateSpan, source: ConstantSpanSource) {
    return solveConstantSpan(bodyRates, span, source);
}
