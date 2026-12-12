import type { EnergyIntent, Intent } from "../trajectory/policies";
import { checkShapedLanes } from "./prescriptions";
import type { LaneValues } from "./shaped-transitions";

/** Dispatch a tick's prescriptions to the existing state-dependent force policy.
 * Ride-wide energy supplies longitudinal control; a competing Speed prescription is unsupported.
 */
export function resolveLaneIntent(tick: number, lanes: Readonly<LaneValues>, energy: EnergyIntent): Intent {
    checkShapedLanes(tick, lanes);
    return { shape: { kind: "forces", normal: lanes.pitch!.value, lateral: lanes.yaw!.value, roll: lanes.roll!.value }, energy };
}
