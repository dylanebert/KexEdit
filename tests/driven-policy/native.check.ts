import { beforeAll, test } from "bun:test";
import { resolve } from "node:path";
import type { Input, State } from "../../src/trajectory/integrator";
import type { RideConstants } from "../../src/trajectory/trajectory";
import { check } from "../../oracle/rust-core/compare";
import { cases, constants, rate, verify } from "./cases";
import type { Refusal } from "../../src/trajectory/policies";
import { forceCases } from "./forces";
import { freeCases, verifyFree } from "./free";

const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
const binary = resolve(kernel, "target/release/examples/driven_trace");
const format = (n: number) => Object.is(n, -0) ? "-0" : String(n);

beforeAll(() => {
    const result = Bun.spawnSync(["cargo", "build", "--locked", "--release", "--features", "policy-test", "--example", "driven_trace"],
        { cwd: kernel, env: { ...process.env, CARGO_TARGET_DIR: resolve(kernel, "target") }, stdout: "inherit", stderr: "inherit" });
    check("native policy build", "exit code", result.exitCode, 0);
}, 10_000);

function trace(fixture: (typeof cases | typeof freeCases)[number], sampleRate = rate) {
    const { position, rotation, speed, distance } = fixture.initial;
    const c: RideConstants = fixture.constants ?? constants;
    const intents = fixture.intents.map(({ shape, energy }) => {
        const vector = shape.kind === "rates" ? shape.omega : shape.kind === "geometry"
            ? shape.radiansPerMeter : [shape.normal, shape.lateral, shape.roll];
        return [shape.kind, ...vector.map(format), energy.kind,
            ...(energy.kind === "driven" ? [format(energy.target), format(energy.accel)] : [])].join(" ");
    });
    const result = Bun.spawnSync([binary], {
        stdin: Buffer.from([[sampleRate, c.g, c.heartToCom, c.heartToRail ?? 0, c.friction, c.drag, c.mass,
            ...position, ...rotation, speed, distance].map(format).join(" "), ...intents].join("\n")),
    });
    const id = `native ${fixture.id}`;
    check(id, "exit code", result.exitCode, 0);
    check(id, "stderr", result.stderr.toString(), "");
    const states: State[] = [], inputs: Input[] = [];
    let diagnostic: string | undefined;
    let refusal: Refusal | undefined;
    for (const row of result.stdout.toString().trimEnd().split("\n")) {
        check(id, "row after diagnostic", diagnostic, undefined);
        const [kind, ...fields] = row.split(" ");
        if (kind !== "error") check(id, "row after refusal", refusal, undefined);
        const n = fields.map(value => Number(value === "inf" ? "Infinity" : value === "-inf" ? "-Infinity" : value));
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
            case "refusal": {
                const [tick, , , need, have] = n;
                const quantity = fields.slice(5).join(" ");
                refusal = fields[2] === "energy"
                    ? { tick, reason: fields[1], lane: fields[2], need, have } as Refusal
                    : { tick, reason: fields[1], lane: fields[2], need, have, quantity } as Refusal;
                break;
            }
            case "error":
                diagnostic = fields.join(" ");
                break;
            default: throw new Error(`${id}: unexpected trace row ${row}`);
        }
    }
    return { inputs, states, diagnostic, refusal };
}

for (const fixture of [...cases, ...forceCases]) test(`native: ${fixture.id}`, () => {
    verify(`native ${fixture.id}`, fixture, trace(fixture));
});

for (const fixture of freeCases) test(`native: ${fixture.id}`, () => {
    verifyFree(`native ${fixture.id}`, fixture, trace(fixture, fixture.rate));
});
