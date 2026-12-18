import { beforeAll, test } from "bun:test";
import { poseAt, rotate, type Quat, type Vec3 } from "../../src/path/path";
import { check, compare } from "./compare";
import { buildPublicationExample } from "./publication-native";
import { helixPosition, k, stationCases } from "./station-cases";

type Reference = { id: string; station: number; position: Vec3; rotation: Quat };
const key = (id: string, station: number) => `${id}@${station}`;
const refs = new Map<string, Reference>();
let binary: string;
beforeAll(async () => {
    const pin = await Bun.file(`${import.meta.dir}/station-reference.jsonl`).text();
    for (const line of pin.trim().split("\n")) {
        const ref: Reference = JSON.parse(line);
        refs.set(key(ref.id, ref.station), ref);
    }
    binary = buildPublicationExample("sample_stations", process.env.KEXEDIT_STATION_NATIVE_BINARY);
}, 20_000);

const noise = 2 ** -40;
const f32Round = 2 ** -25; // All analytic pose components have magnitude <= 1.
const axes = [["forward", [0, 0, -1]], ["up", [0, 1, 0]]] as const;
const coords = (id: string, field: string, actual: Vec3, value: readonly number[], bound: number) => {
    for (const [i, axis] of ["x", "y", "z"].entries()) {
        compare(id, `${field}.${axis}`, actual[i], { kind: "scalar", value: value[i], bound });
    }
};

// Rodrigues rotation around (0,1,-1)/sqrt(2), independent of quaternion math.
function helixAxis(s: number, [x, y, z]: Vec3): Vec3 {
    const c = Math.cos(k * s), b = Math.sin(k * s) / k, d = (1 - c) * (y - z) / 2;
    return [c * x + b * (y + z), c * y - b * x + d, c * z - b * x - d];
}

for (const { id, path, directions, stations } of stationCases) {
    test(`native stations ${id}`, () => {
        const { count, spacing, length } = path.header;
        const words = [count, spacing, length, ...directions, ...path.poses, ...stations];
        const result = Bun.spawnSync([binary], {
            stdin: Buffer.from(words.map(word => Object.is(word, -0) ? "-0" : String(word)).join(" ")),
            stderr: "inherit",
        });
        check(`native ${id}`, "exit", result.exitCode, 0);
        const lines = result.stdout.toString().trim().split("\n");
        check(`native ${id}`, "sample count", lines.length, stations.length);
        for (const [i, s] of stations.entries()) {
            const label = `native ${key(id, s)}`;
            const [station, x, y, z, qx, qy, qz, qw] = lines[i].split(" ").map(Number);
            check(label, "station", station, s);
            const p: Vec3 = [x, y, z], q: Quat = [qx, qy, qz, qw];
            const ref = refs.get(key(id, s));
            if (!ref) throw new Error(`${label}: missing pinned sample`);
            const curved = id.startsWith("helix");
            coords(label, "position", p, ref.position, curved ? noise : 0);
            compare(label, "rotation", q, { kind: "quaternion", value: ref.rotation, bound: curved ? noise : 0, normalize: true });

            if (s <= 0 || s >= length) {
                // Unlike the zero-wheelbase TS wrapper, the sample itself returns the packed endpoint frame unchanged.
                check(label, "endpoint rotation", q, poseAt(path, count > 1 && s > 0 ? count - 1 : 0).rotation);
            }
            const at = Math.max(0, Math.min(s, length));
            const offset = (s - at) * directions[count > 1 && s > length ? 1 : 0];
            if (curved) {
                const forward = helixAxis(at, axes[0][1]);
                const expected = helixPosition(at).map((v, c) => v + offset * forward[c]);
                const start = Math.floor(at / spacing) * spacing;
                const width = at === start || at === length ? 0 : Math.min(start + spacing, length) - start;
                // Unit curvature: sagitta <= width²/8, plus packed position error.
                // Packed quaternion error <= 2*f32Round, so a rotated tangent changes by <= 10*f32Round.
                coords(label, "analytic.position", p, expected, width ** 2 / 8 + (1 + 10 * Math.abs(offset)) * f32Round + noise);
            } else {
                coords(label, "analytic.position", p, [3, 2, -at - offset], 0);
            }
            for (const [name, v] of axes) {
                // The helix's analytic frame follows one short quaternion arc per chord.
                // Allow 4x the packed quaternion error for arc interpolation and 5x for rotation.
                coords(label, `analytic.${name}`, rotate(q, v), curved ? helixAxis(at, v) : v,
                    curved ? 40 * f32Round + noise : 0);
            }
        }
    });
}
