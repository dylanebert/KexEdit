import { DirectionalLight, GlobalAmbientLight, Materials, MeshInstance, Tonemapping, type App } from "@dylanebert/shallot";
import { Gizmo, Orbit } from "@dylanebert/shallot/extras";
import { Grid } from "@dylanebert/shallot-grid";
import { attachTexture, captureTexture } from "@dylanebert/shallot/rendering";
import { openGpuApp } from "@dylanebert/shallot/testing/gpu";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { EditorScene, editorWorld, projectRideDocument } from "./world";
import { RIDE_INTENTS, RIDE_START, SEGMENTS } from "./trajectory/ride.fixture";
import { openRide } from "./authoring/document";
import { withHeldKey } from "./testing/legacy-ride";
import { PathGeometry } from "./path/view";
import { TrainAppearance } from "./presentation";
import { readRide } from "./ride";
import { createTransport } from "./transport";

import { sampledFixture } from "./testing/sampled-ride";

let app: App;
let pathHandle: number;
beforeAll(async () => {
    app = await openGpuApp({ plugins: [editorWorld(() => sampledFixture(RIDE_INTENTS))] });
    console.info("KexEdit Dawn adapter", app.world.gpu.adapter);
    const scene = app.world.resource(EditorScene);
    const transport = createTransport();
    transport.bind(app.world);
    expect(transport.snapshot()!.lanes.map(row => row.length)).toEqual(Array(4).fill(SEGMENTS.length));
    pathHandle = app.world.storage(Gizmo).handle.get(scene.path);
    expect(app.world.has(scene.grid, Grid)).toBe(true);
    expect(app.world.has(scene.grid, MeshInstance)).toBe(false);
    attachTexture(app.world, scene.camera, { width: 256, height: 192 });
    app.world.remove(scene.grid, Grid);
}, TIMEOUT.startup);
afterAll(() => app?.dispose());

async function frame() {
    app.world.step(0);
    const capture = await captureTexture(app.world, app.world.resource(EditorScene).camera);
    await app.world.frameFence;
    return capture.rgba;
}
function delta(a: Uint8ClampedArray, b: Uint8ClampedArray, i: number) {
    return Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
}
function different(a: Uint8ClampedArray, b: Uint8ClampedArray) {
    let count = 0;
    for (let i = 0; i < a.length; i += 4) if (delta(a, b, i) > 8) count++;
    return count;
}

test("editor uses minimal welcome lighting and gold for both train states with default presentation", () => {
    const { world } = app, scene = world.resource(EditorScene);
    const ambient = world.resource(GlobalAmbientLight);
    expect([ambient.color, ambient.brightness]).toEqual([0xd8e4ff, 380]);
    const lights = world.storage(DirectionalLight);
    const suns = [...world.query([DirectionalLight])];
    expect(suns).toHaveLength(1);
    expect([lights.color.get(suns[0]), lights.illuminance.get(suns[0]), lights.shadowMapsEnabled.get(suns[0])]).toEqual([0xffe8cc, 6000, 1]);
    expect(world.has(scene.camera, Tonemapping)).toBe(false);
    const appearance = world.resource(TrainAppearance);
    for (const [handle, alpha] of [[appearance.normal, 1], [appearance.held, 0.34]] as const) {
        const material = world.resource(Materials).get(handle!)!;
        expect(material.baseColor.x).toBeCloseTo(0.72);
        expect(material.baseColor.y).toBeCloseTo(0.4);
        expect(material.baseColor.z).toBeCloseTo(0.05);
        expect(material.baseColor.w).toBeCloseTo(alpha);
        expect(material.perceptualRoughness).toBeCloseTo(0.38);
    }
});

test("Dawn draws integrated path chords and both orientation axes into the camera", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    world.remove(scene.train, MeshInstance);
    const drawn = await frame();
    const gizmo = world.storage(Gizmo).handle.get(scene.path);
    world.remove(scene.path, Gizmo);
    const clear = await frame();
    world.add(scene.path, Gizmo, { handle: gizmo });
    expect(different(drawn, clear)).toBeGreaterThan(50);
    let red = 0, green = 0, chord = 0;
    for (let i = 0; i < drawn.length; i += 4) {
        const r = drawn[i], g = drawn[i + 1], b = drawn[i + 2];
        if (r > 90 && r > g * 1.5 && r > b * 1.5) red++;
        if (g > 70 && g > r * 1.2 && g > b * 1.2) green++;
        if (r > 140 && g > 120 && b > 90) chord++;
    }
    expect(red).toBeGreaterThan(4);
    expect(green).toBeGreaterThan(4);
    expect(chord).toBeGreaterThan(10);
}, TIMEOUT.gpu);

test("Dawn draws the train box rather than only the path or clear", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    world.remove(scene.path, Gizmo);
    world.remove(scene.train, MeshInstance);
    const clear = await frame();
    world.add(scene.train, MeshInstance);
    const drawn = await frame();
    expect(different(drawn, clear)).toBeGreaterThan(100);
}, TIMEOUT.gpu);

test("Dawn composes the package grid with the path and opaque train across orbit and zoom", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    const orbit = world.storage(Orbit);
    for (const [distance, yaw, pitch] of [[6, 0.6, 0.35], [18, 1.2, 0.6], [60, -0.5, 0.4]]) {
        orbit.distance.set(scene.camera, distance);
        orbit.yaw.set(scene.camera, yaw);
        orbit.pitch.set(scene.camera, pitch);
        world.remove(scene.path, Gizmo);
        world.remove(scene.train, MeshInstance);
        world.remove(scene.grid, Grid);
        const clear = await frame();
        world.add(scene.grid, Grid);
        const grid = await frame();
        expect(different(grid, clear)).toBeGreaterThan(100);
        world.add(scene.path, Gizmo, { handle: pathHandle });
        const path = await frame();
        expect(different(path, grid)).toBeGreaterThan(10);
        world.add(scene.train, MeshInstance);
        const composed = await frame();
        expect(different(composed, path)).toBeGreaterThan(5);
        // Compare opaque occlusion to the same scene without a grid, not shader arithmetic.
        if (distance === 6) {
            world.remove(scene.grid, Grid);
            const noGrid = await frame();
            let hidden = 0;
            for (let i = 0; i < composed.length; i += 4) {
                if (delta(grid, clear, i) > 8 && delta(composed, path, i) > 8 && delta(composed, noGrid, i) < 2) hidden++;
            }
            expect(hidden).toBeGreaterThan(5);
        }
    }
    orbit.distance.set(scene.camera, 6);
    orbit.yaw.set(scene.camera, 0.6);
    orbit.pitch.set(scene.camera, 0.35);
    world.remove(scene.grid, Grid);
}, TIMEOUT.gpu);

test("a new integrated generation updates the retained path without registering another asset", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    world.remove(scene.train, MeshInstance);
    world.remove(scene.grid, Grid);
    const view = world.resource(PathGeometry).get(scene.ride)!;
    if (!world.has(scene.path, Gizmo)) world.add(scene.path, Gizmo, { handle: pathHandle });
    const before = await frame(), asset = view.asset, generation = view.generation;
    const ride = readRide(world, scene.ride).ride!;
    ride.setInitial({ ...RIDE_START, position: [2, 0, 0] });
    ride.pass();
    const after = await frame();
    expect(view.generation).toBe(generation + 1);
    expect(view.asset).toBe(asset);
    expect(different(before, after)).toBeGreaterThan(50);
}, TIMEOUT.gpu);

test("Dawn redraws equal-generation saved projections and clears the retained path at tick zero", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    const entities = { ...scene };
    const view = world.resource(PathGeometry).get(scene.ride)!;
    const asset = view.asset;
    world.remove(scene.train, MeshInstance);
    world.remove(scene.grid, Grid);
    const gizmos = world.storage(Gizmo);
    const handle = gizmos.handle.get(scene.path);
    world.remove(scene.path, Gizmo);
    const clear = await frame();
    world.add(scene.path, Gizmo, { handle, width: 2 });
    const document = openRide(await Bun.file(new URL("./authoring/straight.ride.json", import.meta.url)).text());
    const refuseAt = (tick: number) => withHeldKey(document, "normal", tick, -1);

    projectRideDocument(world, document);
    const full = await frame();
    const fullRide = view.ride!;
    expect(fullRide.path().path.header.length).toBeCloseTo(6, 5);
    const fullCount = asset.segments.count;

    projectRideDocument(world, refuseAt(25));
    const prefix = await frame();
    expect(view.ride).not.toBe(fullRide);
    expect(view.generation).toBe(fullRide.generation());
    expect(view.ride!.path().path.header.length).toBeCloseTo(1.5, 5);
    expect(asset.segments.count).toBeLessThan(fullCount);
    expect(different(full, prefix)).toBeGreaterThan(10);

    projectRideDocument(world, refuseAt(0));
    const zero = await frame();
    expect(asset.segments.count).toBe(0);
    expect(different(prefix, zero)).toBeGreaterThan(10);
    expect(zero).toEqual(clear);

    projectRideDocument(world, document);
    expect(await frame()).toEqual(full);
    expect(asset.segments.count).toBe(fullCount);
    expect(world.resource(EditorScene)).toBe(scene);
    expect(scene).toEqual(entities);
    for (const eid of Object.values(entities)) expect(world.exists(eid)).toBe(true);
    expect(gizmos.handle.get(scene.path)).toBe(handle);
    expect(world.resource(PathGeometry).get(scene.ride)?.asset).toBe(asset);
}, TIMEOUT.gpu);

test("projecting a replacement ride keeps the orbit the person set", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    const orbit = world.storage(Orbit);
    const fields = [orbit.pan.x, orbit.pan.y, orbit.pan.z, orbit.distance, orbit.yaw, orbit.pitch];
    const saved = fields.map(field => field.get(scene.camera));
    // A followed host edit replaces the ride; the camera belongs to the person watching.
    [1, 2, 3, 9, 0.6, 0.2].forEach((value, i) => fields[i].set(scene.camera, value));
    const person = fields.map(field => field.get(scene.camera));
    projectRideDocument(world, openRide(await Bun.file(new URL("./authoring/straight.ride.json", import.meta.url)).text()));
    expect(fields.map(field => field.get(scene.camera))).toEqual(person);
    saved.forEach((value, i) => fields[i].set(scene.camera, value));
}, TIMEOUT.gpu);
