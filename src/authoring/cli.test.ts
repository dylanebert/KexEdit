import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openRide, saveRide } from "./document";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const fixture = Bun.file(new URL("./straight.ride.json", import.meta.url));

function run(...args: string[]) {
    return Bun.spawnSync([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
}

test("saved straight completes; saved edit refuses at tick 25 with the analytic prefix", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const original = join(dir, "original.json");
        const edited = join(dir, "edited.json");
        const text = await fixture.text();
        await Bun.write(original, saveRide(openRide(text)));
        const complete = run("solve", original);
        expect(complete.exitCode, complete.stderr.toString()).toBe(0);
        const solved = JSON.parse(complete.stdout.toString());
        expect(solved).toMatchObject({ length: 100, endTick: 100, endReason: "complete", refusal: null,
            endpoint: { speed: 6 } });
        expect(solved.endpoint.position[0]).toBeCloseTo(0, 5);
        expect(solved.endpoint.position[1]).toBeCloseTo(0, 5);
        expect(solved.endpoint.position[2]).toBeCloseTo(-6, 5);
        const edit = run("set-key", original, "0", "normal", "25", "-1", "hold");
        expect(edit.exitCode, edit.stderr.toString()).toBe(0);
        const output = edit.stdout.toString();
        expect(output).toBe(saveRide(openRide(output)));
        expect(openRide(output).spans[0].normal.at(-1)).toEqual({ tick: 25, value: -1, ease: "hold" });
        expect(await Bun.file(original).text()).toBe(text);
        await Bun.write(edited, output);
        const refuse = run("solve", edited);
        expect(refuse.exitCode, refuse.stderr.toString()).toBe(0);
        const refused = JSON.parse(refuse.stdout.toString());
        expect(refused).toMatchObject({ length: 100, endTick: 25, endReason: "unsatisfiable",
            refusal: { tick: 25, lane: "forces", quantity: "normal discriminant", reason: "unsatisfiable", need: 0 },
            endpoint: { speed: 6 } });
        expect(refused.endpoint.position[0]).toBeCloseTo(0, 5);
        expect(refused.endpoint.position[1]).toBeCloseTo(0, 5);
        expect(refused.endpoint.position[2]).toBeCloseTo(-1.5, 5);
        expect(refused.refusal.have).toBeCloseTo(-34.632, 5);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("CLI saves a target transition, edits its destination, and re-solves after an upstream edit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const source = join(dir, "source.json");
        await Bun.write(source, await fixture.text());
        async function edit(verb: string, input: string, output: string, ...args: string[]) {
            const result = run(verb, input, ...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            const bytes = result.stdout.toString();
            const document = openRide(bytes);
            expect(bytes).toBe(saveRide(document));
            const file = join(dir, output);
            await Bun.write(file, bytes);
            return { file, document };
        }
        function solve(file: string, distance: number) {
            const result = run("solve", file);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            const solved = JSON.parse(result.stdout.toString());
            expect(solved).toMatchObject({ endTick: 100, endReason: "complete", refusal: null });
            expect(solved.endpoint.distance).toBeCloseTo(distance, 4);
        }
        const accel = await edit("set-key", source, "accel.json", "0", "accel", "0", "4", "hold");
        const created = await edit("create-target-transition", accel.file, "created.json", "25", "50");
        expect(created.document).toMatchObject({ version: 2, targetTransitions: [{ start: 25, end: 50, destination: 6 }] });
        expect(created.document.spans).toEqual(accel.document.spans);
        solve(created.file, 6);
        const changed = await edit("set-target-destination", created.file, "edited.json", "25", "7");
        solve(changed.file, 6.615);
        const upstream = await edit("set-key", changed.file, "upstream.json", "0", "target", "0", "6.4", "hold");
        expect(upstream.document).toMatchObject({ targetTransitions: [{ start: 25, end: 50, destination: 7 }] });
        solve(upstream.file, 6.749);
        const conflict = run("set-key", upstream.file, "0", "target", "30", "8", "hold");
        expect(conflict.exitCode).toBe(1);
        expect(conflict.stdout.toString()).toBe("");
        expect(conflict.stderr.toString()).toContain("conflicts with a target key");
        expect(await Bun.file(created.file).text()).toBe(saveRide(created.document));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("saved transition receipts undo destination then creation back to canonical v1 bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const source = join(dir, "source.json");
        const create = join(dir, "create.receipt.json");
        const destination = join(dir, "destination.receipt.json");
        const original = await fixture.text();
        await Bun.write(source, original);
        async function saveOutput(name: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            const bytes = result.stdout.toString();
            expect(saveRide(openRide(bytes))).toBe(bytes);
            const file = join(dir, name);
            await Bun.write(file, bytes);
            return file;
        }
        function rejected(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        const created = await saveOutput("created.json", "create-target-transition", source, "25", "50", "--receipt", create);
        const edited = await saveOutput("edited.json", "set-target-destination", created, "25", "7", "--receipt", destination);
        const savedReceipt = await Bun.file(destination).text();
        rejected("EEXIST", "set-target-destination", created, "25", "8", "--receipt", destination);
        expect(await Bun.file(destination).text()).toBe(savedReceipt);
        rejected("do not match", "undo-target-transition", edited, create);
        rejected("do not match", "undo-target-transition", created, destination);
        rejected("existing transition", "undo-target-transition", source, create);
        const afterDestination = await saveOutput("after-destination.json", "undo-target-transition", edited, destination);
        expect(await Bun.file(afterDestination).text()).toBe(await Bun.file(created).text());
        const afterCreation = await saveOutput("after-creation.json", "undo-target-transition", afterDestination, create);
        expect(await Bun.file(afterCreation).text()).toBe(original);
        expect(await Bun.file(source).text()).toBe(original);

        const bad = join(dir, "bad.receipt.json");
        const receipt = JSON.parse(savedReceipt);
        for (const [text, diagnostic] of [
            ["{", "malformed JSON"],
            ["[]", "malformed inverse"],
            [JSON.stringify({ ...receipt, kind: "set-key" }), "malformed inverse"],
            [JSON.stringify({ ...receipt, start: "25" }), "malformed inverse"],
            [JSON.stringify({ ...receipt, extra: 0 }), "malformed inverse"],
            [JSON.stringify({ ...receipt, previousDestination: undefined }), "malformed inverse"],
            [JSON.stringify({ ...receipt, end: 51 }), "do not match"],
        ]) {
            await Bun.write(bad, text);
            rejected(diagnostic, "undo-target-transition", edited, bad);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 1000 });

test("CLI saves timing edits and their inverses; rejected edits produce no output or receipt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const original = join(dir, "original.json");
        const moved = join(dir, "moved.json");
        const resized = join(dir, "resized.json");
        const moveReceipt = join(dir, "move.receipt.json");
        const resizeReceipt = join(dir, "resize.receipt.json");
        const failedReceipt = join(dir, "failed.receipt.json");
        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            const bytes = result.stdout.toString();
            expect(saveRide(openRide(bytes))).toBe(bytes);
            return bytes;
        }
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        const straight = fileURLToPath(new URL("./straight.ride.json", import.meta.url));
        const before = output("create-target-transition", straight, "25", "50");
        await Bun.write(original, before);
        const movedBytes = output("move-target-transition", original, "25", "40", "--receipt", moveReceipt);
        expect(openRide(movedBytes)).toMatchObject({ targetTransitions: [{ start: 40, end: 65, destination: 6 }] });
        await Bun.write(moved, movedBytes);
        const resizedBytes = output("resize-target-transition", moved, "40", "left", "45", "--receipt", resizeReceipt);
        expect(openRide(resizedBytes)).toMatchObject({ targetTransitions: [{ start: 45, end: 65, destination: 6 }] });
        await Bun.write(resized, resizedBytes);
        expect(output("undo-target-transition", resized, resizeReceipt)).toBe(movedBytes);
        expect(output("undo-target-transition", moved, moveReceipt)).toBe(before);
        reject("existing transition", "undo-target-transition", resized, moveReceipt);
        reject("inside one span", "move-target-transition", original, "25", "75", "--receipt", failedReceipt);
        reject("end after start", "resize-target-transition", moved, "40", "right", "40", "--receipt", failedReceipt);
        reject("expected left or right", "resize-target-transition", moved, "40", "middle", "52", "--receipt", failedReceipt);
        expect(await Bun.file(failedReceipt).exists()).toBe(false);
        expect(await Bun.file(original).text()).toBe(before);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

const overflowCases = [
    ["normal", "-1e308", "normal discriminant"],
    ["lateral", "1e308", "trajectory position: tick 26 float 0 is NaN"],
];

test.each(overflowCases)("solve reports %s overflow as an evaluation error without JSON", async (property, value, diagnostic) => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const source = join(dir, "source.json");
        const edited = join(dir, "edited.json");
        await Bun.write(source, await fixture.text());
        const edit = run("set-key", source, "0", property, "25", value, "hold");
        expect(edit.exitCode, edit.stderr.toString()).toBe(0);
        await Bun.write(edited, edit.stdout.toString());
        const solve = run("solve", edited);
        expect(solve.stdout.toString()).toBe("");
        expect(solve.exitCode).toBe(2);
        expect(solve.stderr.toString()).toStartWith("evaluation error: ");
        expect(solve.stderr.toString()).toContain(diagnostic);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("malformed or unreadable source and invalid arguments fail without a solve result", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const malformed = join(dir, "malformed.json");
        const original = join(dir, "original.json");
        await Bun.write(malformed, "{");
        await Bun.write(original, await fixture.text());
        for (const [args, diagnostic] of [
            [["solve", malformed], "malformed JSON"],
            [["solve", join(dir, "missing.json")], "missing.json"],
            [["solve", original, "extra"], "usage:"],
            [["set-key", original, "0", "normal", "25", "", "hold"], "value"],
            [["set-key", original, "0", "other", "25", "1", "hold"], "property"],
        ] as const) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
