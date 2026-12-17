import { test } from "bun:test";
import type { Input, State } from "../../src/trajectory/integrator";
import { adapter } from "./adapter";
import { check, compare } from "./compare";

const duration = 2;
const initial: State = { position: [3, 1, -2], rotation: [0, 0, 0, 1], speed: 10, distance: 0 };
const constants = { g: 8, heartToCom: 0, friction: 0, drag: 0, mass: 1 };
const flat = (s: State) => [...s.position, ...s.rotation, s.speed, s.distance];
type Signal = (t: number) => Input;

// Continuous kinematic ODE, independent of either march: take the negative Z
// column of the normalized quaternion's rotation matrix and integrate q-dot
// componentwise. The authored positive roll is about -Z.
function derivative(state: number[], { omega: [p, y, r], a }: Input): number[] {
    const [, , , x, b, z, w, v] = state;
    const n = x*x + b*b + z*z + w*w;
    return [
        -2 * (x*z + b*w) * v / n,
        -2 * (b*z - x*w) * v / n,
        (2 * (x*x + b*b) / n - 1) * v,
        (w*p - b*r - z*y) / 2,
        (w*y + z*p + x*r) / 2,
        (-w*r + x*y - b*p) / 2,
        (-x*p - b*y + z*r) / 2,
        a, v,
    ];
}

function rk4(signal: Signal, steps: number) {
    const h = duration / steps;
    let state = flat(initial);
    for (let i = 0; i < steps; i++) {
        const t = i * h;
        const shifted = (k: number[], dt: number) => state.map((x, j) => x + dt * k[j]);
        const mid = signal(t + h / 2);
        const a = derivative(state, signal(t));
        const b = derivative(shifted(a, h / 2), mid);
        const c = derivative(shifted(b, h / 2), mid);
        const d = derivative(shifted(c, h), signal(t + h));
        state = state.map((x, j) => x + h * (a[j] + 2*b[j] + 2*c[j] + d[j]) / 6);
    }
    return state;
}

function marchAt(signal: Signal, rate: number) {
    const endTick = duration * rate;
    // One-row chunks expose the unpacked terminal state. Do not read f32
    // output for convergence: quantization can dominate the finest error.
    const ride = adapter.createRide({ chunk: 1, ticks: endTick + 1, poses: 128, rate, constants });
    ride.setInitial(initial);
    ride.setInputs(Array.from({ length: endTick }, (_, i) => signal((i + 0.5) / rate)));
    ride.march();
    check("rk4", `${rate}.endTick`, ride.trajectory().header.endTick, endTick);
    return Array.from(ride.boundaries().subarray(endTick * 9, (endTick + 1) * 9));
}

function error(a: number[], b: number[]) {
    const sign = a.slice(3, 7).reduce((dot, x, j) => dot + x * b[j + 3], 0) < 0 ? -1 : 1;
    return Math.max(...b.map((x, j) => Math.abs(x - a[j] * (j >= 3 && j < 7 ? sign : 1))));
}

const helix: Signal = () => ({ omega: [0, 0.75, 0.5], a: 0 });
const varying: Signal = t => ({
    omega: [0.3 * Math.sin(2 * t), 1.2 * Math.cos(1.5 * t), 0.8 * Math.sin(3 * t + 0.4)],
    a: 2 * Math.cos(t),
});

test("resolved march agrees with independent RK4 on a helix and converges at order two on varying intent", () => {
    const near = (field: string, actual: number, value: number, bound: number) =>
        compare("rk4", field, actual, { kind: "scalar", value, bound });
    // Confirm RK4 step refinement before comparing the candidate. This is
    // separate from the march's 100/200/400 Hz refinement.
    const truth = (name: string, signal: Signal) => {
        const coarse = rk4(signal, 20_000), fine = rk4(signal, 40_000);
        near(`${name}.oracle refinement`, error(coarse, fine), 0, 1e-10);
        return fine;
    };
    near("constant endpoint", error(marchAt(helix, 100), truth("constant", helix)), 0, 1e-9);
    const expected = truth("varying", varying);
    const errors = [100, 200, 400].map(rate => error(marchAt(varying, rate), expected));
    check("rk4", "finest error exceeds oracle resolution", errors[2] > 1e-9, true);
    for (let i = 0; i < 2; i++) near(`varying order ${100 << i}/${200 << i}`, Math.log2(errors[i] / errors[i + 1]), 2, 0.2);
});
