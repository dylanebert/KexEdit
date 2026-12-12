import { component, entity, f32, type Plugin, type System, Transform, TransformPlugin } from "@dylanebert/shallot";
import { drawLine, Gizmo, GizmoAsset } from "@dylanebert/shallot/extras";
import { MotionPlugin, TransportSystem } from "./playback";
import { readRide, RideExecutions } from "./ride";
import { PathPlugin } from "./path/view";
import { pathOffsetPose } from "./path/placement";
import type { Vec3 } from "./path/path";
import type { Ride } from "./trajectory/execution";
import { tickAt, TICK_FLOATS, TICK_LANES, type Trajectory } from "./trajectory/trajectory";

/** Editor-only car dimensions and asset origin relative to the blended heartline frame, in metres. */
export interface CarDisplay {
    length: number;
    width: number;
    height: number;
    wheelbase: number;
    offset: Vec3;
}

export interface TrainDisplay {
    /** Ordered nose to tail. */
    cars: readonly CarDisplay[];
    /** Empty longitudinal space between adjacent bodies, in metres. */
    gap: number;
}

// Two-row Intamin-like estimates, not measured Taiga geometry or a center of mass.
export const DEFAULT_TRAIN_DISPLAY: TrainDisplay = {
    cars: Array.from({ length: 4 }, () => ({ length: 2.2, width: 1.5, height: 1.35, wheelbase: 1.8, offset: [0, -0.5, 0] })),
    gap: 0.25,
};

/** Car center distances from the midpoint of the train's longitudinal extent. */
export function carStations({ cars, gap }: TrainDisplay): number[] {
    let nose = (cars.reduce((sum, car) => sum + car.length, 0) + (cars.length - 1) * gap) / 2;
    return cars.map(({ length }) => {
        const station = nose - length / 2;
        nose -= length + gap;
        return station;
    });
}

export function carWireframe({ width, height, length }: CarDisplay): GizmoAsset {
    const asset = new GizmoAsset();
    const half = [width / 2, height / 2, length / 2];
    const corners = Array.from({ length: 8 }, (_, i) => half.map((h, axis) => i & (1 << axis) ? h : -h));
    for (let i = 0; i < corners.length; i++) {
        for (const bit of [1, 2, 4]) {
            if (!(i & bit)) drawLine(asset, corners[i], corners[i | bit], 0xffd486);
        }
    }
    return asset;
}

export const TrainCar = component("KexEditTrainCar", {
    ride: entity, station: f32, wheelbase: f32, x: f32, y: f32, z: f32, minimumLength: f32,
});
export const CAR_EDGE_WIDTH = 2.5;
export const HELD_CAR_OPACITY = 0.38;

// Match the published path's unsigned arclength, including reversals and a nonzero initial distance.
const CarPaths = { create: () => new WeakMap<Ride, ReturnType<Ride["path"]> & ReturnType<typeof stationsAtTicks>>() };
function stationsAtTicks({ ticks, header }: Trajectory) {
    const stations = new Float64Array(header.count);
    let first = 0, last = 0;
    for (let i = 1; i < stations.length; i++) {
        const lane = i * TICK_FLOATS + TICK_LANES.distance;
        const travel = ticks[lane] - ticks[lane - TICK_FLOATS];
        stations[i] = stations[i - 1] + Math.abs(travel);
        if (travel !== 0) {
            last = Math.sign(travel);
            if (first === 0) first = last;
        }
    }
    return { stations, directions: [first || 1, last || 1] as const };
}

/** Draw around the discrete playhead, holding the last solved station on refusal. */
export const TrainDisplaySystem: System = {
    name: "KexEditTrainDisplay", group: "simulation", after: [TransportSystem],
    update(world) {
        const cars = world.storage(TrainCar), transforms = world.storage(Transform), gizmos = world.storage(Gizmo);
        const paths = world.resource(CarPaths);
        for (const eid of world.query([TrainCar, Transform, Gizmo])) {
            const rideEid = cars.ride.get(eid);
            if (!world.exists(rideEid) || !world.resource(RideExecutions).has(rideEid)) {
                gizmos.opacity.set(eid, 0);
                continue;
            }
            const { ride, trajectory, transport } = readRide(world, rideEid);
            const { endTick, endReason } = trajectory.header;
            const tick = Math.max(0, Math.min(Math.floor(transport.playhead), endTick));
            if (!ride) {
                // An initial refusal has a tick pose but no path to display.
                const { position, rotation } = tickAt(trajectory, tick);
                transforms.translation.set(eid, ...position);
                transforms.rotation.set(eid, ...rotation);
                gizmos.opacity.set(eid, 0);
                continue;
            }
            let cached = paths.get(ride);
            if (cached?.generation !== ride.generation()) {
                cached = { ...ride.path(), ...stationsAtTicks(trajectory) };
                paths.set(ride, cached);
            }
            const { path, stations, directions } = cached;
            const { position, rotation } = pathOffsetPose(path, stations[tick] + cars.station.get(eid),
                cars.wheelbase.get(eid), [cars.x.get(eid), cars.y.get(eid), cars.z.get(eid)], directions);
            transforms.translation.set(eid, ...position);
            transforms.rotation.set(eid, ...rotation);
            const held = endReason !== "complete" && transport.playhead > endTick;
            // Hide the whole train if the prefix cannot span even the largest car's wheelbase.
            gizmos.opacity.set(eid, path.header.length < cars.minimumLength.get(eid) || path.header.count < 2
                ? 0 : held ? HELD_CAR_OPACITY : 1);
        }
    },
};

export const PresentationPlugin: Plugin = {
    name: "KexEditPresentation", dependencies: [MotionPlugin, PathPlugin, TransformPlugin],
    components: [TrainCar], systems: [TrainDisplaySystem],
};
