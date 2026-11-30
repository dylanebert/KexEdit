import type { ShapeIntent } from "../trajectory/policies";
import { type ConstantSpan, type ConstantSpanSource, solveConstantSpan } from "./constant-span";

interface ForceParameters {
    readonly normalG: number;
    readonly lateralG: number;
    readonly rollRadPerSecond: number;
}

/** Constant felt force at the COM along local +Y and +X, and roll rate about local -Z. */
export const forces = {
    id: "forces",
    owns: ["pitch", "yaw", "roll"],
    resolve(parameters: ForceParameters): Extract<ShapeIntent, { kind: "forces" }> {
        const { normalG: normal, lateralG: lateral, rollRadPerSecond: roll } = parameters;
        if (![normal, lateral, roll].every(Number.isFinite))
            throw new Error("forces parameters: expected finite forces and roll rate");
        return { kind: "forces", normal, lateral, roll };
    },
} as const;

export type ForceSpan = ConstantSpan<typeof forces.id, ForceParameters>;

/** Evaluate one constant force span with the coupled force policy and separate energy prescription. */
export function solveForces(span: ForceSpan, source: ConstantSpanSource) {
    return solveConstantSpan(forces, span, source);
}
