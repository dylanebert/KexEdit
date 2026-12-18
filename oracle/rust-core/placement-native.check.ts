import { beforeAll, test } from "bun:test";
import { rotate, type Quat, type Vec3 } from "../../src/path/path";
import { TICK_FLOATS, TICK_LANES } from "../../src/trajectory/trajectory";
import { check, compare } from "./compare";
import { packedTicks, placementCases } from "./placement-cases";
import { buildPublicationExample } from "./publication-native";
import { helixAxis, helixPosition } from "./station-cases";

type Pin = { id: string; order: number; stations: number[]; directions: number[];
    poses: { id: string; position: Vec3; rotation: Quat }[] };
let pins: Pin[];
let binary: string;
beforeAll(async () => {
    const pin = await Bun.file(`${import.meta.dir}/placement-reference.jsonl`).text();
    pins = pin.trim().split("\n").map(line => JSON.parse(line));
    check("placement pin", "cases", pins.map(p => p.id), placementCases.map(c => c.id));
    binary = buildPublicationExample("place_assets", process.env.KEXEDIT_PLACEMENT_NATIVE_BINARY);
}, 20_000);
const noise = 2 ** -40;
const round = 2 ** -25; // Each component of the analytic helix knots has magnitude <= 1.
const forward = [0, 0, -1] as const;
const axes = [["forward", forward], ["up", [0, 1, 0]], ["right", [1, 0, 0]]] as const;
function coords(id: string, field: string, actual: Vec3, expected: readonly number[], bound: number) {
    for (const [i, axis] of ["x", "y", "z"].entries())
        compare(id, `${field}.${axis}`, actual[i], { kind: "scalar", value: expected[i], bound });
}

function comparePlacement(c: typeof placementCases[number], queries = c.queries) {
    const { id, path, distances, stations, order, directions, z } = c;
    const { count, spacing, length } = path.header;
    const pin = pins.find(p => p.id === id)!;
    check(id, "pin queries", pin.poses.map(p => p.id), c.queries.map(q => q.id));
    const words = [count, spacing, length, distances.length, TICK_FLOATS, TICK_LANES.distance, queries.length,
        ...path.poses, ...packedTicks(distances), ...queries.flatMap(q => [q.tick, q.center, q.wheelbase, ...q.offset])];
    const result = Bun.spawnSync([binary], { stdin: Buffer.from(words.join(" ")), stderr: "inherit" });
    check(`native ${id}`, "exit", result.exitCode, 0);
    const lines = result.stdout.toString().trim().split("\n");
    check(`native ${id}`, "row count", lines.length, 1 + queries.length);
    const metadata = lines[0].split(" ").map(Number);
    check(`native ${id}`, "order", metadata[0], order);
    check(`native ${id}`, "directions", metadata.slice(1, 3), directions);
    check(`native ${id}`, "tick stations", metadata.slice(3), stations);
    check(`pin ${id}`, "traversal", [pin.order, pin.directions, pin.stations], [order, directions, stations]);

    for (const [i, query] of queries.entries()) {
        const { tick, center, wheelbase, offset } = query;
        const label = `native ${id}/${query.id}`;
        const station = stations[tick] + order * center;
        const [s, x, y, pz, qx, qy, qz, qw] = lines[i + 1].split(" ").map(Number);
        const p: Vec3 = [x, y, pz], q: Quat = [qx, qy, qz, qw];
        check(label, "station", s, station);
        const axles = [station - wheelbase / 2, station + wheelbase / 2].map(s => {
            const at = Math.max(0, Math.min(s, length));
            const ext = (s - at) * directions[length > 0 && s > length ? 1 : 0];
            const tangent = z ? forward : helixAxis(at, forward);
            const point = z ? [3, 2, z(at)] : helixPosition(at);
            const left = Math.floor(at / spacing) * spacing;
            const width = at === left || at === length ? 0 : Math.min(left + spacing, length) - left;
            // Unit curvature: sagitta plus packed position and endpoint tangent errors.
            const error = z ? 0 : width ** 2 / 8 + (1 + 10 * Math.abs(ext)) * round;
            return { at, point: point.map((v, c) => v + tangent[c] * ext), error };
        });
        // A short-arc midpoint of two analytic helix frames is Rodrigues at
        // the mean clamped station. With this arc (< pi/2), allow 8x the
        // packed quaternion error (2*round) for both interpolations, then
        // 5x for rotating vectors. The offset scales with its vector norm.
        const mid = (axles[0].at + axles[1].at) / 2;
        const axisBound = z ? 0 : 80 * round + noise;
        const delta = z ? offset : helixAxis(mid, offset);
        coords(label, "analytic.position", p, delta.map((v, c) => v + (axles[0].point[c] + axles[1].point[c]) / 2),
            (axles[0].error + axles[1].error) / 2 + axisBound * Math.hypot(...offset) + (z ? 0 : noise));
        for (const [name, v] of axes) coords(label, `analytic.${name}`, rotate(q, v), z ? v : helixAxis(mid, v), axisBound);
        const ref = pin.poses.find(p => p.id === query.id)!;
        coords(label, "pin.position", p, ref.position, z ? 0 : noise);
        compare(label, "pin.rotation", q, { kind: "quaternion", value: ref.rotation, bound: z ? 0 : noise, normalize: true });
    }
}

for (const c of placementCases) {
    if (c.id === "backing") {
        test("native backing rear axle", () => {
            const rear = c.queries.filter(q => q.id === "rear-axle");
            check(c.id, "rear axle probes", rear.length, 1);
            comparePlacement(c, rear);
        });
        test("native placement backing", () => comparePlacement(c, c.queries.filter(q => q.id !== "rear-axle")));
    } else {
        test(`native placement ${c.id}`, () => comparePlacement(c));
    }
}
