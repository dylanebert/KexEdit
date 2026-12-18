import {
    Camera, Devices, DirectionalLight, GlobalAmbientLight, lookAtRotation, type Plugin, StandardRenderer,
    Transform, type System, type World,
} from "@dylanebert/shallot";
import { Gizmo, GizmoAsset, Orbit, OrbitMode, OrbitPlugin, registerGizmo } from "@dylanebert/shallot/extras";
import { Grid, GridPlugin } from "@dylanebert/shallot-grid";
import { poseAt, type Vec3 } from "./path/path";
import { PathGeometry, pathGizmo } from "./path/view";
import { CAR_EDGE_WIDTH, carStations, carWireframe, DEFAULT_TRAIN_DISPLAY, minimumTrainLength, openingTrainCorners, PresentationPlugin, TrainCar, type TrainDisplay } from "./presentation";
import { TransportObservationPlugin } from "./transport";
import type { DisplayRanges } from "./timeline/lanes";
import { createRideEntity, LaneDisplay, publicationFrame, readRide, replaceRideEntity, type RideFrame } from "./ride";
import type { SolvedRide } from "./authoring/view-wasm";
import { TransportSystem } from "./playback";
import { riderPose, RiderView } from "./rider-view";

export const EditorScene = { create: () => ({ camera: -1, ride: -1, cars: [] as number[], path: -1, grid: -1 }) };
const TrainDisplayConfig = { create: () => ({ display: DEFAULT_TRAIN_DISPLAY }) };
const OpeningOrbit = { create: () => ({ restoreSmoothness: undefined as number | undefined }) };
const FinishOpeningOrbit: System = {
    name: "KexEditFinishOpeningOrbit", group: "draw", update(world) {
        const opening = world.resource(OpeningOrbit);
        if (opening.restoreSmoothness === undefined || world.time.deltaTime === 0) return;
        const { camera } = world.resource(EditorScene);
        const orbit = world.storage(Orbit);
        if (orbit.mode.get(camera) === OrbitMode.Manual) {
            world.resource(RiderView).orbitSmoothness = opening.restoreSmoothness;
            orbit.smoothness.set(camera, 0);
        } else orbit.smoothness.set(camera, opening.restoreSmoothness);
        opening.restoreSmoothness = undefined;
    },
};

export function toggleRiderView(world: World): boolean {
    const { camera, ride } = world.resource(EditorScene);
    if (ride === -1) return false;
    const view = world.resource(RiderView);
    view.active = !view.active;
    // Disable input immediately, including deltas queued before the next simulation step.
    const orbit = world.storage(Orbit);
    if (orbit.mode.get(camera) !== OrbitMode.Manual) {
        orbit.mode.set(camera, OrbitMode.Manual);
        // Freeze the displayed orbit, not just its target. An opening snap still runs once.
        if (world.resource(OpeningOrbit).restoreSmoothness === undefined) {
            view.orbitSmoothness = orbit.smoothness.get(camera);
            orbit.smoothness.set(camera, 0);
        }
    }
    return true;
}

const RiderCamera: System = {
    name: "KexEditRiderCamera", group: "simulation", after: [...OrbitPlugin.systems!, TransportSystem],
    update(world) {
        const { camera, ride } = world.resource(EditorScene);
        const view = world.resource(RiderView);
        if (view.active) {
            const { trajectory, transport } = readRide(world, ride);
            const { position, rotation } = riderPose(trajectory, transport.playhead);
            const transform = world.storage(Transform);
            transform.translation.set(camera, ...position);
            transform.rotation.set(camera, ...rotation);
        } else {
            const orbit = world.storage(Orbit);
            if (orbit.mode.get(camera) !== OrbitMode.Manual) return;
            const { pointer, touch, keys } = world.resource(Devices);
            // Orbit has already restored its transform without consuming input. Rearm only
            // after held gestures end; the draw reset discards this frame's deltas.
            if (!pointer.left && !pointer.middle && !pointer.right && !touch.count &&
                !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].some(key => keys.held.has(key))) {
                if (view.orbitSmoothness !== undefined) {
                    orbit.smoothness.set(camera, view.orbitSmoothness);
                    view.orbitSmoothness = undefined;
                }
                orbit.mode.set(camera, OrbitMode.Free);
            }
        }
    },
};

function gizmo(world: World, asset: GizmoAsset): number {
    const eid = world.create();
    world.add(eid, Gizmo, { handle: registerGizmo(world, asset), width: 2 });
    world.add(eid, Transform);
    return eid;
}

function mountRide(world: World, frame: RideFrame): void {
    const scene = world.resource(EditorScene);
    scene.ride = createRideEntity(world, frame);
    const ride = frame.pathSource;
    const published = ride?.path();
    const asset = published ? pathGizmo(published.path) : new GizmoAsset();
    scene.path = gizmo(world, asset);
    world.resource(PathGeometry).set(scene.ride, { asset, ride, generation: published?.generation ?? 0 });
    scene.grid = world.create();
    world.add(scene.grid, Grid);
    const display = world.resource(TrainDisplayConfig).display;
    const minimumLength = minimumTrainLength(display);
    scene.cars = carStations(display).map((station, i) => {
        const car = display.cars[i];
        const eid = world.create();
        world.add(eid, Transform);
        const [x, y, z] = car.offset;
        world.add(eid, TrainCar, { ride: scene.ride, station, wheelbase: car.wheelbase, x, y, z, minimumLength });
        world.add(eid, Gizmo, { handle: registerGizmo(world, carWireframe(car)), width: CAR_EDGE_WIDTH, opacity: 0 });
        return eid;
    });
}

/** Project a solved frame into the existing scene; presentation updates on the next step. */
export function projectRideFrame(world: World, frame: RideFrame) {
    const scene = world.resource(EditorScene);
    if (scene.ride === -1) {
        mountRide(world, frame);
        frameRide(world);
    } else replaceRideEntity(world, scene.ride, frame);
}

/** Solve saved text and transfer the publication to the scene. */
export function openSceneRide(world: World, read: (text: string) => SolvedRide, text: string) {
    const publication = read(text);
    try {
        projectRideFrame(world, publicationFrame(publication));
    } catch (error) {
        publication.dispose();
        throw error;
    }
    return publication.version;
}
export type ProjectRide = (read: (text: string) => SolvedRide, text: string) => number;

// Frame the solved prefix and the visible train once, without disturbing the orbit on live edits.
function frameRide(world: World) {
    const scene = world.resource(EditorScene);
    const { camera } = scene;
    const { pathSource: ride, trajectory } = readRide(world, scene.ride);
    if (!ride) return;
    const { path } = ride.path();
    if (!path.header.count) return;
    const min = [...poseAt(path, 0).position], max = [...min];
    function include(point: Vec3) {
        for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], point[axis]);
            max[axis] = Math.max(max[axis], point[axis]);
        }
    }
    for (let i = 1; i < path.header.count; i++) include(poseAt(path, i).position);
    for (const point of openingTrainCorners(world, ride, trajectory, world.resource(TrainDisplayConfig).display)) include(point);
    const center = min.map((lo, axis) => (lo + max[axis]) / 2);
    const radius = Math.hypot(...max.map((hi, axis) => hi - center[axis]));
    const halfFov = world.storage(Camera).fov.get(camera) * Math.PI / 360;
    const orbit = world.storage(Orbit);
    orbit.pan.x.set(camera, center[0]);
    orbit.pan.y.set(camera, center[1]);
    orbit.pan.z.set(camera, center[2]);
    orbit.distance.set(camera, Math.max(6, (radius + 1) / Math.sin(halfFov)));
    // Open from the side so the drop and its frame ticks do not bunch up in depth.
    orbit.yaw.set(camera, 1.2);
    orbit.pitch.set(camera, 0.35);
    // Snap an already-running orbit to the opening pose, then resume interactive damping.
    world.resource(OpeningOrbit).restoreSmoothness = orbit.smoothness.get(camera);
    orbit.smoothness.set(camera, 1);
}

/** Bind the newest startup document before the first simulation and draw, after renderer warmup. */
export function liveRideStartup<T>(initial: () => T | undefined, latest: () => T,
    bind: (apply: (document: T) => void) => void, active: () => boolean,
    fail: (error: unknown) => void, project: (world: World, document: T) => void): System {
    let started = false;
    return {
        name: "KexEditLiveStartup", group: "setup", update(world) {
            if (started || !active()) return;
            started = true;
            const apply = (document: T) => {
                if (active()) return project(world, document);
            };
            try {
                const current = latest();
                if (current !== initial()) apply(current);
                bind(apply);
            } catch (error) { fail(error); }
        },
    };
}

/** Compose the retained editor scene. Train dimensions are presentation only, never saved. */
export function editorWorld(initialRide?: () => RideFrame, ranges: DisplayRanges = {},
    train: TrainDisplay = DEFAULT_TRAIN_DISPLAY): Plugin {
    return {
        name: "KexEditView", dependencies: [PresentationPlugin, TransportObservationPlugin, OrbitPlugin, GridPlugin],
        systems: [RiderCamera, FinishOpeningOrbit],
        initialize(world) {
            world.resource(LaneDisplay).ranges = ranges;
            world.resource(TrainDisplayConfig).display = train;
            const scene = world.resource(EditorScene);
            const ambient = world.resource(GlobalAmbientLight);
            ambient.color = 0xd8e4ff;
            ambient.brightness = 380;
            const sun = world.create();
            world.add(sun, Transform, { rotation: lookAtRotation(0, 0, 0, 1, -2, -0.35) });
            world.add(sun, DirectionalLight, { color: 0xffe8cc, illuminance: 6000 });
            world.storage(DirectionalLight).shadowMapsEnabled.set(sun, 1);
            if (initialRide) mountRide(world, initialRide());
            scene.camera = world.create();
            world.add(scene.camera, Camera, { clearColor: 0x171a1b, far: 10000 });
            world.add(scene.camera, StandardRenderer);
            world.add(scene.camera, Transform);
            world.add(scene.camera, Orbit, { distance: 6, yaw: 0.6, pitch: 0.35 });
        },
    };
}
