import { openSavedRide, solveRide } from "../src/authoring/document";
import { visitSegments } from "../src/path/segments";
import type { Vec3 } from "../src/path/path";

function exportRide(document: string) {
    const { ride, trajectory } = solveRide(openSavedRide(document));
    const { endReason, endTick } = trajectory.header;
    const lines: Record<number, Vec3[]> = {};
    if (ride) visitSegments(ride.path().path, (a, b, color) => (lines[color] ??= []).push(a, b));
    return { endReason, endTick, lines };
}

try {
    console.log(JSON.stringify(exportRide(await Bun.file(process.argv[2]).text())));
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
