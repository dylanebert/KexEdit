import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kernel } from "./motion-target";

export async function withMutation(file: string, needle: string, replacement: string, check: (cwd: string) => void | Promise<void>) {
    const scratch = mkdtempSync(join(tmpdir(), "kexedit-motion-"));
    try {
        cpSync(kernel, scratch, { recursive: true, filter: path => path !== join(kernel, "target") });
        const path = join(scratch, file);
        const source = readFileSync(path, "utf8");
        assert.equal(source.split(needle).length, 2, `expected one mutation site in ${file}`);
        writeFileSync(path, source.replace(needle, replacement));
        await check(scratch);
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}
