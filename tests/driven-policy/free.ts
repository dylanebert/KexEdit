import type { State } from "../../src/trajectory/integrator";
import type { Intent } from "../../src/trajectory/policies";
import type { RideConstants } from "../../src/trajectory/trajectory";
import { check, compare } from "../../oracle/rust-core/compare";
import { constants, drive, rate, straight, type Trace } from "./cases";
import pinned from "./free-prefix.json";

const rates = (pitch = 0, yaw = 0, roll = 0) => ({ kind: "rates", omega: [pitch, yaw, roll] } as const);
const coast = (shape: Intent["shape"] = rates()): Intent => ({ shape, energy: { kind: "free" } });
const driven = (target: number): Intent => ({ shape: rates(), energy: drive(target) });
const forces = { kind: "forces", normal: 1, lateral: 0, roll: 0 } as const;
const bank = (speed: number, angle: number): State => ({
    ...straight(speed), rotation: [0, 0, -Math.sin(angle / 2), Math.cos(angle / 2)],
});
const slope: State = { ...straight(0), rotation: [0.5, 0, 0, Math.sqrt(0.75)] };

type FreeCase = { id: string; initial: State; intents: Intent[]; constants?: RideConstants; rate?: number; rollWork?: true; exact?: true };
const coulombThreshold = ([
    ["below", 97.45551866148993], ["at", 97.45551866148995], ["above", 97.45551866148996],
] as const).map(([side, friction]): FreeCase => ({
    id: `Coulomb threshold ${side}`, rate: 100, initial: straight(1),
    intents: [coast(rates(0, 0.23, 0))], constants: { ...constants, g: 1, friction }, exact: true,
}));
export const freeCases: FreeCase[] = [
    ...coulombThreshold,
    { id: "level rest stalls before input", initial: straight(-0), intents: [coast(), driven(1)] },
    { id: "downhill launches backward from rest", initial: slope, intents: [coast(), coast()] },
    { id: "uphill stalls after accepted tick", initial: { ...slope, speed: 5 }, intents: [coast(), coast(), driven(1)] },
    { id: "rising COM has no real root", initial: bank(1, 1), intents: [coast(rates(0, 0, -2)), driven(1)],
        constants: { ...constants, heartToCom: 1 } },
    { id: "falling COM selects the smaller forward root", initial: bank(0.25, 0.75),
        intents: [coast(rates(1, 0, 1))],
        constants: { ...constants, heartToCom: 1, heartToRail: -0.5, friction: 0.0625 } },
    { id: "rail loss has no moving root", initial: straight(1), intents: [coast(rates(0, 0, 1)), driven(1)],
        constants: { ...constants, friction: 1, heartToRail: -2 } },
    ...([undefined, 0, -1.5] as const).map((heartToRail): FreeCase => ({
        id: `banking work with rail ${heartToRail}`, initial: bank(7, 0),
        intents: Array.from({ length: 8 }, () => coast(rates(0, 0, 0.25))),
        constants: { ...constants, heartToCom: -0.75, heartToRail, mass: 4, friction: 0.125, drag: 0.25 },
        rollWork: true,
    })),
    { id: "drive through reversal then coast backward", initial: straight(0.25),
        intents: [coast(), driven(-0.25), coast(), coast()],
        constants: { ...constants, friction: 0.015625, drag: 0.125 } },
    { id: "geometry to free forces to driven to force refusal", initial: straight(5.25), intents: [
        { shape: { kind: "geometry", radiansPerMeter: [0, 0, 0] }, energy: drive(5.25) },
        coast(forces), driven(4.75), coast(forces), driven(6),
    ], constants: { ...constants, friction: 0.0625 } },
    { id: "force floor precedes energy at rest", initial: straight(0), intents: [coast(forces), driven(6)] },
];

// On level pure roll the heart stays horizontal. The COM height is h cos(roll),
// and the magnitude of the heart's transverse load is exactly g. The midpoint
// rail velocity adds a lateral component orthogonal to heart travel. Use the
// prescribed angles and the accepted end speeds, not the energy solver's roots.
export function verifyRollWork(id: string, fixture: FreeCase, states: Trace["states"]) {
    const { g, mass, heartToCom, heartToRail = 0, friction, drag } = fixture.constants!;
    let total = 0;
    for (let i = 1; i < states.length; i++) {
        const v0 = states[i - 1].speed, v1 = states[i].speed;
        const travel = (v0 + v1) / (2 * rate);
        const height = heartToCom * (Math.cos(i / 8) - Math.cos((i - 1) / 8));
        const rail = Math.hypot(travel, heartToRail / (4 * rate));
        const work = -g * height - friction * g * rail - drag / mass * v0 * v1 * travel;
        const kinetic = (v1 ** 2 - v0 ** 2) / 2;
        // At speeds under 8 m/s and angles under 1 rad, the absolute budget
        // allows 128 binary64 ulps of 64 J/kg per tick (including root residual).
        const bound = 2 ** -40;
        compare(id, `tick ${i} work balance`, kinetic, { kind: "scalar", value: work, bound });
        total += work;
        compare(id, `tick ${i} cumulative work`, (v1 ** 2 - states[0].speed ** 2) / 2,
            { kind: "scalar", value: total, bound: i * bound });
    }
}

export function verifyFree(id: string, fixture: FreeCase, actual: Trace) {
    if (fixture.rollWork) verifyRollWork(id, fixture, actual.states);
    check(id, "diagnostic", actual.diagnostic, undefined);
    const { inputs, states, refusal } = pinned[fixture.id as keyof typeof pinned];
    const row = (prefix: string, values: readonly number[], expected: readonly (number | string)[]) => {
        check(id, `${prefix} width`, values.length, expected.length);
        values.forEach((value, i) => {
            const want = expected[i];
            if (typeof want === "string" || want === 0 || (fixture.exact && (prefix === "refusal.have" || prefix.startsWith("input") || i === 7))) {
                check(id, `${prefix}[${i}]`, value, want === "-0" ? -0 : want);
            } else {
                // Short, unpacked, well-scaled cases (at most eight accepted ticks).
                // Allow 2^16 roundoff units at unit scale for root/rotation rounding
                // and propagation, well below the inventory's analytic step bound.
                compare(id, `${prefix}[${i}]`, value, { kind: "scalar", value: want, bound: 2 ** -36 });
            }
        });
    };
    check(id, "inputs.length", actual.inputs.length, inputs.length);
    actual.inputs.forEach(({ omega, a }, i) => row(`input[${i}]`, [...omega, a], inputs[i]));
    check(id, "states.length", actual.states.length, states.length);
    actual.states.forEach(({ position, rotation, speed, distance }, i) =>
        row(`state[${i}]`, [...position, ...rotation, speed, distance], states[i]));
    const { have, ...details } = refusal ?? {};
    const { have: actualHave, ...actualDetails } = actual.refusal ?? {};
    check(id, "refusal", actualDetails, details);
    if (have !== undefined) row("refusal.have", [actualHave!], [have]);
}
