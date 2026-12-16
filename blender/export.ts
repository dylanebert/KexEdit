import { openSavedRide, solveRide } from "../src/authoring/document";
import { visitSegments } from "../src/path/segments";
import type { Vec3 } from "../src/path/path";

try {
    const { ride, trajectory } = solveRide(openSavedRide(await Bun.file(process.argv[2]).text()));
    const { endReason, endTick } = trajectory.header;
    const lines: Record<number, Vec3[]> = {};
    if (ride) visitSegments(ride.path().path, (a, b, color) => (lines[color] ??= []).push(a, b));
    console.log(JSON.stringify({ endReason, endTick, lines }));
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
