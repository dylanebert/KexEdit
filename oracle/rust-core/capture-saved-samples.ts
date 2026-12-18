// Capture the sample request at the inventory pin, not at the Rust candidate.
import { resolve } from "node:path";

const root = resolve(process.argv[2]);
const { openSavedRide, readPrescriptions } = await import(`${root}/src/authoring/document.ts`) as typeof import("../../src/authoring/document");
const { rideSession } = await import(`${root}/src/authoring/verbs.ts`) as typeof import("../../src/authoring/verbs");
const rawJSON = (JSON as typeof JSON & { rawJSON(text: string): object }).rawJSON;
const serialize = (value: unknown) => JSON.stringify(value, (_, item) => Object.is(item, -0) ? rawJSON("-0") : item);
const lanes = ["pitch", "yaw", "roll", "speed"] as const;
const legacyKeys = { pitch: "normal", yaw: "lateral", roll: "roll", speed: "target" } as const;

async function capture(name: string, text: string, ties = false) {
    const document = openSavedRide(text);
    const { length, lanes: regions } = readPrescriptions(document);
    const request = rideSession("unused", document);
    const samples = [];
    for (let tick = -1; tick <= length; tick++) {
        const result = await request("sample", [String(tick)]);
        if ("error" in result) {
            if (result.code !== 1 || result.error !== `sample tick: expected an integer in [0, ${length})`) throw new Error(result.error);
            samples.push({ tick, error: result.error });
            continue;
        }
        const sample = JSON.parse(result.stdout);
        // Only the v2 curve fixture needs rounding allowance: its computed
        // values have magnitude <= 20 and the formula uses short arithmetic
        // chains on intervals at least one tick wide. Never allow a zero-sign change.
        // A transition region can include exact authored keys, transition
        // endpoints and custom pins. Its flag alone does not imply interpolation.
        const rounded = document.version === 2 ? lanes.filter(lane => {
            const region = regions[lane].find(region => region.start <= tick && tick < region.end);
            if (!region || !("transition" in region && region.transition)) return false;
            const span = document.spans.find(span => span.start <= tick && tick < span.end)!;
            if (span[legacyKeys[lane]].some(key => key.tick === tick)) return false;
            const transitions = lane === "speed" ? document.targetTransitions : lane === "roll" ? document.rollTransitions : [];
            return !transitions?.some(transition => transition.start === tick || transition.end === tick ||
                ("keys" in transition && transition.keys?.some(pin => transition.start + pin.offset === tick)));
        }) : [];
        samples.push({ tick, lanes: lanes.map(lane => sample[lane]), rounded });
    }
    let extremes;
    if (ties) {
        const result = await request("solve", []);
        if ("error" in result) throw new Error(result.error);
        const solved = JSON.parse(result.stdout);
        if (solved.endReason !== "complete" || solved.endTick !== length) throw new Error(result.stdout);
        extremes = solved.extremes;
    }
    console.log(serialize({ name, version: document.version, text, samples, extremes }));
}

for (const [file, names] of [
    ["v1-v4", ["endpoint", "refused", "transitions", "stalled", "v4-handoffs"]],
    ["v5", ["refused"]],
    ["v6", ["seams", "refused", "incompatible"]],
] as const) {
    const rows = (await Bun.file(`${import.meta.dir}/${file}-motion-reference.jsonl`).text()).trimEnd().split("\n").map(line => JSON.parse(line));
    for (const name of names) await capture(name, rows.find(row => row.name === name).text);
    if (file === "v1-v4") {
        const reverse = JSON.parse(rows.find(row => row.name === "endpoint").text);
        for (const span of reverse.spans) for (const key of span.target) key.value = -key.value;
        reverse.initial.speed *= -1;
        reverse.spans[0].lateral[0].value = -0;
        await capture("reverse hold", serialize(reverse));
    }
    if (file === "v5") {
        const doc = JSON.parse(rows.find(row => row.name === "refused").text);
        doc.initialLanes.yaw.value = -0;
        doc.transitions = [[1, 3, 2], [3, 5, 4]].map(([start, end, to]) =>
            ({ lane: "pitch", quantity: "normalG", start, end, to, shape: { id: "linear", params: null } }));
        await capture("centers and holds", serialize(doc));
    }
}
const length = 6, zeros = [0, 0, 0, 0, 0, 0];
const angular = (quantity: string, values = zeros) => [{ start: 0, end: length, quantity, values }];
await capture("vertical stop", serialize({
    version: 6, length,
    initial: { position: [0, 0, 0], rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], speed: 1 },
    constants: { g: 8, heartToCom: 0, mass: 1, friction: 0, drag: 0 },
    lanes: {
        pitch: angular("pitchRadPerSecond", [0, 0, -0, 0, 0, 0]),
        yaw: angular("yawRadPerSecond"), roll: angular("rollRadPerSecond"),
        speed: [{ start: 0, end: length, quantity: "speedMps", values: [2, 2, 1, -0, 0, 0], accelerationLimit: 100 }],
    },
}), true);
