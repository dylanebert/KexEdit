// From the repository root: bun oracle/rust-core/capture-legacy-ride.ts /path/to/pin
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pin = resolve(process.argv[2]!);
const moduleAt = (name: string) => pathToFileURL(resolve(pin, "src/authoring", name)).href;
const { openSavedRide, readPrescriptions, resolveRide, solveRide }: typeof import("../../src/authoring/document") =
    await import(moduleAt("document.ts"));
const { valueAt, accelerationLimitAt }: typeof import("../../src/authoring/prescriptions") =
    await import(moduleAt("prescriptions.ts"));
async function cases(file: string) {
    return new Map<string, string>((await Bun.file(`${import.meta.dir}/${file}-cases.jsonl`).text())
        .trim().split("\n").map(line => JSON.parse(line)));
}
const v1 = await cases("legacy-v1");
const v2 = await cases("legacy-v2");
const v34 = await cases("legacy-v3-v4");
const endpoint = JSON.parse(v1.get("legal-end-key")!);
const following = structuredClone(endpoint.spans[0]);
following.start = 4;
following.end = 7;
for (const lane of ["normal", "lateral", "roll", "target", "accel"]) {
    following[lane] = [{ ...following[lane][0], tick: 4 }];
}
endpoint.spans.push(following);
const refusal = structuredClone(endpoint);
refusal.initial.speed = -5;
const stalled = JSON.parse(v34.get("v3-body-rates-driven")!);
stalled.energy = { kind: "free" };
stalled.initial.speed = 0;
stalled.span.parameters = {pitchRadPerSecond: 0, yawRadPerSecond: 0, rollRadPerSecond: 0};
const transitions = JSON.parse(v2.get("both-lists")!);
transitions.spans[0].accel.push({tick: 17, value: 4, ease: "linear"}, {tick: 20, value: 1, ease: "hold"});
const overflow = structuredClone(transitions);
overflow.initial.speed = 0; // Sampling must fail before the force policy can refuse at tick 0.
overflow.spans[0].target[0].value = -Number.MAX_VALUE;
overflow.targetTransitions = [{start: 1, end: 5, destination: Number.MAX_VALUE, shape: "custom",
    seed: [0, 0, 0, 0, 1], keys: [{offset: 2, value: -Number.MAX_VALUE}]}];
const refusedBeforeGeometry = JSON.parse(v34.get("v4-driven-distinct-target")!);
refusedBeforeGeometry.initial.speed = 0;

for (const [name, text] of new Map([
    ["endpoint", JSON.stringify(endpoint)], ["refused", JSON.stringify(refusal)],
    ["transitions", JSON.stringify(transitions)], ["stalled", JSON.stringify(stalled)],
    ["sample-overflow", JSON.stringify(overflow)], ["refused-before-geometry", JSON.stringify(refusedBeforeGeometry)],
    ...[...v1, ...v2, ...v34].filter(([name]) => ["root-before-state", "target-before-roll",
        "v3-driven-distinct-target", "v3-first-nonfinite-before-energy", "v4-handoffs",
        "v4-driven-distinct-target", "v4-unmarked-geometry-free", "v4-gap-before-definition"].includes(name)),
])) {
    let document;
    try { document = openSavedRide(text); }
    catch (error) {
        console.log(JSON.stringify({name, text, openError: (error as Error).message}));
        continue;
    }
    let prescriptions;
    try { prescriptions = readPrescriptions(document); }
    catch (error) {
        console.log(JSON.stringify({name, text, sampleError: (error as Error).message}));
        continue;
    }
    const { length, lanes } = prescriptions;
    const samples = Array.from({length}, (_, tick) => (["pitch", "yaw", "roll", "speed"] as const).map(lane => {
        const region = lanes[lane].find(r => r.start <= tick && tick < r.end)!;
        if (region.quantity === "free") return [region.quantity];
        const value = valueAt(region, tick);
        return region.quantity === "speedMps" ? [region.quantity, value, accelerationLimitAt(region, tick)] : [region.quantity, value];
    }));
    const { intents } = resolveRide(document);
    const base = {name, text, length, samples, intents};
    try {
        const { trajectory, refusal, ride } = solveRide(document);
        const path = ride?.path().path;
        console.log(JSON.stringify({...base, header: trajectory.header, rows: Array.from(trajectory.ticks), refusal: refusal ?? null,
            path: path ? {header: path.header, poses: Array.from(path.poses)} : null}));
    } catch (error) {
        console.log(JSON.stringify({...base, evaluationError: (error as Error).message}));
    }
}
