import { test } from "bun:test";
import assert from "node:assert/strict";
import { PATH_VERSION, POSE_FLOATS, POSE_LANES, poseAt, readPath, rotate, type PathHeader } from "../../src/path/path";
import { helixPosition, layout } from "./capture-spatial-poses";
import { loadTransfers, targets } from "./policy-targets";
const reference = await Bun.file(new URL("./spatial-poses-reference.jsonl", import.meta.url)).text();
const floats = (words: number[]) => new Float32Array(Uint32Array.from(words).buffer);
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const normalize = (q: readonly number[]) => q.map(v => v / Math.hypot(...q));
const roundoff = 2 ** -40;

function near(actual: number, expected: number, bound: number, where: string) {
    assert.ok(Math.abs(actual - expected) <= bound, `${where}: ${actual} vs ${expected} (bound ${bound})`);
}

type Reference = { name: string; layout: typeof layout; ticks: number[]; poses: number[]; header: PathHeader };

const pins = reference.trim().split("\n").map(line => JSON.parse(line) as Reference);
const stage2Binary = process.env.KEXEDIT_SPATIAL_POSES_BINARY;
for (const target of stage2Binary ? ["native"] as const : targets) {
    const mutant = process.env.KEXEDIT_SPATIAL_MUTANT;
    const kernel = mutant ?? `${import.meta.dir}/../../src/trajectory/kernel`;
    const load = () => loadTransfers(target, kernel, "kexedit_trajectory_kernel", ["spatialPath"],
        ["--features", "policy-test"], mutant && `${mutant}/target-${target}`);
    let producer: ReturnType<typeof load> | undefined;
    for (const pin of pins) test(`${target} ${pin.name} poses match the pin and path contract`, async () => {
        const id = `${target} ${pin.name}`;
        assert.deepEqual(layout, pin.layout, `${id}: TypeGPU layout changed`);
        const fields = [...layout.tick, ...layout.pose, pin.header.count, pin.header.spacing];
        if (stage2Binary) {
            const run = Bun.spawnSync([stage2Binary], { stdin: new TextEncoder().encode([...fields, ...pin.ticks].join(" ")) });
            assert.equal(run.exitCode, 0, `${id}: ${run.stderr.toString()}`);
            const [count, spacing, length, ...words] = run.stdout.toString().trim().split(/\s+/).map(Number);
            checkPoses(id, pin, { version: PATH_VERSION, count, spacing, length, aux: [] }, words);
            return;
        }
        const { spatialPath } = await (producer ??= load());
        const source = new Float64Array(fields.length + pin.ticks.length / 2);
        source.set(fields);
        new Uint32Array(source.buffer, fields.length * 8).set(pin.ticks);
        const output = new Float64Array(4 + pin.poses.length / 2);
        const words = new Uint32Array(output.buffer, 4 * 8);
        const message = new Uint8Array(0);
        words.fill(0xffffffff);
        assert.equal(spatialPath(source, pin.ticks.length / layout.tick[0], output, message), 0, `${id}: exact-fit status`);
        const [version, count, spacing, length] = output;
        checkPoses(id, pin, { version, count, spacing, length, aux: [] }, Array.from(words));
        source[8]--;
        output.fill(0);
        words.fill(0xffffffff);
        assert.equal(spatialPath(source, pin.ticks.length / layout.tick[0], output, message), 1, `${id}: one-over status`);
        assert(output.subarray(0, 4).every(x => x === 0) && words.every(x => x === 0xffffffff), `${id}: wrote a path on refusal`);
    }, 30_000);
}

function checkPoses(id: string, pin: Reference, header: PathHeader, words: number[]) {
    assert.deepEqual(header, pin.header, `${id}: header`);
    const { count, spacing, length } = header;
    const analytic = {
        gap: [6, 0.5, 2.25], stationary: [1, 0.5, 0], reversal: [6, 0.5, 2.25],
        "sign-flipped quarter-roll": [3, 0.5, 1], helix: [13, 0.375, 4.25],
    }[pin.name];
    assert.deepEqual([count, spacing, length], analytic, `${id}: analytic station grid`);
    if (pin.name === "sign-flipped quarter-roll") {
        const ticks = floats(pin.ticks);
        const [stride, , rotation, distance] = layout.tick;
        for (let i = 0; i < 2; i++) {
            assert.equal(ticks[i * stride + distance], i, `${id} packed tick ${i} distance`);
            const q = Array.from(ticks.subarray(i * stride + rotation, i * stride + rotation + 4));
            const expected = i === 0 ? [0, 0, 0, 1] : [0, 0, -Math.SQRT1_2, Math.SQRT1_2];
            near(Math.min(gap(q, expected), gap(q.map(x => -x), expected)), 0, 2 ** -22, `${id} packed tick ${i} rotation`);
        }
    }
    const path = readPath({ header, poses: floats(words) });
    const expected = floats(pin.poses);
    const station = (i: number) => Math.min(i * spacing, length);
    // Check the endpoints first, so the interior negative control also gates them.
    const order = count === 1 ? [0] : [0, count - 1, ...Array.from({ length: count - 2 }, (_, i) => i + 1)];
    for (const i of order) {
        const o = i * POSE_FLOATS;
        const where = `${id} station ${i} (${station(i)} m)`;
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
        if (pin.name !== "helix") {
            const s = station(i);
            const { position, rotation } = poseAt(path, i);
            const expectedPosition = pin.name === "stationary" ? [1, 2, 3] :
                [0, 0, pin.name === "reversal" && s > 1 ? s - 2 : -s];
            // The reverse span divides by 1.25, so its Hermite weights need not be binary-exact.
            near(gap(position, expectedPosition), 0, pin.name === "reversal" ? roundoff : 0, `${where} analytic position`);
            const quarterRoll = pin.name === "sign-flipped quarter-roll";
            const theta = Math.PI * s / 4;
            const expectedRotation = quarterRoll ? [0, 0, -Math.sin(theta), Math.cos(theta)] :
                pin.name === "stationary" || (pin.name === "gap" && s >= 1) ? [0, 0, 1, 0] : [0, 0, 0, 1];
            const q = normalize(rotation);
            near(Math.min(gap(q, expectedRotation), gap(q.map(x => -x), expectedRotation)), 0,
                quarterRoll ? 2 ** -19 : 0, `${where} analytic rotation`);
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
            const { position: a, rotation } = poseAt(path, i);
            near(gap(a, helixPosition(s)), 0, knot, `${id} station ${i} analytic position`);
            // The helix frame is the initial frame turned about +Y by s/√5.
            // Its unit quaternions follow a great circle, so ideal SLERP is exact.
            // With packed endpoint errors E <= 2^-24, the aligned dot changes by
            // <= 2E+E². For θ near h/(2√5), the SLERP weights' dot derivatives
            // have magnitude < 2: differentiate sin(uθ)/sin θ and use
            // |sin x/x-1| <= x²/6, |cos x-1| <= x²/2, and sin θ > 0.99θ.
            // Weight and endpoint errors give <= 2E+4(2E+E²) before
            // normalization, which at most doubles this error. Final packing
            // adds <= 2E after renormalization. Unit-vector rotation at most
            // doubles quaternion error, so 2^-18 covers the frame residual.
            const c = Math.cos(s / Math.sqrt(5)), t = Math.sin(s / Math.sqrt(5));
            const q = normalize(rotation) as [number, number, number, number];
            near(gap(rotate(q, [0, 0, -1]), [-2 * t / Math.sqrt(5), 1 / Math.sqrt(5), -2 * c / Math.sqrt(5)]),
                0, 2 ** -18, `${id} station ${i} analytic rotation forward`);
            near(gap(rotate(q, [0, 1, 0]), [c, 0, -t]), 0, 2 ** -18, `${id} station ${i} analytic rotation up`);
            if (i + 1 === count) break;
            const interval = station(i + 1) - s;
            const b = poseAt(path, i + 1).position;
            for (let j = 1; j < 16; j++) {
                const u = j / 16;
                const chord = a.map((x, c) => x + u * (b[c] - x));
                near(gap(chord, helixPosition(s + u * interval)), 0, (2 / 5) * interval ** 2 / 8 + knot,
                    `${id} chord ${i} at ${s + u * interval} m`);
            }
        }
    }
}
