import { evaluateRide } from "../../src/trajectory/ride";
import type { PassResult } from "../../src/trajectory/execution";
import { cases, digest } from "./motion-execution-cases";
import { word } from "./motion-source-cases";

for (const [id, { source, edits = [] }] of Object.entries(cases)) {
    let lines: string[] = [];
    try {
        const { ride } = evaluateRide(source);
        if (!ride) lines.push("none");
        else {
            const snapshot = (pass?: PassResult) => {
                const { generation, path } = ride.path();
                const { header: t, ticks } = ride.trajectory();
                const h = path.header;
                if (pass) lines.push(`pass ${pass.generation} ${pass.restart} ${pass.dirty.first} ${pass.dirty.end}`);
                lines.push(`ticks ${t.version} ${t.count} ${t.endReason} ${digest(Array.from(ticks, word).join(" "))}`);
                lines.push(`path ${generation} ${h.version} ${h.count} ${word(h.spacing)} ${word(h.length)} ${digest(Array.from(path.poses, word).join(" "))}`);
            };
            snapshot();
            for (const { from, count, input } of edits) {
                try {
                    ride.editInputs(from, Array(count).fill(input));
                    snapshot(ride.pass());
                } catch (error) {
                    if (!(error instanceof Error)) throw error;
                    lines.push(`edit error ${error.message}`);
                    snapshot();
                }
            }
        }
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        lines = [`error ${error.message}`];
    }
    console.log(JSON.stringify({ id, lines }));
}
