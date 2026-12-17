import { beforeAll, test } from "bun:test";
import { check } from "../../oracle/rust-core/compare";
import { checkOrder, error, flat, helix, initial, inputsAt, truth, varying, varyingBounds } from "../../oracle/rust-core/rk4";
import { createRide } from "../../src/trajectory/execution";
import type { Input, State } from "../../src/trajectory/integrator";
import { compareTrace, nativeTrace, type Trace } from "./trace";

// A cold release build does not belong in the first trace's 250 ms budget.
beforeAll(() => {
    const build = Bun.spawnSync(["cargo", "build", "--locked", "--release", "--example", "march_trace"], {
        cwd: `${import.meta.dir}/../../src/trajectory/kernel`, stderr: "inherit",
    });
    check("native", "release march build exit code", build.exitCode, 0);
}, 30_000);

const roundoff = 1e-9;
const uniform = (bound: number) => Array<number>(9).fill(bound);

function wasmTrace(state: State, inputs: readonly Input[], rate: number): Trace {
    const ride = createRide({
        chunk: 1, ticks: inputs.length + 1, poses: 128, rate,
        constants: { g: 8, heartToCom: 0, friction: 0, drag: 0, mass: 1 },
    });
    ride.setInitial(state);
    ride.setInputs(inputs);
    ride.march();
    // Each boundary is the full f64 state from the production WASM march;
    // the packed trajectory would hide errors below binary32 precision.
    const { count, endTick } = ride.trajectory().header;
    check("wasm", "endTick", endTick, inputs.length);
    check("wasm", "count", count, inputs.length + 1);
    const bounds = ride.boundaries();
    return Array.from({ length: count }, (_, i) => Array.from(bounds.subarray(i * 9, (i + 1) * 9)));
}

function compareTargets(
    name: string, state: State, inputs: readonly Input[], rate: number,
    expected: Trace, boundsAt: (tick: number) => readonly number[],
) {
    const native = nativeTrace(state, inputs, rate);
    const wasm = wasmTrace(state, inputs, rate);
    compareTrace(`native ${name}`, native, expected, boundsAt, true);
    compareTrace(`wasm ${name}`, wasm, expected, boundsAt, true);
    // The two builds evaluate the same f64 transition with the same libm
    // and operation order. Require identical values on these fixtures (not
    // a cross-platform ABI promise). This also compares the quaternion sign.
    compareTrace(`wasm vs native ${name}`, wasm, native, () => uniform(0));
    return { native, wasm };
}

const rate = 128, dt = 1 / rate;
const start: State = { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 3, distance: 0 };
const straightStart: State = { position: [1, 2, 3], rotation: [0, 1, 0, 0], speed: 3, distance: 8 };
const analytic = (fn: (t: number) => number[]) => Array.from({ length: rate + 1 }, (_, tick) => fn(tick * dt));
const held = (omega: Input["omega"], a: number) => Array<Input>(rate).fill({ omega, a });

// Same closed forms as the native analytic fixtures; feed each sequence to
// both release targets rather than comparing independent runs of the fixtures.
test("release targets: straight with an acceleration handoff", () => {
    const inputs = Array.from({ length: rate }, (_, tick): Input => ({ omega: [0, 0, 0], a: tick < rate / 2 ? 2 : -1 }));
    compareTargets("straight", straightStart, inputs, rate, analytic(t => {
        const u = t - 0.5;
        const travel = u <= 0 ? 3 * t + t*t : 1.75 + 4*u - 0.5*u*u;
        return flat({ ...straightStart, position: [1, 2, 3 + travel], speed: u <= 0 ? 3 + 2*t : 4 - u, distance: 8 + travel });
    }), () => uniform(0));
});

for (const a of [0, 2]) {
    const name = a === 0 ? "circle" : "accelerating turn";
    test(`release targets: ${name}`, () => {
        compareTargets(name, start, held([0, 1, 0], a), rate, analytic(t => {
            const v = 3 + a*t;
            return [v*Math.cos(t) - 3 - a*Math.sin(t), 0, -v*Math.sin(t) + a*(1 - Math.cos(t)),
                0, Math.sin(t/2), 0, Math.cos(t/2), v, 3*t + 0.5*a*t*t];
        }), tick => {
            const position = roundoff + tick * a * dt ** 3 / 12;
            return uniform(roundoff).fill(position, 0, 3);
        });
    });
}

test("release targets: analytic helix", () => {
    compareTargets("helix", start, held([0, 0.6, 0.8], 0), rate, analytic(t => {
        const s = Math.sin(t/2);
        return [1.8*(Math.cos(t) - 1), 1.44*(t - Math.sin(t)), -1.92*t - 1.08*Math.sin(t),
            0, 0.6*s, -0.8*s, Math.cos(t/2), 3, 3*t];
    }), () => uniform(roundoff));
});

test("release targets: constant helix against independent RK4 at each tick", () => {
    compareTargets("RK4 helix", initial, inputsAt(helix, 100), 100, truth(helix, 100), () => uniform(roundoff));
});

test("release targets: varying intent against independent RK4 at each tick and second-order convergence", () => {
    const oracle = truth(varying, 400);
    const errors = { native: [] as number[], wasm: [] as number[] };
    for (const hz of [100, 200, 400]) {
        const expected = oracle.filter((_, tick) => tick % (400 / hz) === 0);
        const traces = compareTargets(`RK4 varying ${hz} Hz`, initial, inputsAt(varying, hz), hz,
            expected, tick => varyingBounds(hz, tick / hz));
        for (const target of ["native", "wasm"] as const) {
            errors[target].push(error(traces[target].at(-1)!, expected.at(-1)!));
        }
    }
    checkOrder("native RK4", errors.native);
    checkOrder("wasm RK4", errors.wasm);
});
