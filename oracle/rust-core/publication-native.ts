import assert from "node:assert/strict";
import { resolve } from "node:path";

const publicationExamples = ["packed_prefix", "place_assets", "validate_prefix", "sample_stations"] as const;
type Example = typeof publicationExamples[number];
let batch: Map<string, string> | undefined;

function buildExamples(names: readonly Example[]): Map<string, string> {
    const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
    const build = Bun.spawnSync(["cargo", "build", "--quiet", "--locked", "--release", "--features", "policy-test",
        ...names.flatMap(name => ["--example", name]), "--message-format=json"], { cwd: kernel, stderr: "inherit" });
    assert.equal(build.exitCode, 0, `native release build: ${names.join(", ")}\n${build.stdout}`);
    // Cargo reports the path even for a fresh artifact, including configured target directories.
    const artifacts = new Map<string, string>();
    for (const line of build.stdout.toString().trim().split("\n")) {
        const record = JSON.parse(line);
        if (record.reason === "compiler-artifact" && record.target.kind.includes("example") && record.executable) {
            artifacts.set(record.target.name, record.executable);
        }
    }
    return artifacts;
}

export function buildPublicationExample(name: Example, override?: string): string {
    if (override) return resolve(override);
    const artifacts = process.env.KEXEDIT_BATCH_PUBLICATION === "1"
        ? (batch ??= buildExamples(publicationExamples)) : buildExamples([name]);
    const executable = artifacts.get(name);
    assert(executable, `missing native release executable: ${name}`);
    return executable;
}
