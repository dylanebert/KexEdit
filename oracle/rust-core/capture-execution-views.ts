import assert from "node:assert/strict";
import { resolve } from "node:path";

const [, , pin] = process.argv;
if (!pin) throw new Error("expected a checkout of the inventory pin");
const { createRide } = await import(resolve(pin, "src/trajectory/execution.ts")) as typeof import("../../src/trajectory/execution");
const zero = { omega: [0, 0, 0] as [number, number, number], a: 0 };
const change = { omega: [0.125, 0.125, 0.125] as [number, number, number], a: 1 };
const rows = [{ ...zero, a: 1 }, zero, zero, zero, zero, zero];
const cases = {
    "capacity at zero": (ride: ReturnType<typeof createRide>) =>
        assert.throws(() => ride.editInputs(0, Array(8).fill(change)), /9 ticks exceed 8/),
    "empty replacement clears rows": (ride: ReturnType<typeof createRide>) =>
        assert.throws(() => ride.setInputs([]), /expected at least one row/),
    "oversized replacement clears rows": (ride: ReturnType<typeof createRide>) =>
        assert.throws(() => ride.setInputs(Array(8).fill(change)), /9 ticks exceed 8/),
    "valid shrink before march": (ride: ReturnType<typeof createRide>) => ride.setInputs([change, change]),
};
const views = Object.fromEntries(Object.entries(cases).map(([name, apply]) => {
    const ride = createRide({ chunk: 4, ticks: 2, poses: 16, rate: 1, spacing: 0.5,
        constants: { g: 10, mass: 1, heartToCom: 0, friction: 0, drag: 0 } });
    ride.setInitial({ position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 2, distance: 0 });
    ride.setInputs(rows, "stalled");
    ride.pass();
    const before = ride.trajectory().ticks.slice();
    apply(ride);
    const { header, ticks } = ride.trajectory();
    assert.deepEqual(ticks, before.subarray(0, ticks.length), `${name}: visible prefix changed`);
    const { version, count, rate, endTick, endReason } = header;
    return [name, [version, count, rate, endTick, ["complete", "stalled", "unsatisfiable"].indexOf(endReason), ticks.length]];
}));
console.log(JSON.stringify(views, null, 2));
