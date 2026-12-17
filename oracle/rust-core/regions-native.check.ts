import { test } from "bun:test";
import { join } from "node:path";
import { laneNames, type PrescriptionLanes } from "../../src/authoring/prescriptions";
import type { Intent } from "../../src/trajectory/policies";
import { regionCases } from "./region-cases";
import { compareResolution, readExpected, type Resolution } from "./regions";

const kernel = join(import.meta.dir, "../../src/trajectory/kernel");
const build = Bun.spawnSync(["cargo", "build", "--locked", "--features", "policy-test", "--example", "resolve_prescriptions"],
    { cwd: kernel, env: { ...process.env, CARGO_TARGET_DIR: join(kernel, "target") }, stderr: "inherit" });
if (build.exitCode !== 0) throw new Error(`native region driver build failed (${build.exitCode})`);

const decimal = (n: number) => Object.is(n, -0) ? "-0" : String(n);
const samples = (v: number | readonly number[]) => typeof v === "number"
    ? ["scalar", decimal(v)] : [v.length, ...v.map(decimal)];

function resolveNative(length: number, lanes: PrescriptionLanes): Resolution {
    const fields = [length, ...laneNames.flatMap(lane => [lanes[lane].length, ...lanes[lane].flatMap(region => [
        region.start, region.end, region.quantity,
        ...(region.quantity === "free" ? [] : samples("value" in region ? region.value : region.values)),
        ...("accelerationLimit" in region ? samples(region.accelerationLimit) : []),
    ])])];
    const child = Bun.spawnSync([join(kernel, "target/debug/examples/resolve_prescriptions")],
        { stdin: Buffer.from(fields.join(" ")), stderr: "inherit" });
    if (child.exitCode !== 0) throw new Error(`native region driver failed (${child.exitCode})`);
    const out = child.stdout.toString().trimEnd();
    if (out.startsWith("error ")) return out.slice(6);
    return out === "" ? [] : out.split("\n").map((line): Intent => {
        const [kind, x, y, z, energyKind, target, accel, ...extra] = line.split(" ");
        const vector = [Number(x), Number(y), Number(z)] as const;
        const shape = kind === "rates" ? { kind, omega: vector } as const
            : kind === "geometry" ? { kind, radiansPerMeter: vector } as const
            : kind === "forces" ? { kind, normal: vector[0], lateral: vector[1], roll: vector[2] } as const
            : undefined;
        const energy = energyKind === "free" && target === undefined ? { kind: energyKind } as const
            : energyKind === "driven" && accel !== undefined ? { kind: energyKind, target: Number(target), accel: Number(accel) } as const
            : undefined;
        if (!shape || !energy || extra.length) throw new Error(`invalid native intent row: ${line}`);
        return { shape, energy };
    });
}

const expected = await readExpected();
for (const { id, length, lanes } of regionCases) {
    test(id, () => compareResolution(`native ${id}`, resolveNative(length, lanes), expected[id]));
}
