import type { EnergyIntent, Intent } from "../trajectory/policies";
import type { LaneValues } from "./shaped-transitions";

/** Dispatch a tick's prescriptions to the existing state-dependent force policy.
 * Ride-wide energy supplies longitudinal control; a competing Speed prescription is unsupported.
 */
export function resolveLaneIntent(tick: number, lanes: Readonly<LaneValues>, energy: EnergyIntent): Intent {
    const { pitch, yaw, roll, speed } = lanes;
    if (pitch?.quantity !== "normalG" || yaw?.quantity !== "lateralG" || roll?.quantity !== "rollRadPerSecond" || speed) {
        throw new Error(`tick ${tick}: unsupported lane combination (${[
            pitch?.quantity, yaw?.quantity, roll?.quantity, speed?.quantity,
        ].map(quantity => quantity ?? "none").join(", ")})`);
    }
    return { shape: { kind: "forces", normal: pitch.value, lateral: yaw.value, roll: roll.value }, energy };
}
