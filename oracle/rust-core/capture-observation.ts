import { solvedExtremes } from "../../src/authoring/verbs";
import { observeTrajectory } from "../../src/trajectory/observe";
import { run, type Intent } from "../../src/trajectory/policies";
import { roll, tickAt } from "../../src/trajectory/trajectory";

const constants = { g: 8, mass: 1, heartToCom: 0.75, friction: 0, drag: 0 };
const drive = (target: number, omega: [number, number, number] = [0, 0, 0]): Intent =>
    ({ shape: { kind: "rates", omega }, energy: { kind: "driven", target, accel: 2 } });
const rest = drive(0).shape;
const free: Intent = { shape: rest, energy: { kind: "free" } };
const force: Intent = { shape: { kind: "forces", normal: 1, lateral: 0, roll: 0 }, energy: { kind: "free" } };
const solve = (speed: number, ...intents: Intent[]) => run({ position: [0, 0, 0], rotation: [0, 0, 0, 1],
    distance: 0, speed }, intents, 1, constants).trajectory;
const stalled = solve(0, free);
const cases = {
    turn: solve(4, drive(4), drive(4, [0, 0.5, 0]), drive(4, [0, 0.5, 0]), force),
    straight: solve(2, drive(4), drive(4)),
    backing: solve(-4, drive(-4, [0, 0.5, 0])),
    roll: solve(4, drive(4, [0, 0, Math.PI / 2]), drive(4)),
    pitch: solve(4, drive(4, [Math.PI / 6, 0, 0]), drive(4)),
    singleton: { ...stalled, header: { ...stalled.header, endReason: "complete" as const } },
    stalled,
    unsatisfiable: solve(2, force),
};
for (const [id, trajectory] of Object.entries(cases)) {
    const read = observeTrajectory(trajectory);
    const { endTick } = trajectory.header;
    const queries = [...Array.from({ length: endTick + 1 }, (_, i) => i), endTick + 1, -1, 0.5, "NaN", "Infinity"];
    const observations = queries.map(query => {
        const tick = Number(query);
        const value = read(tick);
        return value === null ? null : { ...value, bank: roll(tickAt(trajectory, tick)) };
    });
    console.log(JSON.stringify({ id, header: trajectory.header, ticks: [...trajectory.ticks], queries, observations,
        extrema: solvedExtremes(trajectory, constants) }));
}
