import { applyRotationVector } from "./integrator";
import { norm2 } from "./norm";
import { feltForces, TICK_FLOATS, TICK_LANES, tickAt, type FeltForces, type Trajectory } from "./trajectory";

export type MotionObservation = Readonly<FeltForces & { rollRadPerSecond: number; speedMps: number }>;
export type ReadObservation = (tick: number) => MotionObservation | null;

/**
 * Read at integer solved ticks. Offset is signed meters from the reference car, positive ahead,
 * not a time shift. Nonzero offsets require nonnegative speed and strictly increasing sampled
 * distance over the solved prefix. A displaced station at zero speed has no recoverable spatial rate.
 * Null also covers unsolved ticks, immediate refusal, and stations outside the solved prefix.
 */
export function observeTrajectory(trajectory: Trajectory, offsetMeters = 0): ReadObservation {
    if (!Number.isFinite(offsetMeters)) throw new Error("offset: expected finite meters");
    const { endTick, endReason, constants } = trajectory.header;
    const distance = (i: number) => trajectory.ticks[i * TICK_FLOATS + TICK_LANES.distance];
    if (offsetMeters !== 0 && endTick > 0) {
        for (let i = 0; i <= endTick; i++) {
            if (!(trajectory.ticks[i * TICK_FLOATS + TICK_LANES.speed] >= 0) ||
                (i > 0 && !(distance(i) > distance(i - 1)))) {
                throw new Error("nonzero offset requires a forward traversal (nonnegative speed and strictly increasing distance)");
            }
        }
    }
    return (tick) => {
        if (!Number.isInteger(tick) || tick < 0 || tick > endTick || (endTick === 0 && endReason !== "complete")) {
            return null;
        }
        const current = tickAt(trajectory, tick);
        let state = current;
        if (offsetMeters !== 0) {
            const station = current.distance + offsetMeters;
            if (endTick === 0 || station < distance(0) || station > distance(endTick)) return null;
            // Tick hi carries the held input of the interval ending there, including at its endpoint.
            let lo = 0, hi = endTick;
            while (lo < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (distance(mid) < station) lo = mid + 1;
                else hi = mid;
            }
            const end = tickAt(trajectory, hi);
            let { rotation } = end;
            let stationSpeed = end.speed;
            if (end.distance !== station) {
                const start = tickAt(trajectory, hi - 1);
                const f = (station - start.distance) / (end.distance - start.distance);
                // Constant longitudinal acceleration makes squared speed linear in distance.
                stationSpeed = norm2(Math.sqrt(1 - f) * start.speed, Math.sqrt(f) * end.speed);
                const timeFraction = f * (start.speed + end.speed) / (start.speed + stationSpeed);
                const dt = timeFraction / trajectory.header.rate;
                const [pitch, yaw, roll] = end.omega;
                rotation = applyRotationVector(start.rotation, [pitch * dt, yaw * dt, -roll * dt]);
            }
            if (stationSpeed === 0) return null;
            // Convert body rate to radians per meter at the station, then apply today's speed.
            const [pitch, yaw, roll] = end.omega;
            const ratio = current.speed / stationSpeed;
            state = { ...current, rotation, omega: [pitch * ratio, yaw * ratio, roll * ratio] };
        }
        return { ...feltForces(state, constants), rollRadPerSecond: state.omega[2], speedMps: current.speed };
    };
}
