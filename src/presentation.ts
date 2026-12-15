import { component, entity, f32, type Plugin, type System, Transform, TransformPlugin, type World } from "@dylanebert/shallot";
import { drawLine, Gizmo, GizmoAsset } from "@dylanebert/shallot/extras";
import { MotionPlugin, TransportSystem } from "./playback";
import { readRide, RideExecutions } from "./ride";
import { PathPlugin } from "./path/view";
import { RiderView } from "./rider-view";
import { pathOffsetPose } from "./path/placement";
import { type Path, rotate, type Vec3 } from "./path/path";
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

function carCorners({ width, height, length }: CarDisplay): Vec3[] {
    return Array.from({ length: 8 }, (_, i) => [
        (i & 1 ? 1 : -1) * width / 2,
        (i & 2 ? 1 : -1) * height / 2,
        (i & 4 ? 1 : -1) * length / 2,
    ]);
}

export function carWireframe(car: CarDisplay): GizmoAsset {
    const asset = new GizmoAsset();
    const corners = carCorners(car);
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
    const direction = new Int8Array(header.count);
    for (let i = 1; i < stations.length; i++) {
        const lane = i * TICK_FLOATS + TICK_LANES.distance;
        const travel = ticks[lane] - ticks[lane - TICK_FLOATS];
        stations[i] = stations[i - 1] + Math.abs(travel);
        direction[i - 1] = Math.sign(travel);
        if (travel !== 0) direction[header.count - 1] = direction[i - 1];
    }
    // Use departing travel through a stop, or the last arrival for a terminal hold.
    direction[header.count - 1] ||= 1;
    for (let i = header.count - 2; i >= 0; i--) direction[i] ||= direction[i + 1];
    return { carStation: (tick: number, offset: number) => stations[tick] + direction[tick] * offset,
        directions: [direction[0], direction[header.count - 1]] as const };
}

export function minimumTrainLength(display: TrainDisplay): number {
    return Math.fround(Math.max(0, ...display.cars.map(car => car.wheelbase)));
}

// Hide the whole train if the prefix cannot span even the largest car's wheelbase.
function trainVisible(path: Path, minimumLength: number): boolean {
    return path.header.count >= 2 && path.header.length >= minimumLength;
}

function carPath(world: World, ride: Ride, trajectory: Trajectory) {
    const paths = world.resource(CarPaths);
    let cached = paths.get(ride);
    if (cached?.generation !== ride.generation()) {
        cached = { ...ride.path(), ...stationsAtTicks(trajectory) };
        paths.set(ride, cached);
    }
    return cached;
}

/** World-space corners of the visible train at the opening (tick-zero) pose. */
export function openingTrainCorners(world: World, ride: Ride, trajectory: Trajectory, display: TrainDisplay): Vec3[] {
    if (!display.cars.length) return [];
    const { path, carStation, directions } = carPath(world, ride, trajectory);
    if (!trainVisible(path, minimumTrainLength(display))) return [];
    return carStations(display).flatMap((station, i) => {
        const car = display.cars[i];
        const { position, rotation } = pathOffsetPose(path, carStation(0, station), car.wheelbase, car.offset, directions);
        return carCorners(car).map(corner => {
            const [x, y, z] = rotate(rotation, corner);
            return [position[0] + x, position[1] + y, position[2] + z] as const;
        });
    });
}

/** Draw around the discrete playhead, holding the last solved station on refusal. */
export const TrainDisplaySystem: System = {
    name: "KexEditTrainDisplay", group: "simulation", after: [TransportSystem],
    update(world) {
        const cars = world.storage(TrainCar), transforms = world.storage(Transform), gizmos = world.storage(Gizmo);
        const rider = world.resource(RiderView).active;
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
            const { path, carStation, directions } = carPath(world, ride, trajectory);
            const { position, rotation } = pathOffsetPose(path, carStation(tick, cars.station.get(eid)),
                cars.wheelbase.get(eid), [cars.x.get(eid), cars.y.get(eid), cars.z.get(eid)], directions);
            transforms.translation.set(eid, ...position);
            transforms.rotation.set(eid, ...rotation);
            const held = endReason !== "complete" && transport.playhead > endTick;
            gizmos.opacity.set(eid, !rider && trainVisible(path, cars.minimumLength.get(eid))
                ? held ? HELD_CAR_OPACITY : 1 : 0);
        }
    },
};

export const PresentationPlugin: Plugin = {
    name: "KexEditPresentation", dependencies: [MotionPlugin, PathPlugin, TransformPlugin],
    components: [TrainCar], systems: [TrainDisplaySystem],
};
