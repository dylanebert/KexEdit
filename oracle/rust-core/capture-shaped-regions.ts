import { shapedCases } from "./shaped-region-cases";
import { decimal } from "./shaped-region-transport";

// Argument: absolute path to document.ts in the reference tree.
const { readPrescriptions, resolveRide } = await import(process.argv[2]) as typeof import("../../src/authoring/document");
const ids = process.argv.slice(3);
for (const [id, doc] of Object.entries(shapedCases)) {
    if (ids.length && !ids.includes(id)) continue;
    console.log(`case ${id}`);
    try {
        const { length, lanes } = readPrescriptions(doc);
        const { intents } = resolveRide(doc);
        console.log(`length ${length}`);
        for (const lane of ["pitch", "yaw", "roll", "speed"] as const) {
            for (const region of lanes[lane]) {
                const head = `region ${lane} ${region.start} ${region.end} ${region.quantity}`;
                if (region.quantity === "free") console.log(head);
                else if ("values" in region) {
                    if (!region.transition) throw new Error("expected transition flag");
                    console.log(`${head} transition`);
                    region.values.forEach((value, i) => console.log(`sample ${lane} ${region.start + i} ${decimal(value)}`));
                } else {
                    console.log(`${head} hold ${decimal(region.value)}` + ("accelerationLimit" in region
                        ? ` ${decimal(region.accelerationLimit as number)}` : ""));
                }
            }
        }
        intents.forEach(({ shape, energy }, tick) => {
            if (shape.kind !== "forces") throw new Error(`unexpected ${shape.kind} dispatch`);
            console.log(`intent ${tick} forces ${[shape.normal, shape.lateral, shape.roll].map(decimal).join(" ")} ${energy.kind}` +
                (energy.kind === "driven" ? ` ${decimal(energy.target)} ${decimal(energy.accel)}` : ""));
        });
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        console.log(`error ${error.message}`);
    }
}
