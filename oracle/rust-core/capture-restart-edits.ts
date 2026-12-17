import { resolve } from "node:path";
import type { EndReason } from "../../src/trajectory/trajectory";

const [, , pin] = process.argv;
if (!pin) throw new Error("expected an absolute checkout of the inventory pin");
const { createRide } = await import(resolve(pin, "src/trajectory/execution.ts")) as typeof import("../../src/trajectory/execution");
const { TICK_FLOATS, TICK_LANES } = await import(resolve(pin, "src/trajectory/trajectory.ts")) as typeof import("../../src/trajectory/trajectory");
const ride = createRide({ chunk: 4, ticks: 2, poses: 2, rate: 1,
    constants: { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 } });
const cases = await Bun.file(new URL("restart-edit-cases.tsv", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    if (line.startsWith("#")) continue;
    const [id, op, arg, batch, reason] = line.split("\t");
    const rows = batch === "-" || batch === undefined ? [] : batch.split(",").map((a) => ({ omega: [0, 0, 0] as [number, number, number], a: Number(a) }));
    let result = "ok";
    try {
        switch (op) {
            case "set": ride.setInputs(rows, reason as EndReason, Number(arg)); break;
            case "edit": ride.editInputs(Number(arg), rows); break;
            case "initial": ride.setInitial({ position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: Number(arg), distance: 0 }); break;
            case "march": {
                const restart = ride.march();
                const { header, ticks } = ride.trajectory();
                // Tick i+1 carries row i; omit duplicated attribution at tick zero.
                const inputs = Array.from({ length: header.count - 1 }, (_, i) => ticks[(i + 1) * TICK_FLOATS + TICK_LANES.a]);
                result = `${restart}:${ticks[TICK_LANES.speed]}:${inputs.join(",")}`;
                break;
            }
            default: throw new Error(`unknown operation ${op}`);
        }
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        result = error.message;
    }
    const { count, endTick, endReason } = ride.trajectory().header;
    console.log([id, result, count, endTick, endReason, ride.restartChunk()].join("\t"));
}
