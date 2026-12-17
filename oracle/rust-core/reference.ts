import { join } from "node:path";

export { openSavedRide } from "../../src/authoring/document";
export { poseAt } from "../../src/path/path";
export { pathOffsetPose } from "../../src/path/placement";
export { createRide } from "../../src/trajectory/execution";
export { observeTrajectory } from "../../src/trajectory/observe";
export { resample } from "../../src/trajectory/resample";
export { evaluateRide } from "../../src/trajectory/ride";
export { readTrajectory, tickAt } from "../../src/trajectory/trajectory";

export function command(verb: string, file: string, ...args: string[]) {
    const cli = join(import.meta.dir, "../../src/authoring/cli.ts");
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, cli, verb, file, ...args]);
    return { code: exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}
