import { test } from "bun:test";
import { join } from "node:path";
import type { LaneDocument } from "../../src/authoring/document";
import { compareShaped } from "./shaped-region-comparison";
import { canonicalRows, encodeFields } from "./shaped-region-transport";
import { shapedCases } from "./shaped-region-cases";

const kernel = join(import.meta.dir, "../../src/trajectory/kernel");
const build = Bun.spawnSync(["cargo", "build", "--locked", "--features", "policy-test", "--example", "sample_shaped_regions"],
    { cwd: kernel, env: { ...process.env, CARGO_TARGET_DIR: join(kernel, "target") }, stderr: "inherit" });
if (build.exitCode !== 0) throw new Error(`native shaped region driver build failed (${build.exitCode})`);

function native(doc: LaneDocument): string[] {
    const child = Bun.spawnSync([join(kernel, "target/debug/examples/sample_shaped_regions")],
        { stdin: Buffer.from(encodeFields(doc)), stderr: "inherit" });
    if (child.exitCode !== 0) throw new Error(`native shaped region driver failed (${child.exitCode})`);
    return canonicalRows(child.stdout.toString());
}

for (const [id, doc] of Object.entries(shapedCases)) {
    test(id, () => {
        compareShaped("native debug", id, native(doc));
    });
}
