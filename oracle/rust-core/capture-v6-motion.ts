// From the repository root: bun oracle/rust-core/capture-v6-motion.ts /path/to/pin
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pin = resolve(process.argv[2]!);
const moduleAt = (name: string) => pathToFileURL(resolve(pin, "src/authoring", name)).href;
const { openSavedRide, readPrescriptions, resolveRide, solveRide }: typeof import("../../src/authoring/document") =
    await import(moduleAt("document.ts"));
const { valueAt, accelerationLimitAt }: typeof import("../../src/authoring/prescriptions") =
    await import(moduleAt("prescriptions.ts"));
const laneNames = ["pitch", "yaw", "roll", "speed"] as const;
const region = (start: number, quantity: string, values: number[]) => ({start, end: start + values.length, quantity, values});
const ride = {
    kex: 1, version: 6, length: 9,
    initial: { position: [1, 2, 3], rotation: [0, 1, 0, 0], speed: 6 },
    constants: { g: 8, heartToCom: -0.5, heartToRail: -1, mass: 700, friction: 0.03, drag: 0.02 },
    lanes: {
        pitch: [region(0, "pitchRadPerSecond", [0.1, 0.2]), region(2, "pitchRadPerSecond", [0.3, 0.4]),
            region(4, "normalG", [1.1, 1.2]), region(6, "pitchRadPerSecond", [0.01, 0.02, 0.03])],
        yaw: [region(0, "yawRadPerSecond", [0.02, 0.03, 0.04, 0.05]),
            region(4, "lateralG", [0.1, 0.2]), region(6, "yawRadPerSecond", [0.02, 0.03, 0.04])],
        roll: [region(0, "rollRadPerSecond", [0.1, 0.2, 0.3]), region(3, "rollRadPerSecond", [0.4, 0.5, 0.6]),
            region(6, "rollRadPerSecond", [0.03, 0.04, 0.05])],
        speed: [{...region(0, "speedMps", [7, 8, 9]), accelerationLimit: 1.25},
            {...region(3, "speedMps", [8, 9, 7]), accelerationLimit: [2, 3, 4]},
            {start: 6, end: 9, quantity: "free"}],
    },
};
const incompatible = structuredClone(ride);
incompatible.lanes.yaw[1].quantity = "yawRadPerSecond";
const refused = structuredClone(ride);
refused.lanes.pitch[2].values[0] = -100;
const oversized = structuredClone(ride);
oversized.length = Number.MAX_SAFE_INTEGER;
oversized.lanes.pitch = [{start: 0, end: oversized.length, quantity: "normalG", values: [1]}];
for (const [name, raw] of [["seams", ride], ["incompatible", incompatible], ["refused", refused], ["oversized", oversized]] as const) {
    const text = JSON.stringify(raw);
    let document;
    try { document = openSavedRide(text); }
    catch (error) {
        console.log(JSON.stringify({name, text, openError: (error as Error).message}));
        continue;
    }
    const { length, lanes } = readPrescriptions(document);
    const samples = Array.from({length}, (_, tick) => laneNames.map(lane => {
        const r = lanes[lane].find(r => r.start <= tick && tick < r.end)!;
        if (r.quantity === "free") return [r.quantity];
        const value = valueAt(r, tick);
        return r.quantity === "speedMps" ? [r.quantity, value, accelerationLimitAt(r, tick)] : [r.quantity, value];
    }));
    let intents;
    try { ({ intents } = resolveRide(document)); }
    catch (error) {
        console.log(JSON.stringify({name, text, samples, resolutionError: (error as Error).message}));
        continue;
    }
    const { trajectory, refusal, ride: solved } = solveRide(document);
    const path = solved?.path().path;
    console.log(JSON.stringify({name, text, samples, intents, length, header: trajectory.header,
        rows: Array.from(trajectory.ticks), refusal: refusal ?? null,
        path: path ? {header: path.header, poses: Array.from(path.poses)} : null}));
}
