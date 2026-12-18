import { test } from "bun:test";
import { resolve } from "node:path";
import { TICK_FLOATS, TICK_LANES } from "../../src/trajectory/trajectory";
import { check } from "./compare";
import { packedTicks, placementCases } from "./placement-cases";
import { comparePlacement, loadPlacementPins } from "./placement-comparison";
import { loadTransfers, targets } from "./policy-targets";

const mutant = process.env.KEXEDIT_PLACEMENT_MUTANT;
const source = resolve(mutant ?? `${import.meta.dir}/../../src/trajectory/kernel`);
const build = `${source}/target/placement-oracle`;
const pins = loadPlacementPins();

for (const target of mutant ? ["wasm"] as const : targets) {
    let producer: ReturnType<typeof loadTransfers<"placementQuery">> | undefined;
    for (const c of placementCases) {
        if (mutant && c.id !== "straight") continue;
        test(`release placement ${target} ${c.id}`, async () => {
            const { placementQuery } = await (producer ??= loadTransfers(target, source,
                "kexedit_trajectory_kernel", ["placementQuery"], ["--offline", "--features", "policy-test"], build));
            const { count, spacing, length } = c.path.header;
            const ticks = packedTicks(c.distances);
            const queries = mutant ? c.queries.filter(q => q.id === "short-final") : c.queries;
            if (mutant) check(c.id, "frame-only probes", queries.length, 1);
            const header = [count, spacing, length, c.distances.length, TICK_FLOATS, TICK_LANES.distance];
            const packed = c.path.poses.length + ticks.length;
            const queryStart = header.length + Math.ceil(packed / 2);
            const input = new Float64Array(queryStart + 6 * queries.length);
            input.set(header);
            const rows = new Float32Array(input.buffer, header.length * 8, packed);
            rows.set(c.path.poses);
            rows.set(ticks, c.path.poses.length);
            input.set(queries.flatMap(q => [q.tick, q.center, q.wheelbase, ...q.offset]), queryStart);
            const metadata = 3 + c.distances.length;
            const output = new Float64Array(metadata + 8 * queries.length).fill(NaN);
            const written = placementQuery(input, queries.length, output, new Uint8Array(0));
            check(`${target} ${c.id}`, "output words", written, output.length);
            comparePlacement(target, c, await pins, queries, Array.from(output.subarray(0, metadata)),
                queries.map((_, i) => Array.from(output.subarray(metadata + 8 * i, metadata + 8 * (i + 1)))));
        }, 60_000);
    }
}
