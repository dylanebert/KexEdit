// Argument: root of an unpacked docs/rust-core-inventory.md pin with dependencies linked.
import { join } from "node:path";
import { unlink } from "node:fs/promises";
import type { RideDocument, RideKey, RideSpan, RollTransition, TargetTransition } from "../../src/authoring/document";
import { laneNames } from "../../src/authoring/prescriptions";
import { motionCapture } from "./legacy-motion-capture";

const original = join(process.argv[2], "src/authoring/document.ts");
const broken = process.argv.includes("--no-speed-split");
const path = broken ? join(process.argv[2], `src/authoring/document-no-split-${process.pid}.ts`) : original;
if (broken) {
    const source = await Bun.file(original).text();
    const correct = 'const limitKeys = parameter === "target" ? span.accel : [];';
    if (!source.includes(correct)) throw new Error("missing speed split control site");
    await Bun.write(path, source.replace(correct, "const limitKeys: RideKey[] = [];"));
}
const { resolveRide }: typeof import("../../src/authoring/document") = await import(path).finally(async () => {
    if (broken) await unlink(path);
});

const motion = process.argv.includes("--motion") ? await motionCapture(process.argv[2]) : undefined;
const fixture = await Bun.file(new URL("legacy-region-cases.tsv", import.meta.url)).text();
const number = (n: number) => Object.is(n, -0) ? "-0" : String(n);
const values = (a: number | readonly number[]) => typeof a === "number" ? number(a) : `[${a.map(number)}]`;
function keys(text: string): RideKey[] {
    return text.split(",").map(key => {
        const [tick, value, ease] = key.split(":");
        return { tick: Number(tick), value: Number(value), ease: ease === "l" ? "linear" : "hold" };
    });
}
for (const [header, ...rows] of fixture.trimEnd().split("\ncase\t").slice(1).map(text => text.split("\n"))) {
    const [name, version] = header.split("\t");
    const spans: RideSpan[] = [];
    const targetTransitions: TargetTransition[] = [];
    const rollTransitions: RollTransition[] = [];
    for (const line of rows) {
        const [kind, a, b, ...fields] = line.split("\t");
        const start = Number(a), end = Number(b);
        if (kind === "S") {
            const [normal, lateral, roll, target, accel] = fields.map(keys);
            spans.push({ start, end, normal, lateral, roll, target, accel });
        } else {
            const [value, shape, controls, pins] = fields;
            const destination = Number(value);
            if (kind === "R") rollTransitions.push({ start, end, destination, shape: "cubic" });
            else targetTransitions.push({ start, end, destination, ...(shape ? { shape: shape as TargetTransition["shape"] } : {}),
                ...(controls && shape === "cubic" ? { bias: Number(controls) } : {}),
                ...(shape === "custom" ? { seed: controls.split(":").map(Number) as unknown as TargetTransition["seed"],
                    keys: pins.split(",").map(pin => {
                        const [offset, value] = pin.split(":").map(Number);
                        return { offset, value };
                    }) } : {}) });
        }
    }
    const doc: RideDocument = { spans, initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 12 },
        constants: { g: 9.81, mass: 1, heartToCom: 0, friction: 0, drag: 0 },
        ...(version === "1" ? { version: 1 } : { version: 2, targetTransitions, rollTransitions }) };
    let resolved: ReturnType<typeof resolveRide>;
    try { resolved = resolveRide(doc); }
    catch (error) {
        if (name !== "v2-sample-overflow" || !(error instanceof Error)) throw error;
        if (!motion) console.log(`${name}\nerror ${error.message}`);
        continue;
    }
    if (name === "v2-sample-overflow") throw new Error(`${name}: expected sampling to fail`);
    if (motion) {
        motion(name, resolved);
        if (name === "v2-seams") motion("v2-after-refusal", resolveRide({ ...doc, initial: { ...doc.initial, speed: -5 } }));
        continue;
    }
    const { lanes, intents } = resolved;
    if (name === "v1-spans") {
        // Authored target holds at 12 throughout [0,6); its first limit change is at 3.
        const first = lanes.speed[0];
        if (first.start !== 0 || first.end !== 3) {
            throw new Error(`${name} speed region at tick 0: expected first boundary 3, got ${first.end}`);
        }
    }
    console.log(name);
    for (const lane of laneNames) {
        for (const region of lanes[lane]) {
            if (region.quantity === "free") throw new Error("expected driven region");
            console.log([lane, region.quantity, region.start, region.end,
                values("value" in region ? region.value : region.values),
                ...("accelerationLimit" in region ? [values(region.accelerationLimit)] : [])].join("\t"));
        }
    }
    for (const [tick, { shape, energy }] of intents.entries()) {
        if (shape.kind !== "forces" || energy.kind !== "driven") throw new Error("expected force/driven intent");
        console.log(["intent", tick, ...[shape.normal, shape.lateral, shape.roll, energy.target, energy.accel].map(number)].join("\t"));
    }
}
