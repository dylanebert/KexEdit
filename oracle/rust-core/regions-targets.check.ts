import { beforeAll, expect, test } from "bun:test";
import type { PrescriptionLanes } from "../../src/authoring/prescriptions";
import { cases, constants, rate, straight, verify, type Case } from "../../tests/driven-policy/cases";
import { forceCases } from "../../tests/driven-policy/forces";
import { check } from "./compare";
import { loadRegions, targets, type PolicyTrace } from "./policy-targets";
import { regionCases } from "./region-cases";
import { compareResolution, readExpected } from "./regions";

const expected = await readExpected();
const staggered = regionCases[0];
const initial = straight(1);
const earlyRefusal: PolicyTrace = {
    verdict: "unsatisfiable", states: [initial], inputs: [], diagnostic: undefined,
    refusal: { lane: "forces", quantity: "speed magnitude", reason: "unsatisfiable", tick: 0, need: 5, have: 1 },
};

// Express the analytic policy fixtures as normalized regions, one scalar per
// interval. The target still has to resolve every region before marching.
function asLanes(fixture: Case): PrescriptionLanes {
    const pitch: PrescriptionLanes["pitch"][number][] = [], yaw: PrescriptionLanes["yaw"][number][] = [];
    const roll: PrescriptionLanes["roll"][number][] = [], speed: PrescriptionLanes["speed"][number][] = [];
    for (const [start, { shape, energy }] of fixture.intents.entries()) {
        const bounds = { start, end: start + 1 };
        if (shape.kind === "forces") {
            pitch.push({ ...bounds, quantity: "normalG", value: shape.normal });
            yaw.push({ ...bounds, quantity: "lateralG", value: shape.lateral });
            roll.push({ ...bounds, quantity: "rollRadPerSecond", value: shape.roll });
        } else if (shape.kind === "rates") {
            pitch.push({ ...bounds, quantity: "pitchRadPerSecond", value: shape.omega[0] });
            yaw.push({ ...bounds, quantity: "yawRadPerSecond", value: shape.omega[1] });
            roll.push({ ...bounds, quantity: "rollRadPerSecond", value: shape.omega[2] });
        } else {
            pitch.push({ ...bounds, quantity: "pitchRadPerMeter", value: shape.radiansPerMeter[0] });
            yaw.push({ ...bounds, quantity: "yawRadPerMeter", value: shape.radiansPerMeter[1] });
            roll.push({ ...bounds, quantity: "rollRadPerMeter", value: shape.radiansPerMeter[2] });
        }
        speed.push(energy.kind === "free" ? { ...bounds, quantity: "free" }
            : { ...bounds, quantity: "speedMps", value: energy.target, accelerationLimit: energy.accel });
    }
    return { pitch, yaw, roll, speed };
}

for (const target of targets) {
    let run: Awaited<ReturnType<typeof loadRegions>>;
    beforeAll(async () => { run = await loadRegions(target); }, 30_000);

    for (const tick of [3, 8]) test(`${target}: intent perturbation at tick ${tick} preserves the refused trace`, () => {
        const id = `${target} ${staggered.id}`;
        const base = run(id, staggered.length, staggered.lanes, initial, 100, constants);
        compareResolution(id, base.error ?? base.intents, expected[staggered.id]);
        check(id, "baseline trace", base.trace, earlyRefusal);
        const speed = staggered.lanes.speed.map(region => {
            if (region.quantity !== "speedMps" || tick < region.start || tick >= region.end) return region;
            const limit = region.accelerationLimit;
            return { ...region, accelerationLimit: typeof limit === "number"
                ? Array.from({ length: region.end - region.start }, (_, i) => region.start + i === tick ? 0 : limit)
                : limit.map((value, i) => region.start + i === tick ? 0 : value) };
        });
        const changed = run(id, staggered.length, { ...staggered.lanes, speed }, initial, 100, constants);
        check(id, "unchanged trace", changed.trace, base.trace);
        expect(() => compareResolution(id, changed.error ?? changed.intents, expected[staggered.id]))
            .toThrow(`${id} tick ${tick}.energy.accel: expected -0, got 0`);
    });

    for (const { id: name, length, lanes } of regionCases) test(`${target}: ${name}`, () => {
        const id = `${target} ${name}`;
        const result = run(id, length, lanes, initial, 100, constants);
        compareResolution(id, result.error ?? result.intents, expected[name]);
        if (typeof expected[name] === "string") check(id, "trace on resolution error", result.trace, undefined);
        if (name === "bad suffix after force refusal") {
            const prefix = run(id, 2, lanes, initial, 100, constants);
            check(id, "valid prefix trace", prefix.trace, earlyRefusal);
        }
    });

    const qualified = [...cases.filter(fixture => !fixture.id.startsWith("geometry guard") || fixture.id === "geometry guard free"),
        ...forceCases.filter(fixture => fixture.id === "force refusal after accepted prefix" || fixture.id === "force lateral circular arc")];
    for (const fixture of qualified) test(`${target}: composed ${fixture.id}`, () => {
        const id = `${target} composed ${fixture.id}`;
        const result = run(id, fixture.intents.length, asLanes(fixture), fixture.initial, rate, fixture.constants ?? constants);
        if (!result.trace) throw new Error(`${id}: ${result.error}`);
        compareResolution(id, result.intents, fixture.intents);
        check(id, "verdict", result.trace.verdict, fixture.states ? fixture.refusal?.reason ?? "complete" : "evaluation-error");
        verify(id, fixture, result.trace);
    });
}
