import { DirectionalLight, GlobalAmbientLight, MeshInstance, Tonemapping, type App } from "@dylanebert/shallot";
import { Gizmo, Orbit } from "@dylanebert/shallot/extras";
import { Grid } from "@dylanebert/shallot-grid";
import { attachTexture, captureTexture } from "@dylanebert/shallot/rendering";
import { openGpuApp } from "@dylanebert/shallot/testing/gpu";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { EditorScene } from "./world";
import { editorWorld, projectRideDocument } from "./testing/reference-scene";
import { RIDE_INTENTS, RIDE_START, SEGMENTS } from "./trajectory/ride.fixture";
import { openRide } from "./authoring/document";
import { withHeldKey } from "./testing/legacy-ride";
import { PathGeometry } from "./path/view";
import { CAR_EDGE_WIDTH } from "./presentation";
import { readRide } from "./ride";
import { createTransport } from "./transport";

import { sampledFixture } from "./testing/sampled-ride";
import { requireHostAdapter } from "../tests/headless-device";

let app: App;
let pathHandle: number;
let carHandles: number[];
beforeAll(async () => {
    app = await openGpuApp({ plugins: [editorWorld(() => sampledFixture(RIDE_INTENTS))] });
    const { adapter, device } = app.world.gpu;
    console.info("KexEdit Dawn adapter", adapter);
    if (process.env.KEXEDIT_CAPTURE_ADAPTER) {
        const info = device.adapterInfo;
        const identity = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ");
        const limits = { maxBindGroups: device.limits.maxBindGroups,
            maxStorageBuffersPerShaderStage: device.limits.maxStorageBuffersPerShaderStage };
        console.info("KexEdit Dawn rendering device", { identity, features: [...device.features], limits });
        expect(adapter).toBeDefined();
        requireHostAdapter(process.env.KEXEDIT_CAPTURE_ADAPTER, { ...adapter!, identity });
        expect(device.features.has("indirect-first-instance")).toBe(true);
        expect(limits.maxBindGroups).toBeGreaterThanOrEqual(4);
        expect(limits.maxStorageBuffersPerShaderStage).toBeGreaterThanOrEqual(8);
    }
    const scene = app.world.resource(EditorScene);
    const transport = createTransport();
    transport.bind(app.world);
    expect(transport.snapshot()!.lanes.map(row => row.length)).toEqual(Array(4).fill(SEGMENTS.length));
    const { handle } = app.world.storage(Gizmo);
    pathHandle = handle.get(scene.path);
    carHandles = scene.cars.map(eid => handle.get(eid));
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

function showCars(show: boolean) {
    const { world } = app;
    world.resource(EditorScene).cars.forEach((eid, i) => {
        if (show) world.add(eid, Gizmo, { handle: carHandles[i], width: CAR_EDGE_WIDTH });
        else world.remove(eid, Gizmo);
    });
}

test("editor retains minimal welcome lighting and no solid car meshes", () => {
    const { world } = app, scene = world.resource(EditorScene);
    const ambient = world.resource(GlobalAmbientLight);
    expect([ambient.color, ambient.brightness]).toEqual([0xd8e4ff, 380]);
    const lights = world.storage(DirectionalLight);
    const suns = [...world.query([DirectionalLight])];
    expect(suns).toHaveLength(1);
    expect([lights.color.get(suns[0]), lights.illuminance.get(suns[0]), lights.shadowMapsEnabled.get(suns[0])]).toEqual([0xffe8cc, 6000, 1]);
    expect(world.has(scene.camera, Tonemapping)).toBe(false);
    expect(scene.cars).toHaveLength(4);
    for (const eid of scene.cars) expect(world.has(eid, MeshInstance)).toBe(false);
});

test("Dawn draws integrated path chords and both orientation axes into the camera", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    showCars(false);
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

test("Dawn draws visible warm edges from each car, and dims them when the playhead enters a refusal", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    const document = openRide(await Bun.file(new URL("./authoring/straight.ride.json", import.meta.url)).text());
    projectRideDocument(world, withHeldKey(document, "normal", 75, -1));
    const transport = createTransport();
    transport.bind(world);
    transport.scrub(75);
    world.remove(scene.path, Gizmo);
    const orbit = world.storage(Orbit);
    orbit.distance.set(scene.camera, 15);
    orbit.yaw.set(scene.camera, 1.4);
    showCars(true);
    const drawn = await frame();
    for (const [i, eid] of scene.cars.entries()) {
        world.remove(eid, Gizmo);
        expect(different(drawn, await frame())).toBeGreaterThan(30);
        world.add(eid, Gizmo, { handle: carHandles[i], width: CAR_EDGE_WIDTH });
    }
    transport.scrub(100);
    const held = await frame();
    showCars(false);
    const clear = await frame();
    expect(different(held, clear)).toBeGreaterThan(100);
    let dimmed = 0;
    for (let i = 0; i < drawn.length; i += 4) {
        const [r, g, b] = drawn.subarray(i, i + 3);
        if (r > 200 && g > 145 && g < r && b < g && held[i] < r - 20 && held[i] > clear[i] + 15) dimmed++;
    }
    expect(dimmed).toBeGreaterThan(100);
    projectRideDocument(world, sampledFixture(RIDE_INTENTS));
    transport.scrub(0);
}, TIMEOUT.gpu);

test("Dawn composes the package grid with the path and train wireframes across orbit and zoom", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    const orbit = world.storage(Orbit);
    for (const [distance, yaw, pitch] of [[6, 0.6, 0.35], [18, 1.2, 0.6], [60, -0.5, 0.4]]) {
        orbit.distance.set(scene.camera, distance);
        orbit.yaw.set(scene.camera, yaw);
        orbit.pitch.set(scene.camera, pitch);
        world.remove(scene.path, Gizmo);
        showCars(false);
        world.remove(scene.grid, Grid);
        const clear = await frame();
        world.add(scene.grid, Grid);
        const grid = await frame();
        expect(different(grid, clear)).toBeGreaterThan(100);
        world.add(scene.path, Gizmo, { handle: pathHandle });
        const path = await frame();
        expect(different(path, grid)).toBeGreaterThan(10);
        showCars(true);
        const composed = await frame();
        expect(different(composed, path)).toBeGreaterThan(5);
        // Most grid/path pixels remain visible through the open bodies.
        expect(different(composed, path)).toBeLessThan(different(path, clear));
    }
    orbit.distance.set(scene.camera, 6);
    orbit.yaw.set(scene.camera, 0.6);
    orbit.pitch.set(scene.camera, 0.35);
    world.remove(scene.grid, Grid);
}, TIMEOUT.gpu);

test("a new integrated generation updates the retained path without registering another asset", async () => {
    const { world } = app, scene = world.resource(EditorScene);
    showCars(false);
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
    showCars(false);
    world.remove(scene.grid, Grid);
    const gizmos = world.storage(Gizmo);
    const handle = gizmos.handle.get(scene.path);
    world.remove(scene.path, Gizmo);
    const clear = await frame();
    world.add(scene.path, Gizmo, { handle, width: 2 });
    const document = openRide(await Bun.file(new URL("./authoring/straight.ride.json", import.meta.url)).text());
    const refuseAt = (tick: number) => withHeldKey(document, "normal", tick, -1);

    projectRideDocument(world, document);
    showCars(true);
    const full = await frame();
    const fullRide = view.ride!;
    expect(fullRide.path().path.header.length).toBeCloseTo(6, 5);
    const fullCount = asset.segments.count;

    projectRideDocument(world, refuseAt(25));
    const prefix = await frame();
    showCars(false);
    expect(await frame()).toEqual(prefix);
    showCars(true);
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
    const { cars, ...otherEntities } = entities;
    for (const eid of [...cars, ...Object.values(otherEntities)]) expect(world.exists(eid)).toBe(true);
    expect(cars.map(eid => gizmos.handle.get(eid))).toEqual(carHandles);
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
