import { resolve } from "node:path";

const [, , pin] = process.argv;
if (!pin) throw new Error("expected an absolute checkout of the inventory pin");
const { createRide } = await import(resolve(pin, "src/trajectory/execution.ts")) as typeof import("../../src/trajectory/execution");
const ride = createRide({ chunk: 4, ticks: 4, poses: 6, rate: 1, spacing: 0.5,
    constants: { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 } });
const inputs = (batch: string) => batch.split(",").map((row) => {
    const [a, yaw = "0"] = row.split(":");
    return { omega: [0, Number(yaw), 0] as [number, number, number], a: Number(a) };
});
const read = () => {
    const { generation, path: { header: { count, length }, poses } } = ride.path();
    return [generation, count, length, Buffer.from(poses.buffer, poses.byteOffset, poses.byteLength).toString("hex")];
};
const cases = await Bun.file(new URL("path-dirty-cases.tsv", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    const [id, op, arg, batch] = line.split("\t");
    let result: unknown[] = ["ok"];
    try {
        switch (op) {
            case "initial": ride.setInitial({ position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: Number(arg), distance: Number(batch ?? 0) }); break;
            case "set": ride.setInputs(inputs(arg)); break;
            case "edit": ride.editInputs(Number(arg), inputs(batch)); break;
            case "march": result = [ride.march()]; break;
            case "pass": {
                const { generation, restart, dirty: { first, end } } = ride.pass();
                result = [generation, restart, first, end];
                try { result.push(...read().slice(1)); }
                catch (error) { result.push((error as Error).message); }
                break;
            }
            case "read": result = read(); break;
            default: throw new Error(`unknown operation ${op}`);
        }
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        result = [error.message];
    }
    console.log([id, ...result].join("\t"));
}
