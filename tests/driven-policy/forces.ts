import type { Intent, Refusal } from "../../src/trajectory/policies";
import { constants, drive, straight, type Case } from "./cases";

const force = (target: number, normal = 1, lateral = 0, roll = 0): Intent => ({
    shape: { kind: "forces", normal, lateral, roll }, energy: drive(target),
});
const offset = { ...constants, heartToCom: 1 };
const refusal = (quantity: Extract<Refusal, { lane: "forces" }>["quantity"], have: number, tick = 0, need = 0): Refusal => ({
    reason: "unsatisfiable", lane: "forces", quantity, tick, need, have,
});
const below = 5 - 2 ** -50;
const floor = [1, -1].flatMap(sign => [below, 5, 5 + 2 ** -50].map((magnitude): Case => {
    const v = sign * magnitude, initial = straight(v);
    return {
        id: `force-floor ${sign} ${magnitude}`, initial,
        // Below the floor the normal discriminant would also fail, even
        // before consulting the deliberately out-of-slice free energy intent.
        intents: magnitude === below ? [{ ...force(v, 4), energy: { kind: "free" } }] : [force(v)],
        ...(magnitude === below ? { constants: offset, inputs: [], states: [initial], refusal: refusal("speed magnitude", below, 0, 5) }
            : { inputs: [{ omega: [sign < 0 ? -0 : 0, sign < 0 ? -0 : 0, 0], a: 0 }], states: [initial, straight(v, v / 2)] }),
    };
}));

const initial = straight(8);
const prefix: Case = {
    id: "force refusal after accepted prefix", initial: straight(5),
    intents: [force(4.5), force(8), force(8)],
    inputs: [{ omega: [0, 0, 0], a: -1 }], states: [straight(5), straight(4.5, 2.375)],
    refusal: refusal("speed magnitude", 4.5, 1, 5),
};

// At v=8, h=1, level and unrolled, the COM normal acceleration is
// 8*p - p². Its maximum is 16 at p=4. One ULP of normal load from
// n=3 shifts (p-4)² by 8 * 2^-51 = 2^-48.
const discriminant = [3 - 2 ** -51, 3].map((normal): Case => {
    const pitch = normal === 3 ? 4 : 4 - 2 ** -24;
    const theta = pitch / 2, radius = 8 / pitch;
    return { id: `force discriminant ${normal}`, initial, constants: offset, intents: [force(8, normal)],
        inputs: [{ omega: [pitch, 0, 0], a: 0 }], curved: true,
        states: [initial, { ...straight(8, 4), position: [0, radius * (1 - Math.cos(theta)), -radius * Math.sin(theta)],
            rotation: [Math.sin(theta / 2), 0, 0, Math.cos(theta / 2)] }],
    };
});

const yaw: Case = {
    id: "force lateral circular arc", initial, intents: [force(8, 1, -2)], curved: true,
    // At the heart, lateral acceleration 16 m/s² gives radius v²/16=4 m.
    // Positive yaw rotates forward toward -X; the half-second turn is 1 rad.
    inputs: [{ omega: [0, 2, 0], a: 0 }], states: [initial, {
        ...straight(8, 4), position: [-4 * (1 - Math.cos(1)), 0, -4 * Math.sin(1)],
        rotation: [0, Math.sin(0.5), 0, Math.cos(0.5)],
    }],
};
const roll: Case = {
    id: "force COM roll load", initial, constants: offset, intents: [force(8, 0.5, 0, 2)], curved: true,
    // Centripetal acceleration of the offset COM is -h*roll² = -4 m/s².
    // That accounts for the entire reduction from 1 to 0.5 g without pitch.
    inputs: [{ omega: [0, 0, 2], a: 0 }], states: [initial, {
        ...straight(8, 4), rotation: [0, 0, -Math.sin(0.5), Math.cos(0.5)],
    }],
};

// This banked frame maps local (X,Y,Z) to world (Y,Z,X), so the
// upward gravity compensation is entirely local +X. With no roll,
// the COM velocity along forward is v-h*p. At p=2 and yaw=1 this
// gives normal acceleration 2*(8-2)=12 and lateral acceleration -6.
// Adding gravity compensation gives loads 12/8 and (8-6)/8.
const banked: Case = (() => {
    const start = { ...initial, rotation: [0.5, 0.5, 0.5, 0.5] as const };
    const k = Math.sqrt(5), theta = k / 2;
    // Local forward is perpendicular to the rotation axis (2,1,0)/k.
    // The axis cross forward maps to world (0,-1,2)/k. Integrate the
    // sine and cosine components over the half-second circular arc.
    const bend = 8 * (1 - Math.cos(theta)) / 5;
    const c = Math.cos(theta / 2), s = Math.sin(theta / 2) / k;
    return {
        id: "banked force with COM offset", initial: start, constants: offset,
        intents: [force(8, 1.5, 0.25)], curved: true,
        inputs: [{ omega: [2, 1, 0], a: 0 }], states: [start, {
            speed: 8, distance: 4, position: [-8 * Math.sin(theta) / k, -bend, 2 * bend],
            // Initial quaternion times the local axis-angle increment.
            rotation: [(c+s)/2, (c+3*s)/2, (c-s)/2, (c-3*s)/2],
        }],
    };
})();

export const forceCases: Case[] = [...floor, prefix, ...discriminant, yaw, roll, banked,
    { id: "force negative discriminant", initial, constants: offset, intents: [force(8, 3 + 2 ** -51)],
        inputs: [], states: [initial], refusal: refusal("normal discriminant", -(2 ** -46)) },
    { id: "force discriminant overflow", initial, constants: { ...offset, heartToCom: 1e308 }, intents: [force(8, 4)],
        inputs: [], states: [initial], refusal: refusal("normal discriminant", -Infinity),
        diagnostic: "normal discriminant: nonfinite refusal values (need 0, have -Infinity)" },
    { id: "force lateral overflow", initial, constants: { ...offset, heartToCom: 1e308 }, intents: [force(8, -2e307)],
        inputs: [], states: [initial], refusal: refusal("lateral denominator × speed", NaN),
        diagnostic: "lateral denominator × speed: nonfinite refusal values (need 0, have NaN)" },
];
