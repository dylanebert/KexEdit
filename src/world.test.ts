import { GlobalTransform, Transform, TransformPlugin, World } from "@dylanebert/shallot";
import { GridPlugin } from "@dylanebert/shallot-grid";
import { Gizmo, Orbit, OrbitPlugin } from "@dylanebert/shallot/extras";
import { expect, test } from "bun:test";
import { DEFAULT_TRAIN_DISPLAY, openingTrainCorners, PresentationPlugin, TrainCar, TrainDisplaySystem } from "./presentation";
import { createTransport, TransportObservationPlugin } from "./transport";
import straight from "./authoring/straight.ride.json";
import { resolveRide, validateRide, type RideDocument, type SavedRideDocument } from "./authoring/document";
import { withHeldKey } from "./testing/legacy-ride";
import { readRide } from "./ride";
import { createRideEntity, editorWorld, projectRideDocument } from "./testing/reference-scene";
import { EditorScene, liveRideStartup, toggleRiderView } from "./world";
import { sampledFixture, straightRates } from "./testing/sampled-ride";
import { TransportSystem } from "./playback";
import type { Intent } from "./trajectory/policies";

test("the editor composes the published grid, orbit and integrated path plugins", () => {
    expect(editorWorld().dependencies).toEqual([PresentationPlugin, TransportObservationPlugin, OrbitPlugin, GridPlugin]);
});

test("rider camera derives the solved midpoint at a scrubbed fractional playhead without a GPU", () => {
    const world = new World();
    try {
        const document = straightRates(100);
        const editor = editorWorld(() => ({ ...document,
            span: { ...document.span, parameters: { ...document.span.parameters, rollRadPerSecond: -1 } },
        }));
        editor.initialize!(world);
        for (const system of [TransportSystem, ...OrbitPlugin.systems!, ...editor.systems!, ...TransformPlugin.systems!]) {
            world.addSystem(system);
        }
        const { camera } = world.resource(EditorScene);
        const transport = createTransport();
        transport.bind(world);
        expect(toggleRiderView(world)).toBe(true);
        const { translation, rotation } = world.storage(GlobalTransform);
        for (const tick of [26.5, 73]) {
            transport.scrub(tick);
            world.step(0);
            // At 100 Hz: 2 m/s along -Z and 1 rad/s about +Z.
            const seconds = tick / 100;
            expect(translation.x.get(camera)).toBeCloseTo(-0.30 * Math.sin(seconds), 5);
            expect(translation.y.get(camera)).toBeCloseTo(0.30 * Math.cos(seconds), 5);
            expect(translation.z.get(camera)).toBeCloseTo(-2 * seconds, 5);
            expect(rotation.x.get(camera)).toBeCloseTo(0, 5);
            expect(rotation.y.get(camera)).toBeCloseTo(0, 5);
            expect(rotation.z.get(camera)).toBeCloseTo(Math.sin(seconds / 2), 5);
            expect(rotation.w.get(camera)).toBeCloseTo(Math.cos(seconds / 2), 5);
        }
    } finally { world.dispose(); }
});

function drive(target: number, ticks: number, yaw = 0) {
    return Array<Intent>(ticks).fill({
        shape: { kind: "rates", omega: [0, yaw, 0] }, energy: { kind: "driven", target, accel: 400 },
    });
}

const asymmetricTrain = { cars: [3, 1].map(length => ({ ...DEFAULT_TRAIN_DISPLAY.cars[0], length, wheelbase: 0.5 })), gap: 0 };

test("backing preserves nose-to-tail order at opening and through stops", () => {
    const world = new World();
    try {
        // Each 200-tick run plus its braking tick travels 8 m (two half-speed ticks).
        const document = sampledFixture([...drive(0, 10), ...drive(-4, 200), ...drive(0, 11),
            ...drive(-4, 200), ...drive(0, 11)]);
        editorWorld(() => document, {}, asymmetricTrain).initialize!(world);
        const { ride, cars } = world.resource(EditorScene);
        const execution = readRide(world, ride);
        const corners = openingTrainCorners(world, execution.ride!, execution.trajectory, asymmetricTrain);
        const nose = corners.slice(0, 8).map(p => p[2]);
        expect(Math.min(...nose)).toBeCloseTo(-2);
        expect(Math.max(...nose)).toBeCloseTo(1);

        const transport = createTransport();
        transport.bind(world);
        world.addSystem(TrainDisplaySystem);
        const z = world.storage(Transform).translation.z;
        for (const [tick, center] of [[5, 0], [110, 3.98], [215, 8], [321, 11.98], [430, 16]]) {
            transport.scrub(tick);
            world.step(0);
            expect(z.get(cars[0]), `nose at ${tick}`).toBeCloseTo(center - 0.5, 5);
            expect(z.get(cars[1]), `tail at ${tick}`).toBeCloseTo(center + 1.5, 5);
        }
    } finally { world.dispose(); }
});

test("backing into a curved reversal does not jump the tail between path branches", () => {
    const world = new World();
    try {
        const document = sampledFixture([...drive(-4, 200, 0.5), ...drive(0, 11, 0.5), ...drive(4, 200, 0.5)]);
        editorWorld(() => document, {}, asymmetricTrain).initialize!(world);
        const tail = world.resource(EditorScene).cars[1];
        const transport = createTransport();
        transport.bind(world);
        world.addSystem(TrainDisplaySystem);
        const { x, z } = world.storage(Transform).translation;
        function position(tick: number) {
            transport.scrub(tick);
            world.step(0);
            return [x.get(tail), z.get(tail)];
        }
        const [ax, az] = position(200), [bx, bz] = position(201);
        // The final braking tick advances 2 cm along the path; chord sampling can shorten it slightly.
        expect(Math.hypot(bx - ax, bz - az)).toBeCloseTo(0.02, 3);
    } finally { world.dispose(); }
});

test("editor composition applies a custom train to the first live projection only", () => {
    const world = new World();
    try {
        const document = validateRide(straight);
        const compare = readRide(world, createRideEntity(world, document));
        const car = { ...DEFAULT_TRAIN_DISPLAY.cars[0], length: 3, wheelbase: 2, offset: [0, -0.8, 0] as const };
        editorWorld(undefined, {}, { cars: [car], gap: 0 }).initialize!(world);
        projectRideDocument(world, document);
        const { cars, ride } = world.resource(EditorScene);
        expect(cars).toHaveLength(1);
        const fields = world.storage(TrainCar);
        expect(fields.station.get(cars[0])).toBe(0);
        expect(fields.wheelbase.get(cars[0])).toBe(2);
        expect(fields.y.get(cars[0])).toBeCloseTo(-0.8);
        expect(world.storage(Gizmo).handle.get(cars[0])).toBeGreaterThan(0);
        expect(readRide(world, ride).trajectory).toEqual(compare.trajectory);
        expect(readRide(world, ride).ride!.path()).toEqual(compare.ride!.path());
    } finally { world.dispose(); }
});

test("opening bounds include configured train extents only when visible and do not reframe replacements", () => {
    const car = { ...DEFAULT_TRAIN_DISPLAY.cars[0], width: 2, offset: [5, 0, 0] as const };
    for (const [wheelbase, panX] of [[1.8, 3], [2, 0]]) {
        const world = new World();
        try {
            editorWorld(undefined, {}, { cars: [{ ...car, wheelbase }], gap: 0 }).initialize!(world);
            projectRideDocument(world, straightRates(93));
            const { camera } = world.resource(EditorScene);
            const orbit = world.storage(Orbit);
            expect(orbit.pan.x.get(camera)).toBeCloseTo(panX);
            orbit.pan.x.set(camera, 7);
            orbit.distance.set(camera, 20);
            projectRideDocument(world, straightRates(200));
            expect(orbit.pan.x.get(camera)).toBe(7);
            expect(orbit.distance.get(camera)).toBe(20);
        } finally { world.dispose(); }
    }
});

test("uncovered prescriptions cannot mount or replace an editor ride", () => {
    const world = new World();
    try {
        const initial = validateRide(straight);
        const missing: SavedRideDocument = { version: 5, initial: initial.initial, constants: initial.constants,
            length: 20, initialLanes: { pitch: { quantity: "normalG", value: 1 } }, transitions: [], energy: { kind: "free" } };
        const scene = world.resource(EditorScene);
        expect(() => projectRideDocument(world, missing)).toThrow("unsupported lane combination");
        expect(scene.ride).toBe(-1);
        expect(() => editorWorld(() => missing).initialize!(world)).toThrow("unsupported lane combination");
        expect(scene.ride).toBe(-1);
        const raw = resolveRide(initial);
        expect(() => editorWorld(() => raw as unknown as SavedRideDocument).initialize!(world)).toThrow("unsupported version");
        expect(scene.ride).toBe(-1);
        const transport = createTransport();
        transport.bind(world);
        expect(transport.snapshot()).toBeNull();

        scene.ride = createRideEntity(world, initial);
        transport.scrub(0);
        const lanes = transport.snapshot()!.lanes;
        expect(lanes.map(row => row.length)).toEqual([1, 1, 1, 1]);
        const before = readRide(world, scene.ride).ride;
        expect(() => projectRideDocument(world, missing)).toThrow("unsupported lane combination");
        expect(readRide(world, scene.ride).ride).toBe(before);
        transport.scrub(0);
        expect(transport.snapshot()!.lanes).toBe(lanes);
    } finally { world.dispose(); }
});

test("a snapshot arriving during warmup is projected before simulation and the first draw", () => {
    const world = new World();
    const initial = validateRide(straight);
    let latest = initial;
    let active = true;
    let apply: ((document: RideDocument) => void) | undefined;
    const scene = world.resource(EditorScene);
    scene.ride = createRideEntity(world, initial);
    world.addSystem(liveRideStartup(() => initial, () => latest, project => { apply = project; },
        () => active, error => { throw error; }, projectRideDocument));
    const observed: number[] = [];
    for (const group of ["simulation", "draw"] as const) {
        world.addSystem({ name: group, group, update: () => observed.push(readRide(world, scene.ride).header.endTick) });
    }
    try {
        latest = withHeldKey(initial, "normal", 25, -1);
        expect(readRide(world, scene.ride).header.endReason).toBe("complete");
        world.step(0);
        expect(observed).toEqual([25, 25]);
        expect(readRide(world, scene.ride).header.endReason).toBe("unsatisfiable");
        active = false;
        apply!(initial);
        expect(readRide(world, scene.ride).header.endTick).toBe(25);
    } finally { world.dispose(); }
});
