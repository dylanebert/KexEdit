// Run from the repository root with a checkout of the inventory pin.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pin = resolve(process.argv[2]!);
const authoring = (name: string) => pathToFileURL(resolve(pin, "src/authoring", name)).href;
const { openSavedRide, saveKex, solveRide } = await import(authoring("document.ts"));
const { applyOps } = await import(authoring("ops.ts"));
const { rideSession } = await import(authoring("verbs.ts"));
const { observeTrajectory } = await import(pathToFileURL(resolve(pin, "src/trajectory/observe.ts")).href);

for (const version of ["v1-v4", "v5", "v6"]) {
    const text = await Bun.file(`${import.meta.dir}/${version}-motion-reference.jsonl`).text();
    for (const line of text.trimEnd().split("\n")) {
        const fixture = JSON.parse(line);
        if (!fixture.rows) continue;
        const opened = openSavedRide(fixture.text);
        const changed = fixture.edit ? applyOps(opened, fixture.edit) : null;
        const document = changed?.document ?? opened;
        const solved = solveRide(document);
        const summary = await rideSession("", document)("solve", []);
        if (!summary.stdout) throw Error(`cannot capture solve summary: ${summary.error}`);
        const { endTick } = solved.trajectory.header;
        const observe = observeTrajectory(solved.trajectory);
        const observations = [...new Set([0, Math.floor(endTick / 2), endTick, endTick + 1])]
            .map(tick => ({ tick, value: observe(tick) }));
        const execution = solved.ride?.trajectory().ticks;
        // The two marches need not produce the same bits. Record sparse differences
        // relative to the existing policy pin, including negative zeros lost in JSON.
        const differences = (actual: Float32Array, reference: number[]) => {
            if (actual.length !== reference.length) throw Error("packed length changed");
            return Array.from(actual.entries()).flatMap(([index, value]) =>
                Object.is(value, reference[index]) ? [] : [[index, Object.is(value, -0) ? "-0" : value]]);
        };
        const path = solved.ride?.path().path.poses;
        console.log(JSON.stringify({ version: opened.version, name: fixture.name,
            policy: differences(solved.trajectory.ticks, fixture.rows),
            execution: execution ? differences(execution, fixture.rows) : null,
            path: path ? differences(path, fixture.path.poses) : null,
            observations, extremes: JSON.parse(summary.stdout).extremes,
            ...(changed ? {
                before: saveKex(opened), after: saveKex(changed.document),
                inverse: `${JSON.stringify(changed.inverse)}\n`,
            } : {}),
        }));
    }
}
