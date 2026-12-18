import assert from "node:assert/strict";
import type { Path } from "../../src/path/path";
import type { Refusal } from "../../src/trajectory/policies";
import type { Trajectory, EndReason } from "../../src/trajectory/trajectory";
import type { EvaluateMotion } from "./motion-analytic";
import type { Target } from "./motion-target";

const number = (word: string) => word === "nan" ? NaN : Buffer.from(word, "hex").readDoubleBE();
const floats = (words: string[]) => Float32Array.from(words, number);

// Decode Rust's published results for the shared analytic assertions. No
// downstream march, path sampling or policy evaluation runs in this adapter.
export function decodeMotion(run: Target, target: string): EvaluateMotion {
    return source => {
        const lines = run("analytic", source, []);
        if (lines[0].startsWith("error ")) throw new Error(lines[0].slice(6));
        const [length, version, count, rate, endTick, endReason, g, com, rail, friction, drag, mass] = lines[0].split(" ");
        const constants = { g: number(g), heartToCom: number(com), friction: number(friction), drag: number(drag), mass: number(mass),
            ...(rail === "absent" ? {} : { heartToRail: number(rail) }) };
        const header = { version: +version, count: +count, rate: number(rate), endTick: +endTick, endReason: endReason as EndReason, constants };
        const trajectory = { header, ticks: floats(lines[2].split(" ")) };
        let refusal: Refusal | undefined;
        if (lines[1] !== "none") {
            const [, tick, lane, quantity, need, have] = /^(\S+) (\S+) (.+) (\S+) (\S+)$/.exec(lines[1])!;
            const base = { reason: endReason as Refusal["reason"], tick: +tick, need: number(need), have: number(have) };
            assert.ok(lane === "forces" || lane === "energy", `${target}: unknown refusal lane ${lane}`);
            refusal = lane === "forces" ? { ...base, lane, quantity: quantity as Extract<Refusal, { lane: "forces" }>["quantity"] } : { ...base, lane };
        }
        const separator = lines.indexOf("execution");
        assert.ok(separator >= 3, `${target}: missing execution section`);
        const [handle, tickStream, pathStream] = lines.slice(separator + 1);
        if (handle === "none") return { length: +length, trajectory, refusal, ride: undefined };
        assert.match(handle, /^inputs /, `${target}: missing execution handle`);
        const [tickTag, v, n, reason, ...ticks] = tickStream.split(" ");
        const [pathTag, generation, pv, pn, spacing, travel, ...poses] = pathStream.split(" ");
        assert.deepEqual([tickTag, pathTag], ["ticks", "path"], `${target}: execution stream tags`);
        const execution: Trajectory = { header: { ...header, version: +v, count: +n, endTick: +n - 1, endReason: reason as EndReason }, ticks: floats(ticks) };
        const path: Path = { header: { version: +pv, count: +pn, spacing: number(spacing), length: number(travel), aux: [] }, poses: floats(poses) };
        return { length: +length, trajectory, refusal, ride: { trajectory: () => execution, path: () => ({ generation: +generation, path }) } };
    };
}
