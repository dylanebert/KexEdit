import type { Input, State } from "../../src/trajectory/integrator";
import { check, compare } from "./compare";

export type Signal = (t: number) => Input;
export const duration = 2;
export const initial: State = { position: [3, 1, -2], rotation: [0, 0, 0, 1], speed: 10, distance: 0 };
export const fields = ["position.x", "position.y", "position.z", "rotation.x", "rotation.y", "rotation.z", "rotation.w", "speed", "distance"];
export const flat = (s: State) => [...s.position, ...s.rotation, s.speed, s.distance];
export const helix: Signal = () => ({ omega: [0, 0.75, 0.5], a: 0 });
export const varying: Signal = t => ({
    omega: [0.3 * Math.sin(2 * t), 1.2 * Math.cos(1.5 * t), 0.8 * Math.sin(3 * t + 0.4)],
    a: 2 * Math.cos(t),
});
export const inputsAt = (signal: Signal, rate: number) =>
    Array.from({ length: duration * rate }, (_, i) => signal((i + 0.5) / rate));

// Continuous ODE: negative Z column of the rotation matrix, and componentwise
// q-dot with the authored roll sign. No march or producer dependency.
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

function solve(rate: number, checkpoints: number, advance: (state: number[], t: number, h: number) => number[]) {
    const h = 1 / rate, stride = rate / checkpoints;
    if (!Number.isInteger(stride)) throw new Error("oracle checkpoints must land on solver steps");
    let state = flat(initial);
    const trace = [state];
    for (let i = 0; i < duration * rate; i++) {
        state = advance(state, i * h, h);
        if ((i + 1) % stride === 0) trace.push(state);
    }
    return trace;
}

function rk4(signal: Signal, rate: number, checkpoints: number) {
    return solve(rate, checkpoints, (state, t, h) => {
        const shifted = (k: number[], dt: number) => state.map((x, j) => x + dt * k[j]);
        const mid = signal(t + h / 2);
        const a = derivative(state, signal(t));
        const b = derivative(shifted(a, h / 2), mid);
        const c = derivative(shifted(b, h / 2), mid);
        const d = derivative(shifted(c, h), signal(t + h));
        return state.map((x, j) => x + h * (a[j] + 2*b[j] + 2*c[j] + d[j]) / 6);
    });
}

// Independent certification: midpoint-held frame and speed, trapezoidal position.
function midpointTrace(checkpoints: number) {
    return solve(20_000, checkpoints, (state, t, h) => {
        const input = varying(t + h / 2);
        const angle = Math.hypot(...input.omega) * h / 2;
        const k = angle === 0 ? h / 2 : (h / 2) * Math.sin(angle) / angle;
        const [,,, x, b, z, w, v, distance] = state;
        const c = Math.cos(angle);
        const before = derivative(state, input);
        const rotation = [x, b, z, w].map((q, j) => c * q + 2 * k * before[j + 3]);
        const norm = Math.hypot(...rotation);
        const v1 = v + h * input.a;
        const next = [0, 0, 0, ...rotation.map(q => q / norm), v1, distance + h * (v + v1) / 2];
        const after = derivative(next, input);
        for (let j = 0; j < 3; j++) next[j] = state[j] + h * (before[j] + after[j]) / 2;
        return next;
    });
}

export function align(actual: readonly number[], expected: readonly number[]) {
    const sign = actual.slice(3, 7).reduce((dot, x, j) => dot + x * expected[j + 3], 0) < 0 ? -1 : 1;
    return actual.map((x, j) => j >= 3 && j < 7 ? sign * x : x);
}

export function error(actual: readonly number[], expected: readonly number[]) {
    return Math.max(...align(actual, expected).map((x, j) => Math.abs(x - expected[j])));
}

export function truth(signal: Signal, checkpoints: number) {
    const coarse = rk4(signal, 20_000, checkpoints), fine = rk4(signal, 40_000, checkpoints);
    const midpoint = signal === varying ? midpointTrace(checkpoints) : undefined;
    for (let tick = 0; tick < fine.length; tick++) {
        const at = `${signal.name} oracle tick ${tick}`;
        compare(at, "RK4 refinement", error(coarse[tick], fine[tick]), { kind: "scalar", value: 0, bound: 1e-10 });
        if (midpoint) compare(at, "midpoint cross-check", error(midpoint[tick], fine[tick]), { kind: "scalar", value: 0, bound: 5e-7 });
    }
    return fine;
}

// convergence.md derives these bounds for duration T. Substitute prefix time t
// for T; the speed cap still covers the full fixture. No packing allowance.
export function varyingBounds(rate: number, t: number) {
    const W = 1.5, W1 = 3.1, W2 = 8;
    const A = 2, A1 = 2, A2 = 2;
    const V = initial.speed + A * duration;
    const defect = (m: number, d: number, dd: number) => (2 * m * d + dd / 2) / 12;
    const forward = defect(W, W1, W2) * t ** 2 / 2 + W1 * t / 4;
    const travel = A2 * t ** 2 / 48 + A1 * t / 4;
    const position = V * forward + travel + t * A * W / 12;
    const frame = t * defect(W / 2, W1 / 2, W2 / 2);
    return [position, position, position, frame, frame, frame, frame, t * A2 / 24, travel]
        .map(coefficient => coefficient / rate ** 2 + 1e-6);
}

export function checkOrder(caseId: string, errors: number[]) {
    check(caseId, "finest error exceeds oracle resolution", errors[2] > 1e-9, true);
    for (let i = 0; i < 2; i++) {
        compare(caseId, `varying order ${100 << i}/${200 << i}`, Math.log2(errors[i] / errors[i + 1]), {
            kind: "scalar", value: 2, bound: 0.2,
        });
    }
}
