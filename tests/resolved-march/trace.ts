import type { Input, State } from "../../src/trajectory/integrator";
import { align, fields, flat } from "../../oracle/rust-core/rk4";
import { check, compare } from "../../oracle/rust-core/compare";

export type Trace = readonly (readonly number[])[];

export function compareTrace(
    caseId: string, actual: Trace, expected: Trace,
    boundsAt: (tick: number) => readonly number[], geometric = false,
) {
    check(caseId, "trace.length", actual.length, expected.length);
    for (const [tick, row] of actual.entries()) {
        const at = `tick ${tick}`;
        check(caseId, `${at} component count`, row.length, fields.length);
        const bounds = boundsAt(tick);
        const values = geometric ? align(row, expected[tick]) : row;
        for (const [j, field] of fields.entries()) {
            compare(caseId, `${at} ${field}`, values[j], { kind: "scalar", value: expected[tick][j], bound: bounds[j] });
        }
    }
}

export function nativeTrace(initial: State, inputs: readonly Input[], rate: number): Trace {
    const result = Bun.spawnSync({
        cmd: ["cargo", "run", "--quiet", "--locked", "--release", "--example", "march_trace"],
        cwd: `${import.meta.dir}/../../src/trajectory/kernel`,
        stdin: new TextEncoder().encode([1 / rate, ...flat(initial), ...inputs.flatMap(({ omega, a }) => [...omega, a])]
            .map(x => Object.is(x, -0) ? "-0" : String(x)).join(" ")),
        stdout: "pipe", stderr: "pipe",
    });
    if (!result.success) throw new Error(`native release march: ${result.stderr.toString()}`);
    return result.stdout.toString().trim().split("\n").map(row => row.trim().split(/\s+/).map(Number));
}