import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { evaluateLimit, resolveLimit } from "./resource.example";
import { tickAt } from "./trajectory";

const limited = `${import.meta.dir}/resources/limited.json`;
const limitedPin = "564944bf2b736458fb4ddda089ce05192f9c7938ad94725cdf5b8918590653a0";
const stronger = `${import.meta.dir}/resources/stronger.json`;
const strongerPin = "b26f6fc5fd1db15a804dbac012912fd5641117c6860212b39006ca696c331a20";

function withSnapshot(run: (path: string) => void) {
    const dir = mkdtempSync(`${tmpdir()}/kexedit-limit-`);
    try { run(`${dir}/snapshot.json`); }
    finally { rmSync(dir, { recursive: true, force: true }); }
}

test("resource binding rejects missing, stale and incompatible snapshots", () => withSnapshot(path => {
    expect(() => resolveLimit(path, limitedPin)).toThrow("ENOENT");
    const bytes = readFileSync(limited, "utf8");
    writeFileSync(path, `${bytes} `);
    expect(() => resolveLimit(path, limitedPin)).toThrow("snapshot SHA-256 mismatch");
    for (const [field, value] of [["schema", "v2"], ["unit", "g"], ["frame", "world"]]) {
        const invalid = JSON.stringify({ ...JSON.parse(bytes), [field]: value });
        writeFileSync(path, invalid);
        const pin = createHash("sha256").update(invalid).digest("hex");
        expect(() => resolveLimit(path, pin)).toThrow(`invalid limit ${field}`);
    }
}));

// -2: average 9 m/s for 1 s. -8: average 8 m/s for 0.5 s, then 6 m/s for 0.5 s.
for (const [path, pin, distance, speed] of [[limited, limitedPin, 9, 8], [stronger, strongerPin, 7, 6]] as const) {
    test(`resource analytic: ${distance} m and ${speed} m/s`, () => {
        const { trajectory, refusal, ride } = evaluateLimit(resolveLimit(path, pin));
        expect(refusal).toBeUndefined();
        expect(ride).toBeDefined();
        expect(trajectory.header).toMatchObject({ endTick: 100, endReason: "complete" });
        const end = tickAt(trajectory, 100);
        expect(end.distance).toBeCloseTo(distance, 9);
        expect(end.speed).toBeCloseTo(speed, 9);
        expect(end.position[0]).toBeCloseTo(-distance, 9);
        expect(end.position[1]).toBeCloseTo(0, 9);
        expect(end.position[2]).toBeCloseTo(0, 9);
    });
}

test("resource binding requires explicit CLI input from an empty working directory", () => withSnapshot(path => {
    for (const args of [[], [limited]]) {
        const result = Bun.spawnSync([process.execPath, `${import.meta.dir}/resource.example.ts`, ...args], {
            cwd: dirname(path),
        });
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr.toString()).toContain("expected a snapshot path and SHA-256 pin");
        expect(result.stdout.toString()).toBe("");
    }
}));

test("resource replay requires the pin to change when the snapshot is substituted", () => withSnapshot(path => {
    const run = (pin: string) => Bun.spawnSync([process.execPath, `${import.meta.dir}/resource.example.ts`, path, pin]);
    writeFileSync(path, readFileSync(limited));
    const first = run(limitedPin);
    const replay = run(limitedPin);
    expect(first.exitCode).toBe(0);
    expect(replay.exitCode).toBe(0);
    expect(replay.stdout.toString()).toBe(first.stdout.toString());
    writeFileSync(path, readFileSync(stronger));
    const stale = run(limitedPin);
    expect(stale.exitCode).toBe(1);
    expect(stale.stdout.toString()).toBe("");
    expect(stale.stderr.toString()).toContain("snapshot SHA-256 mismatch");
    const substitution = run(strongerPin);
    expect(substitution.exitCode).toBe(0);
    expect(JSON.parse(first.stdout.toString()).distance).toBeCloseTo(9, 9);
    expect(JSON.parse(substitution.stdout.toString()).distance).toBeCloseTo(7, 9);
}));
