// Argument: root of the unpacked inventory pin with dependencies linked.
import { join } from "node:path";
import { unlink } from "node:fs/promises";
import type { BodyRateDocument, HandoffDocument } from "../../src/authoring/document";
import { motionCapture } from "./legacy-motion-capture";

const original = join(process.argv[2], "src/authoring/document.ts");
const swap = process.argv.includes("--swap-units");
const path = swap ? join(process.argv[2], `src/authoring/document-swapped-${process.pid}.ts`) : original;
if (swap) {
    const source = await Bun.file(original).text();
    const mapping = /(quantity: ")(pitch|yaw|roll)RadPerMeter(", value: p\.\2RadPerMeter)/g;
    if ([...source.matchAll(mapping)].length !== 3) throw new Error("missing geometry unit control sites");
    await Bun.write(path, source.replace(mapping, "$1$2RadPerSecond$3"));
}
const { readPrescriptions, resolveRide }: typeof import("../../src/authoring/document") = await import(path).finally(async () => {
    if (swap) await unlink(path);
});

const motion = process.argv.includes("--motion") ? await motionCapture(process.argv[2]) : undefined;
const fixture = await Bun.file(new URL("legacy-span-cases.tsv", import.meta.url)).text();
const number = (n: number) => Object.is(n, -0) ? "-0" : String(n);
const lanes = ["pitch", "yaw", "roll", "speed"] as const;
const emit = (...fields: (string | number)[]) => console.log(fields.map(v => typeof v === "number" ? number(v) : v).join("\t"));
for (const [header, ...rows] of fixture.trimEnd().split("\ncase\t").slice(1).map(text => text.split("\n"))) {
    const [name, version, speed, kind, target, accel] = header.split("\t");
    const spans = rows.map(row => {
        const [definition, ...numbers] = row.split("\t");
        const [start, end, x, y, z] = numbers.map(Number);
        switch (definition) {
            case "body-rates": return { definition, start, end, parameters: {
                pitchRadPerSecond: x, yawRadPerSecond: y, rollRadPerSecond: z,
            } } as const;
            case "forces": return { definition, start, end, parameters: { normalG: x, lateralG: y, rollRadPerSecond: z } } as const;
            case "geometry": return { definition, start, end, parameters: {
                pitchRadPerMeter: x, yawRadPerMeter: y, rollRadPerMeter: z,
            } } as const;
            default: throw new Error(`unknown definition ${definition}`);
        }
    });
    const state = { initial: { position: [0, 0, 0] as const, rotation: [0, 0, 0, 1] as const, speed: Number(speed) },
        constants: { g: 9.81, mass: 1, heartToCom: 0, friction: 0, drag: 0 },
        energy: kind === "free" ? { kind } as const : { kind: "driven", target: Number(target), accel: Number(accel) } as const };
    const [first] = spans;
    const handoffs = spans.filter(span => span.definition !== "body-rates");
    let doc: BodyRateDocument | HandoffDocument;
    if (version === "3" && spans.length === 1 && first.definition === "body-rates") doc = { ...state, version: 3, span: first };
    else if (version === "4" && handoffs.length === spans.length) doc = { ...state, version: 4, spans: handoffs };
    else throw new Error(`${name}: spans do not match version ${version}`);

    if (motion) {
        motion(name, resolveRide(doc));
        continue;
    }
    const prescriptions = readPrescriptions(doc);
    if (name === "v4-both-seams") {
        // The authored middle span starts at 2 and prescribes curvature, not angular velocity.
        const actual = prescriptions.lanes.pitch.find(r => r.start === 2)?.quantity;
        if (actual !== "pitchRadPerMeter") throw new Error(`${name} pitch tick 2: expected pitchRadPerMeter, got ${actual}`);
    }
    emit(name, prescriptions.length);
    for (const lane of lanes) {
        for (const region of prescriptions.lanes[lane]) {
            const head = [lane, region.quantity, region.start, region.end] as const;
            if (region.quantity === "free") emit(...head);
            else if (!("value" in region) || ("accelerationLimit" in region && typeof region.accelerationLimit !== "number")) {
                throw new Error(`${name} ${lane} tick ${region.start}: expected scalar region`);
            } else emit(...head, region.value, ...("accelerationLimit" in region ? [region.accelerationLimit] : []));
        }
    }
    for (const [tick, { shape, energy }] of resolveRide(doc).intents.entries()) {
        const values = shape.kind === "rates" ? shape.omega : shape.kind === "geometry" ? shape.radiansPerMeter
            : [shape.normal, shape.lateral, shape.roll];
        emit("intent", tick, shape.kind, ...values, energy.kind, ...(energy.kind === "free" ? [] : [energy.target, energy.accel]));
    }
}
