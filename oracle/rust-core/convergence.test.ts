import { test } from "bun:test";
import { adapter } from "./adapter";
import { check, compare } from "./compare";
import { align, checkOrder, duration, error, fields, helix, initial, inputsAt, truth, varying, varyingBounds, type Signal } from "./rk4";

const constants = { g: 8, heartToCom: 0, friction: 0, drag: 0, mass: 1 };

function marchAt(signal: Signal, rate: number) {
    const endTick = duration * rate;
    // One-row chunks expose the unpacked terminal state. Do not read f32
    // output for convergence: quantization can dominate the finest error.
    const ride = adapter.createRide({ chunk: 1, ticks: endTick + 1, poses: 128, rate, constants });
    ride.setInitial(initial);
    ride.setInputs(inputsAt(signal, rate));
    ride.march();
    check("rk4", `${rate}.endTick`, ride.trajectory().header.endTick, endTick);
    return Array.from(ride.boundaries().subarray(endTick * 9, (endTick + 1) * 9));
}

test("resolved march agrees with independent RK4 on a helix and converges at order two on varying intent", () => {
    compare("rk4", "constant endpoint", error(marchAt(helix, 100), truth(helix, 1).at(-1)!), {
        kind: "scalar", value: 0, bound: 1e-9,
    });
    const expected = truth(varying, 1).at(-1)!;
    const errors = [100, 200, 400].map(rate => {
        const actual = marchAt(varying, rate);
        const bounds = varyingBounds(rate, duration);
        for (const [i, x] of align(actual, expected).entries()) {
            compare("rk4", `varying.${rate}.${fields[i]}`, x, { kind: "scalar", value: expected[i], bound: bounds[i] });
        }
        return error(actual, expected);
    });
    checkOrder("rk4", errors);
});
