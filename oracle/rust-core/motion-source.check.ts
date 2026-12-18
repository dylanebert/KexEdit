import { test } from "bun:test";
import assert from "node:assert/strict";
import { KERNEL_WASM_BASE64 } from "../../src/trajectory/kernel.wasm";
import { kernel } from "./motion-target";

test("the shipped shared-memory module matches both the pin and the release build", () => {
    const sha = new Bun.CryptoHasher("sha256").update(Buffer.from(KERNEL_WASM_BASE64, "base64")).digest("hex");
    assert.equal(sha, "a5518b3221278e433773188da9a9d30b5edd7b49c7fe819328e290bb6cc1ec93");
    const build = Bun.spawnSync(["bun", "build.ts", "--check"], { cwd: kernel });
    assert.equal(build.exitCode, 0, `${build.stdout}${build.stderr}`);
}, 30_000);
