import {
    AlphaMode, Camera, DirectionalLight, GlobalAmbientLight, lookAtRotation,
    Materials, MeshInstance, MeshMaterial, type Plugin, StandardMaterial, StandardRenderer,
    Transform, type System, type World,
} from "@dylanebert/shallot";
import { Gizmo, GizmoAsset, Orbit, OrbitPlugin, registerGizmo } from "@dylanebert/shallot/extras";
import { Grid, GridPlugin } from "@dylanebert/shallot-grid";
import { poseAt } from "./path/path";
import { PathGeometry, pathGizmo } from "./path/view";
import { PresentationPlugin, TrainAppearance } from "./presentation";
import { TransportObservationPlugin } from "./transport";
import { createRideEntity, readRide, replaceRideEntity, Train } from "./ride";
import { type RideDocument, type SavedRideDocument, resolveRide } from "./authoring/document";
import type { RideSource } from "./trajectory/ride";

export const EditorScene = { create: () => ({ camera: -1, ride: -1, train: -1, path: -1, grid: -1 }) };
const OpeningOrbit = { create: () => ({ restoreSmoothness: undefined as number | undefined }) };
const FinishOpeningOrbit: System = {
    name: "KexEditFinishOpeningOrbit", group: "draw", update(world) {
        const opening = world.resource(OpeningOrbit);
        if (opening.restoreSmoothness === undefined || world.time.deltaTime === 0) return;
        const { camera } = world.resource(EditorScene);
        world.storage(Orbit).smoothness.set(camera, opening.restoreSmoothness);
        opening.restoreSmoothness = undefined;
    },
};

function gizmo(world: World, asset: GizmoAsset): number {
    const eid = world.create();
    world.add(eid, Gizmo, { handle: registerGizmo(world, asset), width: 2 });
    world.add(eid, Transform);
    return eid;
}

function mountRide(world: World, source: RideSource): void {
    const scene = world.resource(EditorScene);
    scene.ride = createRideEntity(world, source);
    const ride = readRide(world, scene.ride).ride;
    const published = ride?.path();
    const asset = published ? pathGizmo(published.path) : new GizmoAsset();
    scene.path = gizmo(world, asset);
    world.resource(PathGeometry).set(scene.ride, { asset, ride, generation: published?.generation ?? 0 });
    scene.grid = world.create();
    world.add(scene.grid, Grid);
    const materials = world.resource(Materials);
    const appearance = world.resource(TrainAppearance);
    appearance.normal = materials.add(StandardMaterial({ baseColor: [0.72, 0.4, 0.05, 1], perceptualRoughness: 0.38 }));
    appearance.held = materials.add(StandardMaterial({ baseColor: [0.72, 0.4, 0.05, 0.34], perceptualRoughness: 0.38 }), { alphaMode: AlphaMode.Blend });
    scene.train = world.create();
    world.add(scene.train, Train, { ride: scene.ride, offset: 0 });
    world.add(scene.train, Transform, { scale: [0.6, 0.4, 1.6] });
    world.add(scene.train, MeshInstance);
    world.add(scene.train, MeshMaterial, appearance.normal);
}

/** Project a validated saved document into the existing scene; presentation updates on the next step. */
export function projectRideDocument(world: World, document: SavedRideDocument) {
    const source = resolveRide(document);
    const scene = world.resource(EditorScene);
    if (scene.ride === -1) {
        mountRide(world, source);
        frameRide(world);
    } else replaceRideEntity(world, scene.ride, source);
    return source.laneSamples;
}

// Frame the solved prefix once when opening a ride, without disturbing the orbit on live edits.
function frameRide(world: World) {
    const { camera, ride } = world.resource(EditorScene);
    const path = readRide(world, ride).ride?.path().path;
    if (!path?.header.count) return;
    const min = [...poseAt(path, 0).position], max = [...min];
    for (let i = 1; i < path.header.count; i++) {
        const point = poseAt(path, i).position;
        for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], point[axis]);
            max[axis] = Math.max(max[axis], point[axis]);
        }
    }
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
export function liveRideStartup(initial: () => RideDocument | undefined, latest: () => RideDocument,
    bind: (apply: (document: SavedRideDocument) => ReturnType<typeof projectRideDocument>) => void, active: () => boolean,
    fail: (error: unknown) => void): System {
    let started = false;
    return {
        name: "KexEditLiveStartup", group: "setup", update(world) {
            if (started || !active()) return;
            started = true;
            const apply = (document: SavedRideDocument) => {
                if (active()) return projectRideDocument(world, document);
            };
            try {
                const current = latest();
                if (current !== initial()) apply(current);
                bind(apply);
            } catch (error) { fail(error); }
        },
    };
}

/** The retained editor scene: integrated motion, frame ticks, a box train and an orbit camera. */
export function editorWorld(initialRide?: () => RideSource): Plugin {
    return {
        name: "KexEditView", dependencies: [PresentationPlugin, TransportObservationPlugin, OrbitPlugin, GridPlugin],
        systems: [FinishOpeningOrbit],
        initialize(world) {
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
