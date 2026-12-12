import { expect, test } from "bun:test";
import { riderPose } from "./rider-view";
import { TICK_FLOATS, TICK_LANES, type Trajectory } from "./trajectory/trajectory";

const ticks = new Float32Array(2 * TICK_FLOATS);
ticks.set([2, 3, 4], TICK_LANES.position);
ticks.set([0, 0, 0, 1], TICK_LANES.rotation);
ticks.set([2, 3, 2], TICK_FLOATS + TICK_LANES.position);
ticks.set([0, 0, 1, 0], TICK_FLOATS + TICK_LANES.rotation);
const trajectory = { ticks, header: { endTick: 1, endReason: "stalled" } } as Trajectory;

test("rider eyes follow local up and the full orientation through inversion", () => {
    expect(riderPose(trajectory, 0)).toEqual({ position: [2, 3.3, 4], rotation: [0, 0, 0, 1] });
    const middle = riderPose(trajectory, 0.5);
    expect(middle.position[0]).toBeCloseTo(1.7);
    expect(middle.position[1]).toBeCloseTo(3);
    expect(middle.position[2]).toBeCloseTo(3);
    expect(middle.rotation[2]).toBeCloseTo(Math.SQRT1_2);
    expect(middle.rotation[3]).toBeCloseTo(Math.SQRT1_2);
    expect(riderPose(trajectory, 1)).toEqual({ position: [2, 2.7, 2], rotation: [0, 0, 1, 0] });
});

test("the unsolved tail holds exactly the last solved eye pose", () => {
    expect(riderPose(trajectory, 1.01)).toEqual(riderPose(trajectory, 1));
    expect(riderPose(trajectory, 100)).toEqual(riderPose(trajectory, 1));
});
