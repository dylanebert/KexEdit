import { beforeAll, test } from "bun:test";
import { TICK_FLOATS, TICK_LANES } from "../../src/trajectory/trajectory";
import { check } from "./compare";
import { packedTicks, placementCases } from "./placement-cases";
import { comparePlacement, loadPlacementPins } from "./placement-comparison";
import { buildPublicationExample } from "./publication-native";

let pins: Awaited<ReturnType<typeof loadPlacementPins>>;
let binary: string;
beforeAll(async () => {
    pins = await loadPlacementPins();
    binary = buildPublicationExample("place_assets", process.env.KEXEDIT_PLACEMENT_NATIVE_BINARY);
}, 20_000);

function compareNative(c: typeof placementCases[number], queries = c.queries) {
    const { id, path, distances } = c;
    const { count, spacing, length } = path.header;
    const words = [count, spacing, length, distances.length, TICK_FLOATS, TICK_LANES.distance, queries.length,
        ...path.poses, ...packedTicks(distances), ...queries.flatMap(q => [q.tick, q.center, q.wheelbase, ...q.offset])];
    const result = Bun.spawnSync([binary], { stdin: Buffer.from(words.join(" ")), stderr: "inherit" });
    check(`native ${id}`, "exit", result.exitCode, 0);
    const [metadata, ...rows] = result.stdout.toString().trim().split("\n").map(line => line.split(" ").map(Number));
    comparePlacement("native", c, pins, queries, metadata, rows);
}

for (const c of placementCases) {
    if (c.id === "backing") {
        test("native backing rear axle", () => {
            const rear = c.queries.filter(q => q.id === "rear-axle");
            check(c.id, "rear axle probes", rear.length, 1);
            compareNative(c, rear);
        });
        test("native placement backing", () => compareNative(c, c.queries.filter(q => q.id !== "rear-axle")));
    } else {
        test(`native placement ${c.id}`, () => compareNative(c));
    }
}
