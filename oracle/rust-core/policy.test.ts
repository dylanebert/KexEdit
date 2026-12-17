import { test } from "bun:test";
import type { RideSource } from "../../src/trajectory/ride";
import type { Intent, Refusal } from "../../src/trajectory/policies";
import { adapter } from "./adapter";
import { check, compare, diagnostic } from "./compare";

const { evaluateRide, tickAt } = adapter;
const constants = { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 };
const source = (speed: number, intents: Intent[], overrides: Partial<RideSource["constants"]> = {}): RideSource => ({
    rate: 1, length: intents.length, intents, constants: { ...constants, ...overrides },
    initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed, distance: 0 },
});
const rates = { kind: "rates", omega: [0, 0, 0] } as const;
const free = { shape: rates, energy: { kind: "free" } } as const;
const drive = (target: number, accel = 1) => ({ kind: "driven", target, accel }) as const;
const force = (normal: number, target: number): Intent => ({ shape: { kind: "forces", normal, lateral: 0, roll: 0 }, energy: drive(target) });
const verdict = (id: string, result: ReturnType<typeof evaluateRide>, endTick: number, refusal?: Refusal) => {
    const { header } = result.trajectory;
    check(id, "verdict", { endTick: header.endTick, count: header.count, reason: header.endReason, refusal: result.refusal,
        published: !!result.ride }, { endTick, count: endTick + 1, reason: refusal?.reason ?? "complete", refusal, published: endTick > 0 });
};

test("force closure compares speed magnitude inclusively and discriminant inclusively", () => {
    for (const sign of [1, -1]) {
        const below = 5 - 2 ** -50, above = 5 + 2 ** -50;
        verdict(`force-floor ${sign} below`, evaluateRide(source(sign * below, [force(1, sign * below)])), 0,
            { lane: "forces", quantity: "speed magnitude", tick: 0, reason: "unsatisfiable", need: 5, have: below });
        for (const speed of [5, above]) verdict(`force-floor ${sign} ${speed}`, evaluateRide(source(sign * speed, [force(1, sign * speed)])), 1);
    }
    // g=8, v=8, h=1: D = 64 - 32(n-1). At n=3, D=0.
    const step = 2 ** -51;
    for (const normal of [3 - step, 3]) verdict(`discriminant ${normal}`, evaluateRide(source(8, [force(normal, 8)], { heartToCom: 1 })), 1);
    verdict("negative discriminant", evaluateRide(source(8, [force(3 + step, 8)], { heartToCom: 1 })), 0,
        { lane: "forces", quantity: "normal discriminant", tick: 0, reason: "unsatisfiable", need: 0, have: -(2 ** -46) });
});

test("force lateral guard is reachable through overflow, not a finite zero denominator", () => {
    // A nonnegative finite D at nonzero v implies v*(v - h*pitch)
    // = |v|*(|v| + sqrt(D))/2 > 0. Here D and the pitch numerator
    // overflow, so pitch becomes NaN before even attempting to solve yaw.
    verdict("lateral-nonfinite", evaluateRide(source(8, [force(-2e307, 8)], { heartToCom: 1e308 })), 0,
        { lane: "forces", quantity: "lateral denominator × speed", tick: 0, reason: "unsatisfiable", need: 0, have: NaN });
});

test("geometry requires an exact driven forward cruise", () => {
    const shape = { kind: "geometry", radiansPerMeter: [0, 0, 0] } as const;
    verdict("geometry cruise", evaluateRide(source(1, [{ shape, energy: drive(1) }])), 1);
    for (const [speed, energy] of [[0, drive(0)], [-1, drive(-1)], [1, drive(1 + Number.EPSILON)], [1, free.energy]] as const)
        check("geometry guard", `${speed} ${JSON.stringify(energy)}`, diagnostic(() => evaluateRide(source(speed, [{ shape, energy }]))),
            "geometry: only driven forward cruise is supported");
});

test("off-grid driven target uses the last tick's reduced acceleration", () => {
    const id = "off-grid ramp";
    const intent = { shape: rates, energy: drive(2.25) };
    const result = evaluateRide(source(1, [intent, intent, intent]));
    verdict(id, result, 3);
    // Trapezoidal areas (1+2)/2, (2+2.25)/2, 2.25 over unit ticks.
    const velocities = [1, 2, 2.25, 2.25], stations = [0, 1.5, 3.625, 5.875], accelerations = [1, 1, 0.25, 0];
    for (const [label, trajectory] of [["policy", result.trajectory], ["published", result.ride!.trajectory()]] as const) {
        for (const [i, distance] of stations.entries()) {
            check(id, `${label}.rows.${i}`, tickAt(trajectory, i), {
                position: [0, 0, i ? -distance : 0], distance, speed: velocities[i], a: accelerations[i],
                omega: [0, 0, 0], rotation: [0, 0, 0, 1],
            });
        }
    }
});

test("level rolling loss balances work and the zero-speed root stalls", () => {
    const friction = 0.125;
    // Level track, unit normal load, no drag. v1 = v0 - mu*g*dt
    // for both heart and rail loss (no rotation, so travel is identical).
    for (const heartToRail of [undefined, -1]) {
        const id = `free roll ${heartToRail}`;
        for (const v0 of [1.25, 2, -2]) {
            const result = evaluateRide(source(v0, [free], { friction, ...(heartToRail === undefined ? {} : { heartToRail }) }));
            verdict(id, result, 1);
            const end = tickAt(result.trajectory, 1);
            const v1 = v0 - Math.sign(v0) * friction * constants.g;
            const s = (v1 + v0) / 2;
            check(id, `${v0}.speed`, end.speed, v1);
            check(id, `${v0}.distance`, end.distance, s);
            check(id, `${v0}.work`, (end.speed ** 2 - v0 ** 2) / 2, -friction * constants.g * Math.abs(s));
        }
    }
    for (const v0 of [0.75, 1]) verdict(`free stop ${v0}`, evaluateRide(source(v0, [free], { friction })), 0,
        { lane: "energy", reason: "stalled", tick: 0, need: 0, have: v0 - 1 });
});

test("constant pitch integrates a circular arc in the declared frame", () => {
    const id = "circle";
    const intent: Intent = { shape: { kind: "rates", omega: [1, 0, 0] }, energy: drive(2) };
    const result = evaluateRide(source(2, [intent]));
    verdict(id, result, 1);
    for (const [label, t] of [["policy", result.trajectory], ["wasm", result.ride!.trajectory()]] as const) {
        const end = tickAt(t, 1);
        // R = v/omega = 2; after 1 rad, displacement is (0, R(1-cos 1), -R sin 1).
        // Both nonzero components have magnitude below 2, so half a final f32
        // ULP is at most 2^-24. Add the independent unpacked step allowance.
        check(id, `${label}.x`, end.position[0], 0);
        for (const [axis, value] of [[1, 2 * (1 - Math.cos(1))], [2, -2 * Math.sin(1)]] as const)
            compare(id, `${label}.position.${axis}`, end.position[axis], { kind: "scalar", value, bound: 2 ** -24 + 1e-9 });
    }
});
