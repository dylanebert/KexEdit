import assert from "node:assert/strict";
import { resolve } from "node:path";

export function buildPublicationExample(name: string, override?: string): string {
    if (override) return resolve(override);
    const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
    const build = Bun.spawnSync(["cargo", "build", "--quiet", "--locked", "--release", "--features", "policy-test",
        "--example", name, "--message-format=json"], { cwd: kernel, stderr: "inherit" });
    assert.equal(build.exitCode, 0, `native release build: ${name}\n${build.stdout}`);
    // Cargo reports the path even for a fresh artifact, including configured target directories.
    const artifact = build.stdout.toString().trim().split("\n").map(line => JSON.parse(line))
        .find(record => record.reason === "compiler-artifact" && record.target.name === name && record.executable);
    assert(artifact, `missing native release executable: ${name}`);
    return artifact.executable;
}
