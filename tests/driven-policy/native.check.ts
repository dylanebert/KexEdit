import { beforeAll, test } from "bun:test";
import { resolve } from "node:path";
import type { Input, State } from "../../src/trajectory/integrator";
import { check } from "../../oracle/rust-core/compare";
import { cases, rate, verify } from "./cases";

const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
const binary = resolve(kernel, "target/release/examples/driven_trace");
const format = (n: number) => Object.is(n, -0) ? "-0" : String(n);

beforeAll(() => {
    const result = Bun.spawnSync(["cargo", "build", "--locked", "--release", "--features", "policy-test", "--example", "driven_trace"],
        { cwd: kernel, env: { ...process.env, CARGO_TARGET_DIR: resolve(kernel, "target") }, stdout: "inherit", stderr: "inherit" });
    check("native policy build", "exit code", result.exitCode, 0);
}, 10_000);

for (const fixture of cases) test(`native: ${fixture.id}`, () => {
    const { position, rotation, speed, distance } = fixture.initial;
    const intents = fixture.intents.map(({ shape, energy }) => {
        if (shape.kind === "forces") throw new Error("stage 1 does not trace forces");
        const vector = shape.kind === "rates" ? shape.omega : shape.radiansPerMeter;
        return [shape.kind, ...vector.map(format), energy.kind,
            ...(energy.kind === "driven" ? [format(energy.target), format(energy.accel)] : [])].join(" ");
    });
    const result = Bun.spawnSync([binary], {
        stdin: Buffer.from([[rate, ...position, ...rotation, speed, distance].map(format).join(" "), ...intents].join("\n")),
    });
    const id = `native ${fixture.id}`;
    check(id, "exit code", result.exitCode, 0);
    check(id, "stderr", result.stderr.toString(), "");
    const states: State[] = [], inputs: Input[] = [];
    let diagnostic: string | undefined;
    for (const row of result.stdout.toString().trimEnd().split("\n")) {
        check(id, "row after diagnostic", diagnostic, undefined);
        const [kind, ...fields] = row.split(" ");
        const n = fields.map(Number);
        switch (kind) {
            case "state":
                check(id, "state row width", n.length, 9);
                check(id, "state row tick", states.length, inputs.length);
                states.push({ position: [n[0], n[1], n[2]], rotation: [n[3], n[4], n[5], n[6]], speed: n[7], distance: n[8] });
                break;
            case "input":
                check(id, "input row width", n.length, 4);
                check(id, "input row tick", inputs.length, states.length - 1);
                inputs.push({ omega: [n[0], n[1], n[2]], a: n[3] });
                break;
            case "error":
                // Stage 1 error cases guard their first intent, before the transition.
                check(id, "accepted input count", inputs.length, 0);
                check(id, "state count", states.length, 1);
                diagnostic = fields.join(" ");
                break;
            default: throw new Error(`${id}: unexpected trace row ${row}`);
        }
    }
    verify(id, fixture, diagnostic === undefined ? { inputs, states } : { diagnostic });
});
