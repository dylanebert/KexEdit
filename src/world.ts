import {
    AlphaMode, Camera, DirectionalLight, GlobalAmbientLight, lookAtRotation,
    Materials, MeshInstance, MeshMaterial, type Plugin, StandardMaterial, StandardRenderer,
    Transform, type System, type World,
} from "@dylanebert/shallot";
import { Gizmo, GizmoAsset, Orbit, OrbitPlugin, registerGizmo } from "@dylanebert/shallot/extras";
import { Grid, GridPlugin } from "@dylanebert/shallot-grid";
import { PathGeometry, pathGizmo } from "./path/view";
import { PresentationPlugin, TrainAppearance } from "./presentation";
import { TransportObservationPlugin } from "./transport";
import { createRideEntity, readRide, replaceRideEntity, Train } from "./ride";
import { type RideDocument, type SavedRideDocument, resolveRide } from "./authoring/document";
import type { RideSource } from "./trajectory/ride";

export const EditorScene = { create: () => ({ camera: -1, ride: -1, train: -1, path: -1, grid: -1 }) };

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
    if (scene.ride === -1) mountRide(world, source);
    else replaceRideEntity(world, scene.ride, source);
    return source.laneSamples;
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
