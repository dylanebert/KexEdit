import { expect, test } from "bun:test";
import { World } from "@dylanebert/shallot";
import { loadHeadlessRideReader } from "./authoring/view-module-headless";
import { EditorScene, editorWorld, openSceneRide } from "./world";
import { readRide } from "./ride";
import { createTransport } from "./transport";

const saved = (name: string) => Bun.file(new URL(`./authoring/${name}.kex`, import.meta.url)).text();

test("the solved publication owns replacement, observations and disposal in each world", async () => {
    const [read, otherReader, drop, handoff] = await Promise.all([
        loadHeadlessRideReader(), loadHeadlessRideReader(), saved("first-drop"), saved("geometric-handoff"),
    ]);
    const a = new World(), b = new World();
    const current = (world: World) => readRide(world, world.resource(EditorScene).ride);
    const bind = (world: World) => {
        editorWorld().initialize!(world);
        const transport = createTransport();
        transport.bind(world);
        return transport;
    };
    try {
        const transport = bind(a), other = bind(b);
        expect(openSceneRide(a, read, drop)).toBe(5);
        expect(openSceneRide(b, otherReader, drop)).toBe(5);
        const initial = current(a), separate = current(b);
        expect(initial.eid).toBe(separate.eid);
        expect(initial.trajectory.ticks.buffer).not.toBe(separate.trajectory.ticks.buffer);
        expect(initial.pathSource!.path().path.header.count).toBeGreaterThan(1);
        const atCar = initial.observe!(-1);
        expect(atCar(14)).toBeNull();
        expect(atCar(15)?.speedMps).toBeGreaterThan(0);
        transport.setObservationOffset(-1);
        transport.scrub(27);
        transport.setPlaying(true);
        const snapshot = transport.snapshot();
        expect(snapshot?.observations?.traces).toHaveLength(4);

        expect(() => openSceneRide(a, read, "{")).toThrow("malformed JSON text");
        expect(transport.snapshot()).toBe(snapshot);
        expect(current(a).observe).toBe(initial.observe);
        expect(openSceneRide(a, read, handoff)).toBe(4);
        const next = current(a);
        expect(next.header).toMatchObject({ length: 75, endTick: 75, endReason: "complete" });
        expect(next.transport).toMatchObject({ playhead: 27, playing: true });
        expect(next.eid).toBe(initial.eid);
        expect(() => initial.observe!()).toThrow("publication is disposed");
        expect(atCar(15)?.speedMps).toBeGreaterThan(0);
        expect(other.snapshot()).toBeNull();
        other.scrub(0);
        expect(other.snapshot()?.length).toBe(650);
        a.dispose();
        expect(transport.snapshot()).toBeNull();
        expect(() => next.observe!()).toThrow("publication is disposed");
        expect(separate.observe!(-1)(15)).toEqual(atCar(15));
    } finally {
        a.dispose();
        b.dispose();
    }
});
