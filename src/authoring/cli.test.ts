import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openRide, openSavedRide, saveRide } from "./document";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const straight = fileURLToPath(new URL("./straight.ride.json", import.meta.url));
const fixture = Bun.file(straight);

function run(...args: string[]) {
    return Bun.spawnSync([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
}

test("help prints the public commands to stdout", () => {
    const result = run("--help");
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toBe("");
    const text = result.stdout.toString();
    expect(text).toStartWith("usage:");
    expect(text).toContain("\n  create force driven");
    for (const command of ["solve", "energy replace", "span set", "rates set", "key set", "target create", "target set", "target shape", "target key", "target inspect", "target move", "target resize", "target delete", "undo", "live serve"]) {
        expect(text).toContain(`\n  ${command} RIDE`);
    }
    for (const command of ["snapshot", "solve", "key set", "target set", "undo"]) {
        expect(text).toContain(`\n  live ${command} HANDLE`);
    }
});

function createArgs(normal = "0", target = "6", lateral = "0", roll = "0") {
    return ["create", "force", "driven", "--duration-ticks", "100", "--position-m", "1", "2", "3",
        "--rotation-xyzw", "0.7071067811865476", "0", "0", "0.7071067811865476", "--initial-speed-mps", "6",
        "--gravity-mps2", "9.81", "--heart-to-com-m", "0.5", "--mass-kg", "500", "--friction", "0", "--drag-kg-per-m", "0",
        "--normal-g", normal, "--lateral-g", lateral, "--roll-rad-per-s", roll, "--target-speed-mps", target, "--accel-limit-mps2", "1"];
}

test("create saves a vertical straight and a refusing prescription without a source ride", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "kexedit-create-"));
    const runFromEmptyDirectory = (...args: string[]) =>
        Bun.spawnSync([process.execPath, cli, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    try {
        for (const [normal, target, lateral, roll] of [[0, 6, 0, 0], [3, 7, -0.25, 0.5]]) {
            expect(await readdir(cwd)).toEqual([]);
            const created = runFromEmptyDirectory(...createArgs(String(normal), String(target), String(lateral), String(roll)));
            expect(created.exitCode).toBe(0);
            expect(created.stderr.toString()).toBe("");
            const text = created.stdout.toString();
            const hold = (value: number) => [{ tick: 0, value, ease: "hold" }];
            expect(JSON.parse(text)).toEqual({ version: 1,
                initial: { position: [1, 2, 3], rotation: [0.7071067811865476, 0, 0, 0.7071067811865476], speed: 6 },
                constants: { g: 9.81, heartToCom: 0.5, mass: 500, friction: 0, drag: 0 },
                spans: [{ start: 0, end: 100, normal: hold(normal), lateral: hold(lateral), roll: hold(roll),
                    target: hold(target), accel: hold(1) }],
            });
            expect(text).toBe(saveRide(openRide(text)));
            const file = join(cwd, "ride.json");
            await Bun.write(file, text);
            const solved = runFromEmptyDirectory("solve", "ride.json");
            expect(solved.exitCode).toBe(0);
            expect(solved.stderr.toString()).toBe("");
            expect(JSON.parse(solved.stdout.toString())).toMatchObject(normal === 0 ? {
                length: 100, endReason: "complete", endTick: 100, endpoint: { position: [1, 8, 3], speed: 6 }, refusal: null,
            } : {
                length: 100, endReason: "unsatisfiable", endTick: 0, endpoint: { position: [1, 2, 3], speed: 6 },
                refusal: { lane: "forces", quantity: "normal discriminant" },
            });
            await rm(file);
        }
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test("create accepts positive decimal durations through the safe integer boundary without solving", () => {
    for (const ticks of [1, Number.MAX_SAFE_INTEGER]) {
        const args = createArgs();
        args[args.indexOf("--duration-ticks") + 1] = String(ticks);
        const result = run(...args);
        expect(result.exitCode).toBe(0);
        expect(result.stderr.toString()).toBe("");
        expect(openRide(result.stdout.toString()).spans[0].end).toBe(ticks);
    }
});

test("create rejects fractional, unsafe or non-decimal durations without stdout", () => {
    for (const ticks of ["100.000000000000001", "1.5", "9007199254740992", "0", "-1", "1e2", "0x64"]) {
        const args = createArgs();
        args[args.indexOf("--duration-ticks") + 1] = ticks;
        const result = run(...args);
        expect(result.exitCode).toBe(1);
        expect(result.stdout.toString()).toBe("");
        expect(result.stderr.toString()).toContain("--duration-ticks: expected a positive safe integer in decimal");
    }
});

test("create rejects bad prescriptions, options and operands without stdout", () => {
    const args = createArgs();
    const position = args.indexOf("--position-m");
    const rotation = args.indexOf("--rotation-xyzw");
    const invalid = [
        [["create", "v1", ...args.slice(2)], "create force driven"],
        [[...args, "--unknown", "1"], "unexpected argument --unknown"],
        [[...args, "--normal-g", "0"], "duplicate option --normal-g"],
        [args.slice(0, -2), "missing option --accel-limit-mps2"],
        [args.slice(0, -1), "--accel-limit-mps2: expected 1"],
        [[...args.slice(0, position + 3), ...args.slice(rotation)], "--position-m: expected 3"],
        [[...args.slice(0, rotation), "4", ...args.slice(rotation)], "unexpected argument 4"],
        [[...args.slice(0, -1), "Infinity"], "expected a finite number"],
        [[...args.slice(0, -1), "-1"], "acceleration limit must be nonnegative"],
    ] as const;
    for (const [input, diagnostic] of invalid) {
        const result = run(...input);
        expect(result.exitCode).toBe(1);
        expect(result.stdout.toString()).toBe("");
        expect(result.stderr.toString()).toContain(diagnostic);
    }
}, { timeout: 1000 });

test("saved CLI solves the body-rate fixture but legacy commands reject it", () => {
    const file = fileURLToPath(new URL("./body-rates.ride.json", import.meta.url));
    const solved = run("solve", file);
    expect(solved.exitCode).toBe(0);
    expect(solved.stderr.toString()).toBe("");
    const result = JSON.parse(solved.stdout.toString());
    expect(result).toMatchObject({ length: 100, endTick: 100, endReason: "complete", refusal: null,
        endpoint: { speed: 7.125 } });
    expect(result.endpoint.distance).toBeCloseTo(6.808575, 6);
    for (const args of [
        ["key", "set", file, "0", "roll", "0", "1", "hold"],
        ["target", "create", file, "25", "50"],
        ["target", "inspect", file, "25"],
        ["live", "serve", file, "--handle", "handle.json"],
    ]) {
        const rejected = run(...args);
        expect(rejected.exitCode).toBe(1);
        expect(rejected.stdout.toString()).toBe("");
        expect(rejected.stderr.toString()).toContain("body-rates documents are not supported here");
    }
});

test("saved handoff CLI separates admission, evaluation and physical refusal", async () => {
    const original = fileURLToPath(new URL("./geometric-handoff.ride.json", import.meta.url));
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-handoff-"));
    try {
        const bytes = await Bun.file(original).text();
        const file = join(dir, "handoff.json");
        function reject(code: number, diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(code);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        function solve(path: string) {
            const result = run("solve", path);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            expect(result.stderr.toString()).toBe("");
            return JSON.parse(result.stdout.toString());
        }
        expect(solve(original)).toMatchObject({ length: 75, endTick: 75, endReason: "complete", refusal: null,
            endpoint: { speed: 10, distance: 7.5 } });
        for (const [from, to, field] of [
            ['"end": 20', '"end": 0', "spans[0].end"],
            ['"start": 20', '"start": 21', "spans[1].start"],
            ['"yawRadPerMeter"', '"yawRadPerSecond"', "spans[1].parameters.yawRadPerSecond"],
        ]) {
            await Bun.write(file, bytes.replace(from, to));
            reject(1, field, "solve", file);
        }
        const source = JSON.parse(bytes);
        for (const energy of [{ kind: "free" }, { kind: "driven", target: 15, accel: 1 }]) {
            await Bun.write(file, JSON.stringify({ ...source, energy }));
            reject(2, "only driven forward cruise", "solve", file);
        }
        source.spans[1].parameters = { pitchRadPerMeter: 0, yawRadPerMeter: 0, rollRadPerMeter: 0 };
        source.spans[2].parameters.normalG = -10;
        await Bun.write(file, JSON.stringify(source));
        expect(solve(file)).toMatchObject({ length: 75, endTick: 50, endReason: "unsatisfiable",
            endpoint: { speed: 10, distance: 5 },
            refusal: { tick: 50, lane: "forces", reason: "unsatisfiable", quantity: "normal discriminant" } });

        for (const args of [
            ["energy", "replace", original, "free"],
            ["rates", "set", original, "0", "roll", "1"],
            ["key", "set", original, "0", "roll", "0", "1", "hold"],
            ["target", "inspect", original, "25"],
            ["target", "create", original, "25", "50"],
            ["live", "serve", original, "--handle", join(dir, "handle.json")],
        ]) reject(1, "ride document version: unsupported version", ...args);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

test("saved span CLI writes one parameter and undoes it across reopen", async () => {
    const original = fileURLToPath(new URL("./geometric-handoff.ride.json", import.meta.url));
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-span-"));
    const receipt = join(dir, "inverse.json");
    const edited = join(dir, "edited.json");
    const restored = join(dir, "restored.json");
    const set = (file: string, span: string, field: string, value: string, ...flags: string[]) =>
        ["span", "set", file, span, field, value, ...flags];
    function output(...args: string[]) {
        const result = run(...args);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(result.stderr.toString()).toBe("");
        return result.stdout.toString();
    }
    function reject(diagnostic: string, ...args: string[]) {
        const result = run(...args);
        expect(result.exitCode).toBe(1);
        expect(result.stdout.toString()).toBe("");
        expect(result.stderr.toString()).toContain(diagnostic);
    }
    try {
        const bytes = await Bun.file(original).text();
        const originalSolve = output("solve", original);
        const roll = output(...set(original, "1", "rollRadPerMeter", "-.06"));
        expect(roll).toBe(bytes.replace('"rollRadPerMeter": 0.06', '"rollRadPerMeter": -0.06'));
        await Bun.write(edited, output(...set(original, "2", "normalG", "-10", "--receipt", receipt)));
        const refused = JSON.parse(output("solve", edited));
        expect(refused).toMatchObject({ length: 75, endTick: 50, endReason: "unsatisfiable",
            endpoint: { speed: 10, distance: 5 },
            refusal: { tick: 50, lane: "forces", reason: "unsatisfiable", quantity: "normal discriminant", need: 0 } });
        expect(refused.refusal.have).toBeCloseTo(-327.04, 10);
        const undone = output("undo", edited, receipt);
        expect(undone).toBe(bytes);
        await Bun.write(restored, undone);
        expect(output("solve", restored)).toBe(originalSolve);

        const inverse = await Bun.file(receipt).text();
        reject("do not match", "undo", original, receipt);
        reject("expected a version 4 ride", "undo", straight, receipt);
        reject("not saved by geometry", ...set(original, "1", "rollRadPerSecond", "1"));
        reject("expected a version 4 ride", ...set(straight, "0", "normalG", "1"));
        for (const value of ["", "NaN", "1e400"]) {
            reject("value: expected a finite number", ...set(original, "2", "normalG", value));
        }
        reject("EEXIST", ...set(original, "2", "normalG", "-10", "--receipt", receipt));
        expect(await Bun.file(receipt).text()).toBe(inverse);
        reject("EEXIST", ...set(original, "2", "normalG", "-10", "--receipt", original));
        expect(await Bun.file(original).text()).toBe(bytes);
        await Bun.write(receipt, JSON.stringify({ ...JSON.parse(inverse), previous: "0.21904" }));
        reject("malformed inverse", "undo", edited, receipt);
        await Bun.write(receipt, JSON.stringify({ kind: "set-key" }));
        reject("expected a span parameter inverse", "undo", edited, receipt);
        await Bun.write(receipt, "{");
        reject("malformed JSON", "undo", edited, receipt);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

test("saved energy CLI replaces, reopens, and undoes the whole prescription", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-energy-"));
    try {
        const original = fileURLToPath(new URL("./body-rates.ride.json", import.meta.url));
        const bytes = await Bun.file(original).text();
        const source = JSON.parse(bytes);
        const receipt = join(dir, "receipt.json");
        const edit = (file: string, ...args: string[]) => ["energy", "replace", file, ...args];
        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            expect(result.stderr.toString()).toBe("");
            return result.stdout.toString();
        }
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        async function save(name: string, contents: string) {
            const file = join(dir, name);
            await Bun.write(file, contents);
            return file;
        }
        function canonical(document: unknown) {
            return saveRide(openSavedRide(JSON.stringify(document)));
        }
        const originalSolve = output("solve", original);
        const baseline = JSON.parse(originalSolve);
        expect(baseline.endpoint.distance).toBeCloseTo(6.808575, 6);
        function complete(file: string, speed: number, distance: number) {
            const solved = JSON.parse(output("solve", file));
            expect(solved).toMatchObject({ endTick: 100, endReason: "complete", refusal: null, endpoint: { speed } });
            expect(solved.endpoint.distance).toBeCloseTo(distance, 6);
            expect(solved.endpoint.rotation).toEqual(baseline.endpoint.rotation);
        }
        const freeBytes = output(...edit(original, "free", "--receipt", receipt));
        expect(freeBytes).toBe(canonical({ ...source, energy: { kind: "free" } }));
        const free = await save("free.json", freeBytes);
        complete(free, 5, 5.5); // 1 m/s² friction for one second.
        const drivenBytes = output(...edit(free, "driven", "6.5", "1"));
        expect(drivenBytes).toBe(canonical({ ...source, energy: { kind: "driven", target: 6.5, accel: 1 } }));
        const driven = await save("driven.json", drivenBytes);
        complete(driven, 6.5, 6.375); // Half a second ramp, half a second cruise.
        expect(JSON.parse(output(...edit(original, "driven", "-3", "0"))).energy)
            .toEqual({ kind: "driven", target: -3, accel: 0 });
        const restored = output("undo", free, receipt);
        expect(restored).toBe(bytes);
        expect(output("solve", await save("restored.json", restored))).toBe(originalSolve);
        const turned = await save("turned.json", output("rates", "set", free, "0", "yaw", "1.5"));
        expect(output("undo", turned, receipt)).toBe(output("rates", "set", original, "0", "yaw", "1.5"));

        const low = await save("low.json", canonical({ ...source, initial: { ...source.initial, speed: 0.125 } }));
        const lowFree = await save("low-free.json", output(...edit(low, "free")));
        const stalled = JSON.parse(output("solve", lowFree));
        expect(stalled).toMatchObject({ length: 100, endTick: 12, endReason: "stalled", refusal: { tick: 12, lane: "energy" } });
        expect(stalled.endpoint.distance).toBeCloseTo(0.0078, 8);

        const receiptBytes = await Bun.file(receipt).text();
        reject("EEXIST", ...edit(original, "free", "--receipt", receipt));
        expect(await Bun.file(receipt).text()).toBe(receiptBytes);
        expect(await Bun.file(original).text()).toBe(bytes);
        reject("do not match", "undo", driven, receipt);
        reject("version 3", "undo", straight, receipt);
        reject("version 3", ...edit(straight, "free"));
        reject("malformed JSON", "undo", free, await save("bad.json", "{"));
        reject("malformed inverse", "undo", free, await save("bad.json", JSON.stringify({ ...JSON.parse(receiptBytes), after: { kind: "free", accel: 0 } })));
        for (const args of [[], ["other"], ["free", "6"], ["driven", "6"], ["free", "--receipt"]])
            reject("usage:", ...edit(original, ...args));
        const absent = join(dir, "absent.json");
        reject("nonnegative", ...edit(original, "driven", "6", "-1", "--receipt", absent));
        expect(await Bun.file(absent).exists()).toBe(false);
        reject("finite number", ...edit(original, "driven", "6", "1e400"));
        reject("finite number", ...edit(original, "driven", "NaN", "1"));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 3000 });

test("saved rates CLI flips roll, reopens, and restores the original bytes and solve", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-rates-"));
    try {
        const original = join(dir, "original.json");
        const edited = join(dir, "edited.json");
        const restored = join(dir, "restored.json");
        const receipt = join(dir, "receipt.json");
        const fixture = await Bun.file(new URL("./body-rates.ride.json", import.meta.url)).json();
        fixture.span.parameters = { pitchRadPerSecond: 1, yawRadPerSecond: -2, rollRadPerSecond: 3 };
        const bytes = saveRide(openSavedRide(JSON.stringify(fixture)));
        await Bun.write(original, bytes);

        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            expect(result.stderr.toString()).toBe("");
            return result.stdout.toString();
        }
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        function checkSolve(file: string, roll: number) {
            const stdout = output("solve", file);
            const result = JSON.parse(stdout);
            expect(result).toMatchObject({ endTick: 100, endReason: "complete", refusal: null, endpoint: { speed: 7.125 } });
            expect(result.endpoint.distance).toBeCloseTo(6.808575, 6);
            // One second about local (1, -2, -roll), composed after the initial +π/2 about Z.
            const k = Math.sin(Math.sqrt(14) / 2) / Math.sqrt(14);
            const w = Math.cos(Math.sqrt(14) / 2);
            const expected = [3 * k, -k, w - roll * k, w + roll * k].map(n => n * Math.SQRT1_2);
            expect(Math.hypot(...expected.map((n, i) => n - result.endpoint.rotation[i]))).toBeLessThan(1e-6);
            return stdout;
        }
        const originalSolve = checkSolve(original, 3);
        const edit = ["rates", "set", original, "0", "roll", "-3"];
        const editedBytes = output(...edit, "--receipt", receipt);
        fixture.span.parameters.rollRadPerSecond = -3;
        expect(editedBytes).toBe(saveRide(openSavedRide(JSON.stringify(fixture))));
        await Bun.write(edited, editedBytes);
        checkSolve(edited, -3);

        const receiptBytes = await Bun.file(receipt).text();
        for (const existing of [receipt, original]) reject("EEXIST", ...edit, "--receipt", existing);
        expect(await Bun.file(receipt).text()).toBe(receiptBytes);
        expect(await Bun.file(original).text()).toBe(bytes);
        reject("do not match", "undo", original, receipt);
        reject("version 3", "undo", straight, receipt);
        reject("version 3", "rates", "set", straight, "0", "roll", "-3");
        reject("existing span", "rates", "set", original, "1", "roll", "-3");
        reject("rate component", "rates", "set", original, "0", "normal", "-3");
        reject("finite number", "rates", "set", original, "0", "roll", "1e400");
        reject("usage:", ...edit, "--receipt");

        const bad = join(dir, "bad.json");
        await Bun.write(bad, "{");
        reject("malformed JSON", "undo", edited, bad);
        await Bun.write(bad, JSON.stringify({ ...JSON.parse(receiptBytes), version: 2 }));
        reject("malformed inverse", "undo", edited, bad);
        output("key", "set", straight, "0", "roll", "0", "1", "hold", "--receipt", join(dir, "legacy.json"));
        reject("body-rates documents are not supported here", "undo", edited, join(dir, "legacy.json"));

        const unrelated = join(dir, "unrelated.json");
        await Bun.write(unrelated, output("rates", "set", edited, "0", "yaw", "1.5"));
        expect(output("undo", unrelated, receipt)).toBe(output("rates", "set", original, "0", "yaw", "1.5"));
        const restoredBytes = output("undo", edited, receipt);
        expect(restoredBytes).toBe(bytes);
        await Bun.write(restored, restoredBytes);
        expect(checkSolve(restored, 3)).toBe(originalSolve);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 3000 });

test("unknown commands, unexpected actions and wrong arity print usage to stderr", () => {
    for (const args of [
        ["unknown"],
        ["target", "delete", straight],
        ["target", "delete", straight, "25", "--receipt"],
        ["delete-target-transition", straight, "25"],
        ["key", "toString", straight, "0", "normal", "25", "-1", "hold"],
        ["target", "resize", straight, "25", "start"],
        ["set-key", straight, "0", "normal", "25", "-1", "hold"],
        ["create-target-transition", straight, "25", "50"],
        ["set-target-destination", straight, "25", "7"],
        ["move-target-transition", straight, "25", "40"],
        ["resize-target-transition", straight, "25", "left", "40"],
        ["undo-target-transition", straight, "receipt.json"],
    ]) {
        const result = run(...args);
        expect(result.exitCode, args.join(" ")).toBe(1);
        expect(result.stdout.toString()).toBe("");
        expect(result.stderr.toString()).toStartWith("usage:");
    }
}, { timeout: 1000 });

test("saved key edit refuses at tick 25 with the analytic prefix; saved undo restores the straight", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const original = join(dir, "original.json");
        const edited = join(dir, "edited.json");
        const receipt = join(dir, "key.receipt.json");
        const restored = join(dir, "restored.json");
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
        const args = ["key", "set", original, "0", "normal", "25", "-1", "hold"];
        const edit = run(...args, "--receipt", receipt);
        expect(edit.exitCode, edit.stderr.toString()).toBe(0);
        const output = edit.stdout.toString();
        expect(output).toBe(run(...args).stdout.toString());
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
        const undo = run("undo", edited, receipt);
        expect(undo.exitCode, undo.stderr.toString()).toBe(0);
        expect(undo.stdout.toString()).toBe(text);
        await Bun.write(restored, undo.stdout);
        const solvedAgain = run("solve", restored);
        expect(solvedAgain.exitCode, solvedAgain.stderr.toString()).toBe(0);
        expect(solvedAgain.stdout.toString()).toBe(complete.stdout.toString());
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("saved key receipts reject stale keys and invalid restores without printing or overwriting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const receipt = join(dir, "key.receipt.json");
        const edited = join(dir, "edited.json");
        const args = ["key", "set", straight, "0", "accel", "0", "3", "linear", "--receipt", receipt];
        const edit = run(...args);
        expect(edit.exitCode, edit.stderr.toString()).toBe(0);
        const savedReceipt = await Bun.file(receipt).text();
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        reject("EEXIST", ...args);
        const missing = join(dir, "missing.json");
        reject("nonnegative", "key", "set", straight, "0", "accel", "0", "-1", "hold", "--receipt", missing);
        expect(await Bun.file(missing).exists()).toBe(false);
        for (const change of [
            { bounds: 101 }, { value: 4 }, { ease: "hold" as const },
        ]) {
            const ride = openRide(edit.stdout.toString());
            const span = ride.spans[0];
            if (change.bounds) span.end = change.bounds;
            else Object.assign(span.accel[0], change);
            await Bun.write(edited, saveRide(ride));
            reject("do not match", "undo", edited, receipt);
        }
        await Bun.write(edited, edit.stdout);
        const inverse = JSON.parse(savedReceipt);
        const invalid = join(dir, "invalid.json");
        for (const [changes, diagnostic] of [
            [{ previous: { value: -1, ease: "hold" } }, "nonnegative"],
            [{ previous: null }, "expected at least one key"],
            [{ previous: { ...inverse.previous, extra: true } }, "malformed inverse"],
            [{ extra: true }, "malformed inverse"],
        ] as const) {
            const bytes = JSON.stringify({ ...inverse, ...changes });
            await Bun.write(invalid, bytes);
            reject(diagnostic, "undo", edited, invalid);
            expect(await Bun.file(invalid).text()).toBe(bytes);
        }
        expect(await Bun.file(receipt).text()).toBe(savedReceipt);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

test("CLI saves a target transition, edits its destination, and re-solves after an upstream edit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const source = join(dir, "source.json");
        await Bun.write(source, await fixture.text());
        async function edit(output: string, ...args: string[]) {
            const result = run(...args);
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
        const accel = await edit("accel.json", "key", "set", source, "0", "accel", "0", "4", "hold");
        const created = await edit("created.json", "target", "create", accel.file, "25", "50");
        expect(created.document).toMatchObject({ version: 2, targetTransitions: [{ start: 25, end: 50, destination: 6 }] });
        expect(created.document.spans).toEqual(accel.document.spans);
        solve(created.file, 6);
        const linear = await edit("linear.json", "target", "shape", created.file, "25", "linear");
        const changed = await edit("edited.json", "target", "set", linear.file, "25", "7");
        solve(changed.file, 6.615);
        const upstream = await edit("upstream.json", "key", "set", changed.file, "0", "target", "0", "6.4", "hold");
        expect(upstream.document).toMatchObject({ targetTransitions: [{ start: 25, end: 50, destination: 7 }] });
        solve(upstream.file, 6.749);
        const conflict = run("key", "set", upstream.file, "0", "target", "30", "8", "hold");
        expect(conflict.exitCode).toBe(1);
        expect(conflict.stdout.toString()).toBe("");
        expect(conflict.stderr.toString()).toContain("conflicts with a target key");
        expect(await Bun.file(created.file).text()).toBe(saveRide(created.document));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 1000 });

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
        const created = await saveOutput("created.json", "target", "create", source, "25", "50", "--receipt", create);
        const edited = await saveOutput("edited.json", "target", "set", created, "25", "7", "--receipt", destination);
        const savedReceipt = await Bun.file(destination).text();
        expect(await Bun.file(create).json()).toEqual({ kind: "create-target-transition", start: 25, end: 50,
            destination: 6, shape: "cubic", previousVersion: 1 });
        expect(JSON.parse(savedReceipt)).toEqual({ kind: "set-target-destination", start: 25, end: 50,
            destination: 7, shape: "cubic", previousDestination: 6 });
        rejected("EEXIST", "target", "set", created, "25", "8", "--receipt", destination);
        expect(await Bun.file(destination).text()).toBe(savedReceipt);
        rejected("do not match", "undo", edited, create);
        rejected("do not match", "undo", created, destination);
        rejected("existing transition", "undo", source, create);
        const afterDestination = await saveOutput("after-destination.json", "undo", edited, destination);
        expect(await Bun.file(afterDestination).text()).toBe(await Bun.file(created).text());
        const afterCreation = await saveOutput("after-creation.json", "undo", afterDestination, create);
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
            rejected(diagnostic, "undo", edited, bad);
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
        const before = output("target", "create", straight, "25", "50");
        await Bun.write(original, before);
        const movedBytes = output("target", "move", original, "25", "40", "--receipt", moveReceipt);
        expect(openRide(movedBytes)).toMatchObject({ targetTransitions: [{ start: 40, end: 65, destination: 6 }] });
        await Bun.write(moved, movedBytes);
        expect(await Bun.file(moveReceipt).json()).toEqual({ kind: "set-target-bounds", start: 40, end: 65,
            destination: 6, shape: "cubic", previousStart: 25, previousEnd: 50 });
        const resizedBytes = output("target", "resize", moved, "40", "start", "45", "--receipt", resizeReceipt);
        expect(openRide(resizedBytes)).toMatchObject({ targetTransitions: [{ start: 45, end: 65, destination: 6 }] });
        await Bun.write(resized, resizedBytes);
        expect(output("undo", resized, resizeReceipt)).toBe(movedBytes);
        expect(output("undo", moved, moveReceipt)).toBe(before);
        const shortened = output("target", "resize", resized, "45", "end", "60");
        expect(openRide(shortened)).toMatchObject({ targetTransitions: [{ start: 45, end: 60, destination: 6 }] });
        reject("existing transition", "undo", resized, moveReceipt);
        reject("inside one span", "target", "move", original, "25", "75", "--receipt", failedReceipt);
        reject("end after start", "target", "resize", moved, "40", "end", "40", "--receipt", failedReceipt);
        for (const edge of ["middle", "left", "right"]) {
            reject("expected start or end", "target", "resize", moved, "40", edge, "52", "--receipt", failedReceipt);
        }
        expect(await Bun.file(failedReceipt).exists()).toBe(false);
        expect(await Bun.file(original).text()).toBe(before);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 1000 });

test("CLI deletes a saved transition, keeps v2, and restores canonical bytes only at a legal placement", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const straight = fileURLToPath(new URL("./straight.ride.json", import.meta.url));
        const source = join(dir, "source.json");
        const deleted = join(dir, "deleted.json");
        const blocked = join(dir, "blocked.json");
        const receipt = join(dir, "delete.receipt.json");
        const failedReceipt = join(dir, "failed.receipt.json");
        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            return result.stdout.toString();
        }
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        const before = output("target", "create", straight, "25", "50");
        await Bun.write(source, before);
        const after = output("target", "delete", source, "25", "--receipt", receipt);
        expect(after).toBe(saveRide({ ...openRide(await Bun.file(straight).text()), version: 2, targetTransitions: [] }));
        expect(output("target", "delete", source, "25")).toBe(after);
        reject("EEXIST", "target", "delete", source, "25", "--receipt", receipt);
        await Bun.write(deleted, after);
        expect(await Bun.file(receipt).json()).toEqual({ kind: "delete-target-transition", start: 25, end: 50,
            destination: 6, shape: "cubic" });
        expect(output("undo", deleted, receipt)).toBe(before);
        reject("cannot share ticks", "undo", source, receipt);
        await Bun.write(blocked, output("key", "set", deleted, "0", "target", "35", "8", "hold"));
        reject("target key", "undo", blocked, receipt);
        const malformed = join(dir, "malformed.receipt.json");
        await Bun.write(malformed, JSON.stringify({ ...await Bun.file(receipt).json(), end: 25 }));
        reject("malformed inverse", "undo", deleted, malformed);
        reject("existing transition", "target", "delete", deleted, "25", "--receipt", failedReceipt);
        reject("expected a finite number", "target", "delete", source, "bad", "--receipt", failedReceipt);
        expect(await Bun.file(failedReceipt).exists()).toBe(false);
        expect(await Bun.file(source).text()).toBe(before);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 1000 });

test("saved shapes solve analytically, and undo distinguishes shaped and legacy entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            return result.stdout.toString();
        }
        async function save(name: string, bytes: string) {
            const file = join(dir, name);
            await Bun.write(file, bytes);
            return file;
        }
        function solve(file: string, distance: number) {
            const solved = JSON.parse(output("solve", file));
            expect(solved).toMatchObject({ endTick: 100, endReason: "complete", refusal: null, endpoint: { speed: 5 } });
            expect(solved.endpoint.distance).toBeCloseTo(distance, 5);
        }
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        const source = await save("source.json", output("key", "set", straight, "0", "accel", "0", "25", "hold"));
        const created = await save("created.json", output("target", "create", source, "20", "24"));
        const cubicBytes = output("target", "set", created, "20", "5");
        const cubic = await save("cubic.json", cubicBytes);
        const base = JSON.parse(await Bun.file(source).text());
        const bytes = (destination: number, shape?: "cubic" | "linear", bias?: number) => `${JSON.stringify({ ...base, version: 2,
            targetTransitions: [{ start: 20, end: 24, destination, shape, bias }],
        }, null, 2)}\n`;
        expect(cubicBytes).toBe(bytes(5, "cubic"));
        // Straight at 6 m/s for 21 steps, then decelerating by at most 1/4 m/s per step.
        // Cubic exit-speed deficits at input ticks 21–25 sum to 3.125; the last 74 exits have deficit 1.
        // Integrating each constant-acceleration step averages its entry and exit speeds,
        // so the final deficit counts only half and the initial deficit is zero.
        solve(cubic, (600 - 3.125 - 74 + 0.5) / 100);
        const shapeReceipt = join(dir, "shape.receipt.json");
        const linearBytes = output("target", "shape", cubic, "20", "linear", "--receipt", shapeReceipt);
        expect(linearBytes).toBe(bytes(5, "linear"));
        const linear = await save("linear.json", linearBytes);
        solve(linear, (600 - 3.5 - 74 + 0.5) / 100);
        expect(output("undo", linear, shapeReceipt)).toBe(cubicBytes);
        reject("do not match", "undo", cubic, shapeReceipt);

        const legacy = await save("legacy.json", bytes(5));
        solve(legacy, (600 - 3.5 - 74 + 0.5) / 100);
        const oldReceipt = await save("old.receipt.json", JSON.stringify({ kind: "set-target-destination",
            start: 20, end: 24, destination: 5, previousDestination: 6 }));
        expect(output("undo", legacy, oldReceipt)).toBe(bytes(6));
        reject("do not match", "undo", cubic, oldReceipt);
        reject("do not match", "undo", linear, oldReceipt);
        const legacyShapeReceipt = join(dir, "legacy-shape.receipt.json");
        const shaped = await save("shaped.json", output("target", "shape", legacy, "20", "cubic", "--receipt", legacyShapeReceipt));
        expect(await Bun.file(shaped).text()).toBe(cubicBytes);
        expect(output("undo", shaped, legacyShapeReceipt)).toBe(bytes(5));
        expect(JSON.parse(output("target", "inspect", legacy, "20"))).toEqual({
            transition: { start: 20, end: 24, destination: 5 }, tick: 20, targetMps: 6,
        });
        const biasReceipt = join(dir, "bias.receipt.json");
        const biasedBytes = output("target", "shape", cubic, "20", "cubic", "0.5", "--receipt", biasReceipt);
        expect(biasedBytes).toBe(bytes(5, "cubic", 0.5));
        const biased = await save("biased.json", biasedBytes);
        expect(JSON.parse(output("target", "inspect", biased, "20", "22"))).toEqual({
            transition: { start: 20, end: 24, destination: 5, shape: "cubic", bias: 0.5 }, tick: 22, targetMps: 5.40625,
        });
        expect(await Bun.file(biased).text()).toBe(biasedBytes);
        expect(output("undo", biased, biasReceipt)).toBe(cubicBytes);
        reject("do not match", "undo", biased, legacyShapeReceipt);
        expect(output("target", "shape", biased, "20", "cubic")).toBe(cubicBytes);
        expect(output("target", "shape", biased, "20", "cubic", "0")).toBe(cubicBytes);
        expect(output("target", "shape", biased, "20", "linear")).toBe(linearBytes);
        const failed = join(dir, "failed.receipt.json");
        reject("expected linear, cubic or custom", "target", "shape", cubic, "20", "hold", "--receipt", failed);
        for (const [shape, bias] of [["linear", "0"], ["cubic", "1.01"], ["cubic", "NaN"]]) {
            reject("bias", "target", "shape", cubic, "20", shape, bias, "--receipt", failed);
        }
        const two = await save("two.json", output("target", "create", biased, "30", "34"));
        reject("[20, 24]", "target", "inspect", two, "20", "32");
        reject("[20, 24]", "target", "inspect", biased, "20", "100");
        reject("existing transition", "target", "inspect", biased, "21");
        expect(await Bun.file(failed).exists()).toBe(false);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

test("CLI custom shape roundtrips saved curves and their receipts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-custom-"));
    try {
        async function save(name: string, bytes: string) {
            const path = join(dir, `${name}.json`);
            await Bun.write(path, bytes);
            return path;
        }
        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            return result.stdout.toString();
        }
        const entry = { start: 20, end: 24, destination: 5 };
        const base = { ...openRide(await fixture.text()), version: 2 };
        for (const [name, preset, seed, midpoint] of [
            ["legacy", {}, [0, 0.25, 0.5, 0.75, 1], 5.5],
            ["biased", { shape: "cubic", bias: -0.5 }, [0, 0, 0.25, 1, 1], 5.59375],
        ] as const) {
            const bytes = `${JSON.stringify({ ...base, targetTransitions: [{ ...entry, ...preset }] }, null, 2)}\n`;
            const source = await save(name, bytes);
            const receipt = join(dir, `${name}.receipt.json`);
            const customBytes = output("target", "shape", source, "20", "custom", "--receipt", receipt);
            const custom = await save(`${name}-custom`, customBytes);
            expect(JSON.parse(output("target", "inspect", custom, "20", "22"))).toEqual({
                transition: { ...entry, shape: "custom", seed }, tick: 22, targetMps: midpoint,
            });
            expect(output("undo", custom, receipt)).toBe(bytes);
            const editReceipt = join(dir, `${name}.destination.json`);
            const changed = await save(`${name}-changed`, output("target", "set", custom, "20", "4", "--receipt", editReceipt));
            expect(output("undo", changed, editReceipt)).toBe(customBytes);
            const deletion = join(dir, `${name}.deletion.json`);
            const deleted = await save(`${name}-deleted`, output("target", "delete", custom, "20", "--receipt", deletion));
            expect(output("undo", deleted, deletion)).toBe(customBytes);
            const rejected = run("target", "shape", custom, "20", "linear");
            expect(rejected.exitCode).toBe(1);
            expect(rejected.stdout.toString()).toBe("");
            expect(rejected.stderr.toString()).toContain("cannot replace a custom curve");
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

test("CLI replays an interior key receipt against the reopened custom target", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-interior-"));
    try {
        const source = join(dir, "source.json");
        const custom = join(dir, "custom.json");
        const keyed = join(dir, "keyed.json");
        const stale = join(dir, "stale.json");
        const receipt = join(dir, "receipt.json");
        const bytes = `${JSON.stringify({ ...openRide(await fixture.text()), version: 2,
            targetTransitions: [{ start: 20, end: 28, destination: 6, shape: "cubic" }] }, null, 2)}\n`;
        await Bun.write(source, bytes);
        function output(...args: string[]) {
            const result = run(...args);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            return result.stdout.toString();
        }
        function reject(diagnostic: string, ...args: string[]) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        const customBytes = output("target", "shape", source, "20", "custom");
        await Bun.write(custom, customBytes);
        reject("requires custom", "target", "key", source, "20", "24", "7", "--receipt", receipt);
        reject("strictly inside", "target", "key", custom, "20", "20", "7", "--receipt", receipt);
        reject("finite", "target", "key", custom, "20", "24", "Infinity", "--receipt", receipt);
        expect(await Bun.file(receipt).exists()).toBe(false);
        await Bun.write(keyed, output("target", "key", custom, "20", "24", "7", "--receipt", receipt));
        expect(JSON.parse(output("target", "inspect", keyed, "20", "24")).targetMps).toBe(7);
        expect(output("undo", keyed, receipt)).toBe(customBytes);
        reject("EEXIST", "target", "key", keyed, "20", "24", "8", "--receipt", receipt);
        await Bun.write(stale, output("target", "key", keyed, "20", "24", "8"));
        reject("do not match", "undo", stale, receipt);
        const boundsReceipt = join(dir, "bounds.json");
        reject("integer tick", "target", "resize", keyed, "20", "end", "23", "--receipt", boundsReceipt);
        expect(await Bun.file(boundsReceipt).exists()).toBe(false);
        const resized = join(dir, "resized.json");
        await Bun.write(resized, output("target", "resize", keyed, "20", "end", "36", "--receipt", boundsReceipt));
        expect(JSON.parse(output("target", "inspect", resized, "20", "28"))).toMatchObject({
            transition: { end: 36, keys: [{ offset: 8, value: 7 }] }, targetMps: 7,
        });
        expect(output("undo", resized, boundsReceipt)).toBe(await Bun.file(keyed).text());
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

test("target inspection preserves finite extreme interpolation and rejects overflow", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-extreme-target-"));
    try {
        const source = join(dir, "source.json");
        const base = { ...openRide(await fixture.text()), version: 2 };
        const seed = [0, 0, 0.5, 1, 1];
        for (const sign of [-1, 1]) {
            const incoming = sign * 1e308;
            base.spans[0].target[0].value = incoming;
            const entry = { start: 20, end: 28, destination: incoming, shape: "custom", seed };
            async function inspect(tick: number, transition: object) {
                await Bun.write(source, JSON.stringify({ ...base, targetTransitions: [transition] }));
                return run("target", "inspect", source, "20", String(tick));
            }
            for (const [tick, transition, expected] of [
                [22, { ...entry, keys: [{ offset: 4, value: -incoming }] }, 0],
                [24, { ...entry, keys: [{ offset: 2, value: -incoming }, { offset: 6, value: incoming }] }, 0],
                [24, { ...entry, keys: [{ offset: 2, value: -incoming }, { offset: 6, value: -incoming }] }, -incoming],
                [24, { ...entry, destination: -incoming }, 0],
                [27, { ...entry, destination: sign * Number.MAX_VALUE, seed: [0, 1, 1, 1, 1] },
                    sign * (Number.MAX_VALUE - (Number.MAX_VALUE - 1e308) / 4096)],
            ] as const) {
                const result = await inspect(tick, transition);
                expect(result.exitCode, result.stderr.toString()).toBe(0);
                expect(JSON.parse(result.stdout.toString()).targetMps).toBe(expected);
            }
            const overflow = await inspect(24, { ...entry, destination: -incoming, seed: [0, 1, 1, 1, 1],
                keys: [{ offset: 2, value: -sign * 1.7e308 }, { offset: 6, value: -sign * 1.7e308 }] });
            expect(overflow.exitCode).toBe(1);
            expect(overflow.stdout.toString()).toBe("");
            expect(overflow.stderr.toString()).toContain("target tick 24: nonfinite prescribed speed");
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, { timeout: 2000 });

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
        const edit = run("key", "set", source, "0", property, "25", value, "hold");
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
            [["key", "set", original, "0", "normal", "25", "", "hold"], "value"],
            [["key", "set", original, "0", "other", "25", "1", "hold"], "property"],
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
