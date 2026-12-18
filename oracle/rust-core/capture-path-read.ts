import { resolve } from "node:path";

const [, , pin] = process.argv;
if (!pin) throw new Error("expected an absolute checkout of the inventory pin");
const { createRide } = await import(resolve(pin, "src/trajectory/execution.ts")) as typeof import("../../src/trajectory/execution");
const ride = createRide({ chunk: 4, ticks: 2, poses: 2, rate: 1, spacing: 0.5,
    constants: { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 } });
const inputs = (batch: string) => batch.split(",").map((row) => {
    const [a, yaw = "0"] = row.split(":");
    return { omega: [0, Number(yaw), 0] as [number, number, number], a: Number(a) };
});
const cases = await Bun.file(new URL("path-read-cases.tsv", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    const [id, op, arg, extra, rotation] = line.split("\t");
    let result = "ok";
    try {
        switch (op) {
            case "initial": ride.setInitial({ position: [Number(extra), 0, 0],
                rotation: rotation.split(",").map(Number) as [number, number, number, number], speed: Number(arg), distance: 0 }); break;
            case "set": ride.setInputs(inputs(arg)); break;
            case "edit": ride.editInputs(Number(arg), inputs(extra)); break;
            case "publish": result = String(ride.pass().generation); break;
            case "raw": {
                const generation = ride.generation();
                if (!generation) throw new Error("ride path: no generation published");
                const { header } = ride.pathIn((generation % 2) as 0 | 1);
                result = `${generation}\t${header.count}`;
                break;
            }
            case "read": {
                const { generation, path: { header, poses } } = ride.path();
                const { version, count, spacing, length, aux } = header;
                const bytes = Buffer.from(poses.buffer, poses.byteOffset, poses.byteLength).toString("hex");
                result = [generation, version, count, spacing, length, JSON.stringify(aux), bytes].join("\t");
                break;
            }
            default: throw new Error(`unknown operation ${op}`);
        }
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        result = error.message;
    }
    console.log([id, result].join("\t"));
}
