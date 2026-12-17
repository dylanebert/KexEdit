import { test } from "bun:test";
import type { Input, State } from "../../src/trajectory/integrator";
import { adapter, pinnedAdapter } from "./adapter";
import { check, compare, diagnostic, hex } from "./compare";

const { createRide, readTrajectory } = adapter;

const options = { chunk: 4, ticks: 2, poses: 2, rate: 1, spacing: 0.5,
    constants: { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 } };
const initial: State = { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 1, distance: 0 };
const cruise: Input = { omega: [0, 0, 0], a: 0 };
function setup(rows: readonly Input[], overrides: Partial<typeof options> = {}) {
    const ride = createRide({ ...options, ...overrides });
    ride.setInitial(initial);
    ride.setInputs(rows);
    return ride;
}

test("pose capacity exactly fits and a one-over pass leaves the front publication intact", () => {
    const id = "pose-capacity";
    const ride = setup([cruise, { ...cruise, a: -1 }], { poses: 1 });
    check(id, "exact fit", ride.pass(), { generation: 1, restart: 0, dirty: { first: 0, end: 1 } });
    const first = ride.path();
    check(id, "poses", first.path.header.count, 4);
    const bytes = hex(first.path.poses);
    ride.editInputs(1, [cruise]);
    check(id, "one over", diagnostic(() => ride.pass()), "ride capacity: 5 poses exceed 4");
    check(id, "generation", ride.generation(), 1);
    check(id, "front.header", ride.path().path.header, first.path.header);
    compare(id, "front.poses", ride.path().path.poses, { kind: "bytes", hex: bytes });
});

test.skipIf(!pinnedAdapter)("pinned WASM adapter fits the byte ceiling exactly, rejects one more pose slot", async () => {
    const { createRide: createPinnedRide } = await import("./reference");
    // Pinned heap 1049152; 12 single-tick chunks at 180 bytes/tick;
    // each pose slot costs 64 bytes over the two buffers; control costs 16.
    const fit = { ...options, chunk: 1, ticks: 12, poses: 4177877 };
    check("memory-capacity", "exact bytes", createPinnedRide(fit).memory.buffer.byteLength, 268435456);
    check("memory-capacity", "one slot over", diagnostic(() => createPinnedRide({ ...fit, poses: fit.poses + 1 })),
        "ride capacity: 268435520 bytes exceeds the kernel's 268435456");
});

test("direct edit guards preserve bytes, generation and pending restart", () => {
    const id = "input-guards";
    const ride = setup([cruise, cruise, cruise, cruise, cruise, cruise], { poses: 4 });
    ride.pass();
    ride.editInputs(4, [{ ...cruise, a: -0.25 }]);
    const ticks = hex(ride.trajectory().ticks), poses = hex(ride.path().path.poses), bounds = hex(ride.boundaries());
    for (const [name, edit, message] of [
        ["empty", () => ride.editInputs(4, []), "ride inputs: expected at least one row"],
        ["gap", () => ride.editInputs(7, [cruise]), "ride inputs: row 7 leaves a gap after 6"],
        ["capacity", () => ride.editInputs(6, [cruise, cruise]), "ride capacity: 9 ticks exceed 8"],
        ["fractional endTick", () => ride.setInputs([cruise], "complete", 0.5), "ride inputs: endTick 0.5 does not match count 2"],
        ["wrong endTick", () => ride.setInputs([cruise], "complete", 2), "ride inputs: endTick 2 does not match count 2"],
    ] as const) {
        check(id, name, diagnostic(edit), message);
        check(id, `${name}.generation`, ride.generation(), 1);
        check(id, `${name}.restart`, ride.restartChunk(), 1);
        compare(id, `${name}.ticks`, ride.trajectory().ticks, { kind: "bytes", hex: ticks });
        compare(id, `${name}.poses`, ride.path().path.poses, { kind: "bytes", hex: poses });
        compare(id, `${name}.bounds`, ride.boundaries(), { kind: "bytes", hex: bounds });
    }
});

test("direct edit append fits exactly", () => {
    const ride = setup(Array<Input>(6).fill(cruise), { poses: 4 });
    ride.pass();
    ride.editInputs(6, [cruise]);
    check("exact-append", "count", ride.trajectory().header.count, 8);
    ride.pass();
    check("exact-append", "path length", ride.path().path.header.length, 7);
    if (!pinnedAdapter) {
        const trajectory = ride.trajectory();
        check("exact-append", "trajectory.header", { count: trajectory.header.count, endTick: trajectory.header.endTick, endReason: trajectory.header.endReason },
            { count: 8, endTick: 7, endReason: "complete" });
        check("exact-append", "reader diagnostic", diagnostic(() => readTrajectory(trajectory)), null);
    }
});

test.skipIf(!pinnedAdapter)("reference append discrepancy: published count and endTick disagree", () => {
    const ride = setup(Array<Input>(6).fill(cruise), { poses: 4 });
    ride.pass();
    ride.editInputs(6, [cruise]);
    ride.pass();
    check("append-metadata", "reader diagnostic", diagnostic(() => readTrajectory(ride.trajectory())),
        "trajectory endTick: expected the last emitted tick 7, got 6");
});

test("incremental shrink covers removed poses and matches fresh result bytes", () => {
    const id = "shrink";
    const long = Array<Input>(7).fill(cruise);
    const changed = [...long.slice(0, 4), { ...cruise, a: -1 }, { ...cruise, a: 0 }, { ...cruise, a: 0 }];
    const incremental = setup(long, { poses: 4 });
    const original = incremental.pass();
    check(id, "initial dirty", original, { generation: 1, restart: 0, dirty: { first: 0, end: 4 } });
    const front = incremental.path().path;
    const frontBytes = hex(front.poses);
    incremental.editInputs(4, changed.slice(4));
    check(id, "edit dirty", incremental.pass(), { generation: 2, restart: 1, dirty: { first: 2, end: 4 } });
    check(id, "shrunk path", incremental.path().path.header.count, 10);
    compare(id, "held front", front.poses, { kind: "bytes", hex: frontBytes });
    const fresh = setup(changed, { poses: 4 });
    fresh.pass();
    check(id, "trajectory header", incremental.trajectory().header, fresh.trajectory().header);
    check(id, "path header", incremental.path().path.header, fresh.path().path.header);
    for (const [field, actual, expected] of [
        ["ticks", incremental.trajectory().ticks, fresh.trajectory().ticks],
        ["bounds", incremental.boundaries(), fresh.boundaries()],
        ["poses", incremental.path().path.poses, fresh.path().path.poses],
    ] as const) compare(id, field, actual, { kind: "bytes", hex: hex(expected) });
});
