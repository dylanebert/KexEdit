import { rotate, type Quat, type Vec3 } from "../../src/path/path";
import { check, compare } from "./compare";
import { placementCases, type Query } from "./placement-cases";
import { helixAxis, helixPosition } from "./station-cases";

type PlacementCase = typeof placementCases[number];
type Pin = { id: string; order: number; stations: number[]; directions: number[];
    poses: { id: string; position: Vec3; rotation: Quat }[] };

export async function loadPlacementPins() {
    const text = await Bun.file(`${import.meta.dir}/placement-reference.jsonl`).text();
    const pins: Pin[] = text.trim().split("\n").map(line => JSON.parse(line));
    check("placement pin", "cases", pins.map(p => p.id), placementCases.map(c => c.id));
    return pins;
}

const noise = 2 ** -40;
const round = 2 ** -25; // Each component of the analytic helix knots has magnitude <= 1.
const forward = [0, 0, -1] as const;
const axes = [["forward", forward], ["up", [0, 1, 0]], ["right", [1, 0, 0]]] as const;
function coords(id: string, field: string, actual: Vec3, expected: readonly number[], bound: number) {
    for (const [i, axis] of ["x", "y", "z"].entries())
        compare(id, `${field}.${axis}`, actual[i], { kind: "scalar", value: expected[i], bound });
}

export function comparePlacement(target: string, c: PlacementCase, pins: Pin[], queries: Query[],
    metadata: number[], rows: number[][]) {
    const { id, path, stations, order, directions, z } = c;
    const { spacing, length } = path.header;
    const pin = pins.find(p => p.id === id)!;
    const fixture = `${target} ${id}`;
    check(fixture, "pin queries", pin.poses.map(p => p.id), c.queries.map(q => q.id));
    check(fixture, "order", metadata[0], order);
    check(fixture, "directions", metadata.slice(1, 3), directions);
    check(fixture, "tick stations", metadata.slice(3), stations);
    check(fixture, "pin traversal", [pin.order, pin.directions, pin.stations], [order, directions, stations]);
    check(fixture, "query row count", rows.length, queries.length);

    for (const [i, query] of queries.entries()) {
        const { tick, center, wheelbase, offset } = query;
        const station = stations[tick] + order * center;
        const label = `${fixture}/${query.id} station ${station} m`;
        check(label, "row width", rows[i].length, 8);
        const [s, x, y, pz, qx, qy, qz, qw] = rows[i];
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
        // The short-arc midpoint is Rodrigues at the mean clamped station.
        // Allow 8x the packed quaternion error (2*round) for interpolation,
        // then 5x for rotating vectors. The offset scales with its norm.
        const mid = (axles[0].at + axles[1].at) / 2;
        const axisBound = z ? 0 : 80 * round + noise;
        const delta = z ? offset : helixAxis(mid, offset);
        coords(label, "analytic.position", p, delta.map((v, c) => v + (axles[0].point[c] + axles[1].point[c]) / 2),
            (axles[0].error + axles[1].error) / 2 + axisBound * Math.hypot(...offset) + (z ? 0 : noise));
        for (const [name, v] of axes) coords(label, `analytic.${name}`, rotate(q, v), z ? v : helixAxis(mid, v), axisBound);
        const ref = pin.poses.find(p => p.id === query.id)!;
        coords(label, "pin.position", p, ref.position, z ? 0 : noise);
        compare(label, "pin.rotation", q, { kind: "quaternion", value: ref.rotation, bound: z ? 0 : noise, normalize: true });
        for (const [name, v] of axes) coords(label, `pin.${name}`, rotate(q, v), rotate(ref.rotation, v), z ? 0 : 5 * noise);
    }
}
