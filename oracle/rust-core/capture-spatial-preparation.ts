// Copy to oracle/rust-core/ at the inventory pin, then run with Bun and the pin's
// dependencies and committed browser module. Redirect stdout to the reference TSV.
// All inputs, distance differences, sums, interval ratios and stations here are
// small dyadic rationals, exact in the formats used. No tolerance is needed.
import { POSE_FLOATS, POSE_LANES } from "../../src/path/path";
import { createRide } from "../../src/trajectory/execution";
import { KERNEL_MAX_MEMORY, KERNEL_WASM_BASE64 } from "../../src/trajectory/kernel.wasm";
import { TICK_FLOATS, TICK_LANES } from "../../src/trajectory/trajectory";

const memory = new WebAssembly.Memory({ initial: 128, maximum: KERNEL_MAX_MEMORY / 65536, shared: true });
const { exports } = new WebAssembly.Instance(
    new WebAssembly.Module(Uint8Array.from(atob(KERNEL_WASM_BASE64), (c) => c.charCodeAt(0))),
    { env: { memory } },
);
const setLayout = exports.setLayout as (...args: number[]) => void;
const prepare = exports.resamplePrepare as (...args: number[]) => number;
setLayout(TICK_FLOATS, TICK_LANES.position, TICK_LANES.rotation, TICK_LANES.speed, TICK_LANES.distance,
    TICK_LANES.omega, TICK_LANES.a, POSE_FLOATS, POSE_LANES.position, POSE_LANES.w, POSE_LANES.rotation);
const base = (exports.__heap_base as WebAssembly.Global).value as number;

console.log("case\tdistance\tspacing\tcapacity\tresult\tsigma\tspans\tstations");
for (const [name, distances, spacing, capacity] of [
    ["reversal", [2, 3, 2], 0.5, 5],
    ["gaps", [4, 4, 5, 5, 5, 5.25, 5.25], 0.5, 8],
    ["stationary", [3, 3, 3], 0.5, 1],
    ["exact-intervals", [0, 1.5], 0.5, 8],
    ["short-final", [0, 1.25], 0.5, 8],
    ["exact-fit", [0, 1.25], 0.5, 4],
    ["one-over", [0, 1.25], 0.5, 3],
    ["initial-only", [3], 0.5, 1],
    ["empty", [], 0.5, 1],
] as const) {
    const count = distances.length;
    const prefix = [name, distances.join(",") || "-", spacing, capacity];
    // Host guard and count/capacity rules from the pin's execution.ts; the
    // cumulative distances and span indices come from the pinned WASM itself.
    if (count < 2) {
        console.log([...prefix, "nothing-marched", "-", "-", "-"].join("\t"));
        continue;
    }
    const ticks = new Float32Array(memory.buffer, base, count * TICK_FLOATS);
    distances.forEach((distance, i) => { ticks[i * TICK_FLOATS + TICK_LANES.distance] = distance; });
    const sigma = new Float64Array(memory.buffer, base + ticks.byteLength, count);
    const spans = new Uint32Array(memory.buffer, sigma.byteOffset + sigma.byteLength, count);
    const spanCount = prepare(base, count, sigma.byteOffset, spans.byteOffset);
    const length = sigma[count - 1];
    const poseCount = Math.ceil(length / spacing) + 1;
    const result = poseCount > capacity ? "pose-capacity" : "ok";
    if (name === "exact-fit" || name === "one-over") {
        // March the same straight distance and confirm the actual host capacity verdict.
        const ride = createRide({
            chunk: capacity, ticks: 1, poses: 1, rate: 1, spacing,
            constants: { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 },
        });
        ride.setInitial({ position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 1.25, distance: 0 });
        ride.setInputs([{ omega: [0, 0, 0], a: 0 }]);
        try {
            ride.pass();
            if (result !== "ok" || ride.path().path.header.count !== poseCount) {
                throw new Error(`${name}: unexpected publication`);
            }
        } catch (error) {
            if (result !== "pose-capacity" || !(error instanceof Error) ||
                error.message !== `ride capacity: ${poseCount} poses exceed ${capacity}`) throw error;
        }
    }
    // Station expression in the pin's Rust resample loop, before pose packing.
    const stations = result === "ok" ? Array.from({ length: poseCount }, (_, i) => Math.min(i * spacing, length)) : [];
    console.log([...prefix, result, sigma.join(","), spans.subarray(0, spanCount).join(",") || "-",
        stations.join(",") || "-"].join("\t"));
}
