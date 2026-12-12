import type { Intent } from "../trajectory/policies";
import type { LaneValues } from "./shaped-transitions";

export const laneNames = ["pitch", "yaw", "roll", "speed"] as const;
export type Lane = typeof laneNames[number];

export const sampledQuantities = {
    pitch: ["normalG", "pitchRadPerSecond", "pitchRadPerMeter"],
    yaw: ["lateralG", "yawRadPerSecond", "yawRadPerMeter"],
    roll: ["rollRadPerSecond", "rollRadPerMeter"],
    speed: ["speedMps", "free"],
} as const;

type Quantity<L extends Lane> = typeof sampledQuantities[L][number];
type Bounds = { start: number; end: number };
type NumericRegion<L extends Lane> = Bounds & (
    L extends "speed"
        ? { quantity: "speedMps"; accelerationLimit: number | readonly number[] }
        : { quantity: Quantity<L> }
);

type SampledRegion<L extends Lane> = NumericRegion<L> & { values: readonly number[] };
type FreeRegion = Bounds & { quantity: "free" };
export type SampledLanes = { [L in Lane]: readonly (SampledRegion<L> | (L extends "speed" ? FreeRegion : never))[] };

export type Region<L extends Lane = Lane> =
    | (NumericRegion<L> & ({ value: number } | { values: readonly number[]; transition?: true }))
    | (L extends "speed" ? FreeRegion : never);
export type PrescriptionLanes = { [L in Lane]: readonly Region<L>[] };

export function valueAt(region: Exclude<Region, FreeRegion>, tick: number): number {
    return "value" in region ? region.value : region.values[tick - region.start];
}

export function accelerationLimitAt(region: Pick<NumericRegion<"speed">, "start" | "accelerationLimit">, tick: number): number {
    const limit = region.accelerationLimit;
    return typeof limit === "number" ? limit : limit[tick - region.start];
}

/** Jointly dispatch complete lane coverage, without consulting solved motion. */
export function resolvePrescriptions(length: number, lanes: PrescriptionLanes): Intent[] {
    const indices = [0, 0, 0, 0];
    function at<L extends Lane>(lane: L, i: number, tick: number): Region<L> {
        const regions = lanes[lane];
        if (regions[indices[i]]?.end === tick) indices[i]++;
        const region = regions[indices[i]];
        if (!region || tick < region.start || tick >= region.end) throw new Error(`tick ${tick}: missing ${lane} prescription`);
        return region;
    }
    return Array.from({ length }, (_, tick): Intent => {
        const pitch = at("pitch", 0, tick), yaw = at("yaw", 1, tick), roll = at("roll", 2, tick), speed = at("speed", 3, tick);
        const x = valueAt(pitch, tick), y = valueAt(yaw, tick), z = valueAt(roll, tick);
        const shape = pitch.quantity === "normalG" && yaw.quantity === "lateralG" && roll.quantity === "rollRadPerSecond"
            ? { kind: "forces", normal: x, lateral: y, roll: z } as const
            : pitch.quantity === "pitchRadPerSecond" && yaw.quantity === "yawRadPerSecond" && roll.quantity === "rollRadPerSecond"
                ? { kind: "rates", omega: [x, y, z] } as const
                : pitch.quantity === "pitchRadPerMeter" && yaw.quantity === "yawRadPerMeter" && roll.quantity === "rollRadPerMeter"
                    ? { kind: "geometry", radiansPerMeter: [x, y, z] } as const
                    : undefined;
        if (!shape) throw new Error(`tick ${tick}: unsupported lane combination (${pitch.quantity}, ${yaw.quantity}, ${roll.quantity})`);
        if (speed.quantity === "free") return { shape, energy: { kind: "free" } };
        return { shape, energy: { kind: "driven", target: valueAt(speed, tick),
            accel: accelerationLimitAt(speed, tick) } };
    });
}

/** Keep v5's shaped-lane dispatch restricted to its original qualified quantities. */
export function checkShapedLanes(tick: number, { pitch, yaw, roll, speed }: Readonly<LaneValues>): void {
    if (pitch?.quantity !== "normalG" || yaw?.quantity !== "lateralG" || roll?.quantity !== "rollRadPerSecond" || speed) {
        throw new Error(`tick ${tick}: unsupported lane combination (${[
            pitch?.quantity, yaw?.quantity, roll?.quantity, speed?.quantity,
        ].map(quantity => quantity ?? "none").join(", ")})`);
    }
}
