import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNative, kernel } from "./motion-source-native";
import { compareExecution } from "./motion-execution-native";

const scratch = mkdtempSync(join(tmpdir(), "kexedit-motion-capacity-"));
try {
    cpSync(kernel, scratch, { recursive: true, filter: path => path !== join(kernel, "target") });
    const path = join(scratch, "motion.rs");
    const source = readFileSync(path, "utf8");
    const needle = "capacities(prefix.length, travel, spacing)";
    assert.equal(source.split(needle).length, 2, "expected one execution sizing call");
    writeFileSync(path, source.replace(needle, "capacities(trajectory.inputs.len(), travel, spacing)"));
    const binary = buildNative(scratch);
    assert.throws(() => compareExecution(binary, "authored-capacity"), /expected pass 2 0 0 1, got edit error ride capacity: 2049 ticks exceed 1024$/);
} finally {
    rmSync(scratch, { recursive: true, force: true });
}
