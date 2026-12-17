import type { Input, State } from "../../src/trajectory/integrator";
import type { Intent, Refusal } from "../../src/trajectory/policies";
import { check, compare } from "../../oracle/rust-core/compare";

export const rate = 2;
export const constants = { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 };
const omega = [0, 0, 0] as const;
const rates = { kind: "rates", omega } as const;
const geometry = { kind: "geometry", radiansPerMeter: [0.25, 0.5, -0.5] } as const;
export const drive = (target: number) => ({ kind: "driven", target, accel: 1 }) as const;
export const straight = (speed: number, distance = 0): State => ({
    position: [0, 0, distance === 0 ? 0 : -distance], rotation: [0, 0, 0, 1], speed, distance,
});

export type Trace = { inputs: readonly Input[]; states: readonly State[]; refusal?: Refusal; diagnostic?: string };
export type Case = { id: string; initial: State; intents: Intent[]; constants?: typeof constants } & (
    | { diagnostic: string; inputs?: never; states?: never }
    | (Trace & { curved?: true })
);

const speeds = [1, 1.5, 2, 2.125, 2.125, 1.625, 1.375, 1.375];
// Piecewise-linear speed: each area is the sum of the bounding speeds times 1/4 s.
const distances = [0, 0.625, 1.5, 2.53125, 3.59375, 4.53125, 5.28125, 5.96875];
const ramp: Case = {
    id: "off-grid ramp and brake", initial: straight(1),
    intents: speeds.slice(1).map((_, i) => ({ shape: rates, energy: drive(i < 4 ? 2.125 : 1.375) })),
    inputs: [1, 1, 0.25, 0, -1, -0.5, 0].map(a => ({ omega, a })),
    states: speeds.map((v, i) => straight(v, distances[i])),
};

const cruiseRate = [0.5, 1, -1] as const;
// Body angular velocity [1/2, 1, 1] has magnitude 3/2 and axis n=(1,2,2)/3.
// Integrate Rodrigues' formula with F=(0,0,-1), n×F=(-2,1,0)/3,
// and n(n·F)=(-2,-4,-4)/9. Orientation is the corresponding axis-angle.
function helix(tick: number): State {
    if (tick === 0) return straight(2);
    const t = tick / rate, angle = 1.5 * t;
    const along = [-2/9, -4/9, -4/9], cross = [-2/3, 1/3, 0];
    const s = Math.sin(angle) / 1.5, c = (1 - Math.cos(angle)) / 1.5;
    const d = Math.sin(angle / 2) / 3;
    return {
        position: [0, 1, 2].map(i => 2 * (along[i] * (t - s) + cross[i] * c - (i === 2 ? s : 0))) as [number, number, number],
        rotation: [d, 2*d, 2*d, Math.cos(angle / 2)], speed: 2, distance: 2 * t,
    };
}

const cruise = ([geometry, { kind: "rates", omega: cruiseRate }] as const).map((shape): Case => ({
    id: `${shape.kind} helix`, initial: straight(2),
    intents: [0, 1, 2].map(() => ({ shape, energy: drive(2) })),
    inputs: [0, 1, 2].map(() => ({ omega: cruiseRate, a: 0 })),
    states: [0, 1, 2, 3].map(helix), curved: true,
}));

const diagnostic = "geometry: only driven forward cruise is supported";
const guards = ([
    ["zero", 0, drive(0)], ["reverse", -1, drive(-1)], ["infinite", Infinity, drive(Infinity)],
    ["NaN", NaN, drive(NaN)], ["one ULP off", 1, drive(1 + Number.EPSILON)], ["free", 1, { kind: "free" }],
] as const).map(([label, speed, energy]): Case => ({
    id: `geometry guard ${label}`, initial: straight(speed), intents: [{ shape: geometry, energy }], diagnostic,
}));

const varyingLimits: Case = {
    id: "successive driven limits bind",
    initial: straight(1),
    intents: [0.5, 1.5].map(accel => ({ shape: rates, energy: { kind: "driven", target: 3, accel } })),
    inputs: [0.5, 1.5].map(a => ({ omega, a })),
    // The half-second intervals cover (1+1.25)/4 and (1.25+2)/4 m.
    states: [straight(1), straight(1.25, 0.5625), straight(2, 1.375)],
};

const afterCapture: Case = {
    id: "geometry reads captured tick-start speed",
    initial: straight(1),
    intents: [
        { shape: rates, energy: drive(1.25) },
        { shape: { kind: "geometry", radiansPerMeter: [0, 0, 0.5] }, energy: drive(1.25) },
    ],
    inputs: [{ omega, a: 0.5 }, { omega: [0, 0, 0.625], a: 0 }],
    // Pure roll leaves forward unchanged. The quaternion half-angle is
    // (1.25 m/s)(0.5 rad/m)(0.5 s)/2; positive roll rotates about local −Z.
    states: [straight(1), straight(1.25, 0.5625), {
        ...straight(1.25, 1.1875), rotation: [0, 0, -Math.sin(0.15625), Math.cos(0.15625)],
    }],
    curved: true,
};

const signedZero: Case = {
    id: "signed-zero target", initial: straight(0),
    intents: [{ shape: rates, energy: drive(-0) }],
    inputs: [{ omega, a: -0 }], states: [straight(0), straight(0)],
};

export const cases = [ramp, varyingLimits, afterCapture, signedZero, ...cruise, ...guards];

export function verify(id: string, fixture: Case, actual: Trace) {
    check(id, "diagnostic", actual.diagnostic, fixture.diagnostic);
    const refusal = fixture.states ? fixture.refusal : undefined;
    check(id, "refusal.tick", actual.refusal?.tick, refusal?.tick);
    check(id, "refusal", actual.refusal, refusal);
    if (!fixture.states) {
        check(id, "inputs.length", actual.inputs.length, 0);
        check(id, "states", actual.states, [fixture.initial]);
        return;
    }
    check(id, "inputs.length", actual.inputs.length, fixture.inputs.length);
    fixture.inputs.forEach((input, i) => check(id, `input[${i}]`, actual.inputs[i], input));
    check(id, "states.length", actual.states.length, fixture.states.length);
    fixture.states.forEach((state, i) => {
        const field = `state[${i}]`;
        if (!fixture.curved) return check(id, field, actual.states[i], state);
        const { position, rotation, ...scalars } = actual.states[i];
        check(id, field, scalars, { speed: state.speed, distance: state.distance });
        // Inventory's unpacked analytic step bound. The rotating ticks have
        // constant speed and angular rate, so their analytic chords are exact
        // in real arithmetic. No f32 packing is compared here.
        position.forEach((value, j) => compare(id, `${field}.position[${j}]`, value,
            { kind: "scalar", value: state.position[j], bound: 1e-9 }));
        compare(id, `${field}.rotation`, rotation,
            { kind: "quaternion", value: state.rotation, bound: 1e-9, normalize: false });
    });
}
