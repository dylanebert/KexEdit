import { evaluateRide } from "../../src/trajectory/ride";
import type { PassResult } from "../../src/trajectory/execution";
import type { RideSource } from "../../src/trajectory/ride";
import { type Edit, cases, digest } from "./motion-execution-cases";
import { word } from "./motion-source-cases";

export function captureExecution(source: RideSource, edits: Edit[], pack = digest) {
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
                lines.push(`ticks ${t.version} ${t.count} ${t.endReason} ${pack(Array.from(ticks, word).join(" "))}`);
                lines.push(`path ${generation} ${h.version} ${h.count} ${word(h.spacing)} ${word(h.length)} ${pack(Array.from(path.poses, word).join(" "))}`);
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
    return lines;
}

if (import.meta.main) for (const [id, { source, edits = [] }] of Object.entries(cases)) {
    console.log(JSON.stringify({ id, lines: captureExecution(source, edits) }));
}
