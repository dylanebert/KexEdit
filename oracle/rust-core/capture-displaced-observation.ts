import { observeTrajectory } from "../../src/trajectory/observe";
import { run, type Intent } from "../../src/trajectory/policies";

const constants = { g: 8, mass: 1, heartToCom: 0.75, friction: 0, drag: 0 };
const drive = (target: number, accel = 2, omega: [number, number, number] = [0, 0, 0]): Intent =>
    ({ shape: { kind: "rates", omega }, energy: { kind: "driven", target, accel } });
const force: Intent = { shape: { kind: "forces", normal: 1, lateral: 0, roll: 0 }, energy: { kind: "free" } };
const solve = (rate: number, speed: number, ...intents: Intent[]) => run({ position: [0, 0, 0], rotation: [0, 0, 0, 1],
    distance: 0, speed }, intents, rate, constants).trajectory;

function capture(id: string, trajectory: ReturnType<typeof solve>, queries: [tick: number | string, offset: number | string][]) {
    const observations = queries.map(([tick, offset]) => {
        try {
            return observeTrajectory(trajectory, Number(offset))(Number(tick));
        } catch (error) {
            if (!(error instanceof Error)) throw error;
            return { error: error.message };
        }
    });
    console.log(JSON.stringify({ id, header: trajectory.header, ticks: [...trajectory.ticks], queries, observations }));
}

capture("truncated-knot", solve(1, 1, drive(1), drive(1, 2, [0, 0, 1]), force), [
    [0, 1], [0, 0.75], [0, 1.25], [2, -1.25], [2, -1], [2, -0.75], [0, 1 + 1 / 256],
    [0, 2.25], [0, -0.25], [3, 1], [-1, 1], [0.5, 1], ["NaN", 1], ["Infinity", 1],
]);
capture("accelerating-pitch", solve(2, 2, drive(4, 4, [1, 0, 0]), drive(4)), [[0, 0.625], [2, -2.875]]);
capture("accelerating-roll", solve(2, 2, drive(4, 4, [0, 0, 1]), drive(4)), [[0, 0.625], [0, 1.5]]);
capture("launch-yaw", solve(1, 0, drive(2, 2, [0, 1, 0]), drive(2)), [[0, 0.25], [1, -0.75], [1, -1]]);
capture("braking", solve(1, 2, drive(0)), [[0, 1]]);
capture("late-hold", solve(1, 2, drive(0), drive(0)), [[0, 0.5], [20, 99], [0, 0], [20, "NaN"]]);
capture("late-reverse", solve(1, 4, drive(4), drive(-2, 6)), [[0, 0.5], [-1, 99], [2, "-0"], [20, "Infinity"]]);
const refused = solve(1, 2, force);
capture("immediate-refusal", refused, [[0, 0], [0, 1], [0, "-Infinity"]]);
capture("complete-singleton", { ...refused, header: { ...refused.header, endReason: "complete" } }, [[0, 0], [0, 1]]);
