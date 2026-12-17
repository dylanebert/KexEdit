import { expect, test } from "bun:test";
import { compareTrace } from "./trace";

for (const target of ["native", "wasm"]) {
    test(`${target}: an intermediate error with the correct endpoint names the tick and component`, () => {
        const expected = Array.from({ length: 3 }, (_, tick) => [0, 0, -tick, 0, 0, 0, 1, 1, tick]);
        const actual = expected.map(row => row.slice());
        actual[1][5] = -0.125;
        expect(() => compareTrace(`${target} straight`, actual, expected, () => Array(9).fill(1e-9)))
            .toThrow(`${target} straight tick 1 rotation.z: expected 0 ± 1e-9, got -0.125`);
    });
}
