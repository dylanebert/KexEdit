import { beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { PATH_VERSION, POSE_FLOATS, POSE_LANES, poseAt, readPath, type PathHeader } from "../../src/path/path";
import { helixPosition, layout } from "./capture-spatial-poses";
import { buildPublicationExample } from "./publication-native";

let executable: string;
beforeAll(() => {
    executable = buildPublicationExample("spatial_poses", process.env.KEXEDIT_SPATIAL_POSES_BINARY);
}, 20_000);
const reference = await Bun.file(new URL("./spatial-poses-reference.jsonl", import.meta.url)).text();
const floats = (words: number[]) => new Float32Array(Uint32Array.from(words).buffer);
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const normalize = (q: readonly number[]) => q.map(v => v / Math.hypot(...q));
const roundoff = 2 ** -40;

function near(actual: number, expected: number, bound: number, where: string) {
    assert.ok(Math.abs(actual - expected) <= bound, `${where}: ${actual} vs ${expected} (bound ${bound})`);
}

type Reference = { name: string; layout: typeof layout; ticks: number[]; poses: number[]; header: PathHeader };

for (const line of reference.trim().split("\n")) {
    const pin = JSON.parse(line) as Reference;
    test(`native ${pin.name} poses match the pin and path contract`, () => checkPoses(pin));
}

function checkPoses(pin: Reference) {
    assert.deepEqual(layout, pin.layout, `${pin.name}: TypeGPU layout changed`);
    const input = [...layout.tick, ...layout.pose, pin.header.count, pin.header.spacing, ...pin.ticks];
    const run = Bun.spawnSync([executable], { stdin: new TextEncoder().encode(input.join(" ")) });
    assert.equal(run.exitCode, 0, `${pin.name}: ${run.stderr.toString()}`);
    const [count, spacing, length, ...words] = run.stdout.toString().trim().split(/\s+/).map(Number);
    const header = { version: PATH_VERSION, count, spacing, length, aux: [] };
    assert.deepEqual(header, pin.header, `${pin.name}: header`);
    const path = readPath({ header, poses: floats(words) });
    const expected = floats(pin.poses);
    const station = (i: number) => Math.min(i * spacing, length);
    for (let i = 0; i < count; i++) {
        const o = i * POSE_FLOATS;
        const where = `native ${pin.name} station ${i} (${station(i)} m)`;
        assert.equal(words[o + POSE_LANES.w], 0, `${where}: reserved w bits`);
        for (const [field, lane, width] of [["position", POSE_LANES.position, 3], ["rotation", POSE_LANES.rotation, 4]] as const) {
            for (let c = 0; c < width; c++) {
                const j = o + lane + c;
                // Same packed input and exact binary stations; positions < 3, local spans <= 1.25,
                // quaternion sums well-conditioned. Allow 2^-40 for f64 arithmetic (including
                // different libm/JS trig), plus half an f32 ULP for each independent packing.
                const ulp = (x: number) => 2 ** Math.max(-149, Math.floor(Math.log2(Math.abs(x))) - 23);
                const bound = pin.name === "gap" || pin.name === "stationary"
                    ? 0 : roundoff + (ulp(path.poses[j]) + ulp(expected[j])) / 2;
                near(path.poses[j], expected[j], bound, `${where} ${field}[${c}]`);
            }
        }
        if (pin.name === "sign-flipped quarter-roll") {
            const q = normalize(poseAt(path, i).rotation);
            const theta = Math.PI * station(i) / 4;
            const analytic = [0, 0, -Math.sin(theta), Math.cos(theta)];
            near(Math.min(gap(q, analytic), gap(q.map(x => -x), analytic)), 0, 2 ** -19, `${where} analytic rotation`);
        }
        if (pin.name === "reversal") {
            const s = station(i);
            near(poseAt(path, i).position[2], s <= 1 ? -s : s - 2, roundoff, `${where} analytic z`);
        }
    }
    if (pin.name === "helix") {
        // p(s) = (2 cos(s/√5), s/√5, -2 sin(s/√5)), so κ = 2/5 and |p''''| = 2/25.
        // The 1/4 m ticks and 3/8 m stations are exact. Input and output position rounding
        // each contribute <= sqrt(3)*2^-23; the position weights sum to one. Input q error
        // <= 2^-24; the rotation polynomial changes by <= 12 times this near unit norm.
        // The absolute tangent weights sum to h*u*(1-u) <= h/4.
        const h = 0.25;
        const knot = (2 / 25) * h ** 4 / 384 + 2 * Math.sqrt(3) * 2 ** -23 + (h / 4) * 12 * 2 ** -24 + roundoff;
        for (let i = 0; i < count; i++) {
            const s = station(i);
            const a = poseAt(path, i).position;
            near(gap(a, helixPosition(s)), 0, knot, `native helix station ${i} position`);
            if (i + 1 === count) break;
            const interval = station(i + 1) - s;
            const b = poseAt(path, i + 1).position;
            for (let j = 1; j < 16; j++) {
                const u = j / 16;
                const chord = a.map((x, c) => x + u * (b[c] - x));
                near(gap(chord, helixPosition(s + u * interval)), 0, (2 / 5) * interval ** 2 / 8 + knot,
                    `native helix chord ${i} at ${s + u * interval} m`);
            }
        }
    }
}
