import { test } from "bun:test";
import { resolvePrescriptions } from "../../src/authoring/prescriptions";
import { run } from "../../src/trajectory/policies";
import { check } from "./compare";
import { regionCases } from "./region-cases";
import { capture, compareResolution, readExpected } from "./regions";

const expected = await readExpected();

const resolve: typeof resolvePrescriptions = process.env.KEX_REGION_REFERENCE
    ? (await import(process.env.KEX_REGION_REFERENCE)).resolvePrescriptions : resolvePrescriptions;

for (const { id, length, lanes } of regionCases) {
    test(id, () => compareResolution(`reference ${id}`, capture(resolve, length, lanes), expected[id]));
    if (id === "bad suffix after force refusal") test("valid prefix would refuse at tick zero", () => {
        const prefix = resolve(2, lanes);
        const { trajectory: { header }, refusal } = run(
            { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 1, distance: 0 }, prefix, 100,
            { g: 8, mass: 1, heartToCom: 0, friction: 0, drag: 0 },
        );
        check(id, "endTick", header.endTick, 0);
        check(id, "endReason", header.endReason, "unsatisfiable");
        check(id, "refusal.quantity", refusal?.quantity, "speed magnitude");
    });
}
