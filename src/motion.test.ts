import { createApp, Transform, TransformPlugin } from "@dylanebert/shallot";
import { Gizmo } from "@dylanebert/shallot/extras";
import { expect, test } from "bun:test";
import { PathGeometry, PathSyncSystem, pathGizmo } from "./path/view";
import { RideHeader } from "./ride";
import { HELD_CAR_OPACITY, TrainCar, TrainDisplaySystem } from "./presentation";
import { MotionPlugin } from "./playback";
import { createTransport, TransportObservationPlugin } from "./transport";
import { readRide, RideExecutions } from "./ride";
import { createRideEntity, projectRideDocument } from "./testing/reference-scene";
import { openRide } from "./authoring/document";
import { withHeldKey } from "./testing/legacy-ride";
import { EditorScene } from "./world";
import { sampledFixture, straightRates } from "./testing/sampled-ride";
import { RIDE_INTENTS_STALLED, RIDE_START } from "./trajectory/ride.fixture";

const CpuCars = { name: "CpuCars", dependencies: [TransformPlugin], components: [TrainCar, Gizmo], systems: [TrainDisplaySystem] };

async function straightEditor(drawPath = true, station = 0, document = straightRates(100)) {
    const transport = createTransport();
    let ride = -1, train = -1;
    const app = await createApp({ defaults: false, plugins: [TransportObservationPlugin, CpuCars, { name: "CpuPath", systems: drawPath ? [PathSyncSystem] : [] }, {
        name: "AnalyticStraight", dependencies: [MotionPlugin], initialize(world) {
            ride = createRideEntity(world, document);
            train = world.create();
            world.add(train, TrainCar, { ride, station, wheelbase: Math.abs(station), y: -station });
            world.add(train, Gizmo);
            world.add(train, Transform);
            transport.bind(world);
        },
    }] });
    return { ...app, ride, train, transport };
}

test("transport steps authored ticks and places a constant-speed straight analytically without a GPU", async () => {
    const app = await straightEditor();
    try {
        expect(app.world.gpuIfAvailable).toBeUndefined();
        app.transport.scrub(25);
        app.world.step(0);
        expect(Array.from(app.world.storage(Transform).translation.read(app.train, new Float32Array(4)))).toEqual([0, 0, -0.5, 0]);
        app.transport.setPlaying(true);
        app.transport.setRate(2);
        app.world.step(0.05);
        expect(app.transport.snapshot()?.playhead).toBeCloseTo(35, 4);
        expect(app.world.storage(Transform).translation.z.get(app.train)).toBeCloseTo(-0.7, 5);
        app.transport.setPlaying(false);
        app.world.step(0.05);
        expect(app.transport.snapshot()?.playhead).toBeCloseTo(35, 4);
        app.transport.scrub(99);
        app.transport.setPlaying(true);
        app.world.step(0.02);
        expect(app.transport.snapshot()?.playhead).toBeCloseTo(3, 4);
        expect(() => app.transport.setRate(-1)).toThrow();
    } finally { app.dispose(); }
});

test("a launch keeps car spacing in metres, and display changes leave the solve unchanged", async () => {
    const launch = { ...straightRates(100), energy: { kind: "driven" as const, target: 10, accel: 4 } };
    const shown = await straightEditor(true, 0, launch), bare = await straightEditor(false, 1, launch);
    try {
        const execution = readRide(shown.world, shown.ride).ride!;
        // Exercise a retained path asset, not just an empty drawing query.
        const asset = pathGizmo(execution.path().path);
        asset.segments.count = 0;
        const view = { asset, generation: execution.generation() - 1 };
        shown.world.resource(PathGeometry).set(shown.ride, view);
        const before = structuredClone({ trajectory: execution.trajectory(), path: execution.path() });
        for (const tick of [0, 35, 90]) {
            for (const app of [shown, bare]) {
                expect(app.world.gpuIfAvailable).toBeUndefined();
                app.transport.scrub(tick);
                app.world.step(0);
            }
            const t = tick / 100;
            const z = -(2 * t + 0.5 * 4 * t * t);
            expect(shown.world.storage(Transform).translation.z.get(shown.train)).toBeCloseTo(z, 5);
            expect(bare.world.storage(Transform).translation.z.get(bare.train)).toBeCloseTo(z - 1, 5);
        }
        expect(view.generation).toBe(execution.generation());
        expect(asset.segments.count).toBeGreaterThan(0);
        expect(bare.world.storage(Transform).translation.y.get(bare.train)).toBe(-1);
        for (const app of [shown, bare]) {
            const ride = readRide(app.world, app.ride).ride!;
            expect(ride.trajectory()).toEqual(before.trajectory);
            expect(ride.path()).toEqual(before.path);
        }
    } finally { shown.dispose(); bare.dispose(); }
});

test("path drawing consumes a new publication and synchronizes the world generation", async () => {
    const app = await straightEditor();
    try {
        const ride = readRide(app.world, app.ride).ride!;
        const published = ride.path();
        const asset = pathGizmo(published.path);
        const view = { asset, ride, generation: published.generation };
        app.world.resource(PathGeometry).set(app.ride, view);
        ride.setInitial({ ...RIDE_START, speed: 2, position: [2, 0, 0] });
        ride.pass();
        app.world.step(0);
        expect(view.generation).toBe(published.generation + 1);
        expect(app.world.storage(RideHeader).generation.get(app.ride)).toBe(view.generation);
        expect(view.asset).toBe(asset);
    } finally { app.dispose(); }
});

test("coexisting editors isolate coincident eids, execution memory, transport and disposal", async () => {
    const a = await straightEditor(), b = await straightEditor();
    try {
        expect(a.ride).toBe(b.ride);
        expect(readRide(a.world, a.ride).ride!.memory).not.toBe(readRide(b.world, b.ride).ride!.memory);
        a.transport.scrub(30);
        expect(b.transport.snapshot()?.playhead).toBe(0);
        const records = a.world.resource(RideExecutions);
        a.dispose();
        expect(records.size).toBe(0);
        expect(a.transport.snapshot()).toBeNull();
        b.transport.scrub(60);
        b.world.step(0);
        expect(b.world.storage(Transform).translation.z.get(b.train)).toBeCloseTo(-1.2, 5);
        expect(b.transport.snapshot()?.playhead).toBe(60);
    } finally { a.dispose(); b.dispose(); }
});

test("a refused ride keeps its authored tail and holds the last good train pose", async () => {
    let ride = -1, train = -1;
    const transport = createTransport();
    const app = await createApp({ defaults: false, plugins: [TransportObservationPlugin, CpuCars, {
        name: "RefusedRide", dependencies: [MotionPlugin], initialize(world) {
            ride = createRideEntity(world, sampledFixture(RIDE_INTENTS_STALLED));
            train = world.create(); world.add(train, TrainCar, { ride }); world.add(train, Transform); world.add(train, Gizmo);
            transport.bind(world);
        },
    }] });
    try {
        const record = readRide(app.world, ride);
        expect(record.header.endReason).toBe("stalled");
        expect(record.refusal?.lane).toBe("energy");
        transport.scrub(record.header.endTick); app.world.step(0);
        const last = app.world.storage(Transform).translation.read(train, new Float32Array(4));
        transport.scrub(record.header.length); app.world.step(0);
        expect(transport.snapshot()?.held).toBe(true);
        expect(app.world.storage(Gizmo).opacity.get(train)).toBeCloseTo(HELD_CAR_OPACITY);
        expect(app.world.storage(Transform).translation.read(train, new Float32Array(4))).toEqual(last);
        expect(transport.snapshot()?.length).toBe(RIDE_INTENTS_STALLED.length);
    } finally { app.dispose(); }
});

test("saved projection keeps the authored transport and propagates evaluation errors without replacing motion", async () => {
    const document = openRide(await Bun.file(new URL("./authoring/straight.ride.json", import.meta.url)).text());
    const edit = (property: "normal" | "lateral", tick: number, value: number) => withHeldKey(document, property, tick, value);
    const app = await straightEditor();
    const { world, ride, train, transport } = app;
    try {
        world.resource(EditorScene).ride = ride;
        transport.scrub(100);
        transport.setRate(2);
        const transportBefore = readRide(world, ride).transport;
        const check = (endTick: number, z: number) => {
            world.step(0);
            const current = readRide(world, ride);
            const endReason = endTick === 100 ? "complete" : "unsatisfiable";
            expect(current.header).toMatchObject({ length: 100, rate: 100, count: endTick + 1, endTick, endReason });
            expect(current.trajectory.header).toMatchObject({ count: endTick + 1, endTick, endReason });
            expect(current.transport).toEqual(transportBefore);
            expect(transport.snapshot()).toMatchObject({ length: 100, held: endTick < 100 });
            expect(world.storage(Transform).translation.z.get(train)).toBeCloseTo(z, 5);
            if (endTick === 100) expect(current.refusal).toBeUndefined();
            else expect(current.refusal).toMatchObject({ tick: endTick, lane: "forces", reason: endReason });
            return current;
        };
        projectRideDocument(world, document);
        const full = check(100, -6);
        projectRideDocument(world, edit("normal", 25, -1));
        const prefix = check(25, -1.5);
        expect(prefix.ride).not.toBe(full.ride);
        expect(prefix.header.generation).toBe(full.header.generation);
        expect(() => projectRideDocument(world, edit("lateral", 25, 1e308))).toThrow("trajectory position");
        expect(check(25, -1.5)).toEqual(prefix);
        projectRideDocument(world, edit("normal", 0, -1));
        const zero = check(0, 0);
        expect(zero.ride).toBeUndefined();
        expect(zero.header.generation).toBe(0);
        expect(Array.from(world.storage(Transform).rotation.read(train, new Float32Array(4)))).toEqual([...document.initial.rotation]);
        projectRideDocument(world, document);
        expect(check(100, -6).ride).not.toBe(full.ride);
    } finally { app.dispose(); }
});
