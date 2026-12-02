import type { ShapeIntent } from "../trajectory/policies";

export interface GeometryParameters {
    readonly pitchRadPerMeter: number;
    readonly yawRadPerMeter: number;
    readonly rollRadPerMeter: number;
}

/** Constant angular components per meter about local +X, +Y and -Z, at driven forward cruise. */
export const geometry = {
    id: "geometry",
    owns: ["pitch", "yaw", "roll"],
    resolve(parameters: GeometryParameters): Extract<ShapeIntent, { kind: "geometry" }> {
        const { pitchRadPerMeter, yawRadPerMeter, rollRadPerMeter } = parameters;
        const radiansPerMeter = [pitchRadPerMeter, yawRadPerMeter, rollRadPerMeter] as const;
        if (!radiansPerMeter.every(Number.isFinite)) throw new Error("geometry parameters: expected finite components");
        return { kind: "geometry", radiansPerMeter };
    },
} as const;
