import { World } from "@dylanebert/shallot";
import { GridPlugin } from "@dylanebert/shallot-grid";
import { OrbitPlugin } from "@dylanebert/shallot/extras";
import { expect, test } from "bun:test";
import { PresentationPlugin } from "./presentation";
import { TransportObservationPlugin } from "./transport";
import straight from "./authoring/straight.ride.json";
import { resolveRide, validateRide, type RideDocument } from "./authoring/document";
import { setKey } from "./authoring/commands";
import { createRideEntity, readRide } from "./ride";
import { EditorScene, editorWorld, liveRideStartup } from "./world";

test("both editor fixtures compose the published grid, orbit and integrated path plugins", () => {
    for (const stalled of [false, true]) {
        expect(editorWorld(stalled).dependencies).toEqual([PresentationPlugin, TransportObservationPlugin, OrbitPlugin, GridPlugin]);
    }
});

test("a snapshot arriving during warmup is projected before simulation and the first draw", () => {
    const world = new World();
    const initial = validateRide(straight);
    let latest = initial;
    let active = true;
    let apply: ((document: RideDocument) => void) | undefined;
    const scene = world.resource(EditorScene);
    scene.ride = createRideEntity(world, resolveRide(initial));
    world.addSystem(liveRideStartup(() => initial, () => latest, project => { apply = project; },
        () => active, error => { throw error; }));
    const observed: number[] = [];
    for (const group of ["simulation", "draw"] as const) {
        world.addSystem({ name: group, group, update: () => observed.push(readRide(world, scene.ride).header.endTick) });
    }
    try {
        latest = setKey(initial, { span: 0, property: "normal", key: { tick: 25, value: -1, ease: "hold" } }).document;
        expect(readRide(world, scene.ride).header.endReason).toBe("complete");
        world.step(0);
        expect(observed).toEqual([25, 25]);
        expect(readRide(world, scene.ride).header.endReason).toBe("unsatisfiable");
        active = false;
        apply!(initial);
        expect(readRide(world, scene.ride).header.endTick).toBe(25);
    } finally { world.dispose(); }
});
