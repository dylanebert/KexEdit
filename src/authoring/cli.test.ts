import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bendDistance, bendDocument, bendObservation } from "../trajectory/observation.fixture";
import { tickAt } from "../trajectory/trajectory";
import { runCli } from "./cli";
import { openRide, openSavedRide, saveRide, solveRide } from "./document";
import { builtInShapes } from "./shape-definitions";

const cli = join(import.meta.dir, "cli.ts");
const fixture = (name: string) => join(import.meta.dir, name === "first-drop" ? "first-drop.kex" : `${name}.ride.json`);
const runner = (command: string[]) => (...args: string[]) => {
    const result = Bun.spawnSync([...command, ...args], { stderr: "pipe", timeout: 5000 });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
};
const run = runner([process.execPath, cli]);

for (const [i, name] of ["straight", "retime", "body-rates", "geometric-handoff"].entries()) {
    test(`v${i + 1} opens and solves, but cannot be edited`, () => {
        const file = fixture(name);
        const opened = run("get", file);
        expect(opened.code, opened.stderr).toBe(0);
        expect(JSON.parse(opened.stdout)).toMatchObject({ kex: 1, version: i + 1 });
        const solved = run("solve", file);
        expect(solved.code, solved.stderr).toBe(0);
        expect(JSON.parse(solved.stdout).endReason).toBe("complete");
        expect(run("apply", file, '[{"p":["initial","speed"],"od":6,"oi":7}]')).toMatchObject({
            code: 1, stdout: "", stderr: "apply requires a version 5 ride\n",
        });
    }, 2_000);
}

test("observe reads changing-speed geometry, reports missing coverage, and preserves the solve verdict", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-observe-"));
    try {
        const file = join(dir, "ride.json");
        await Bun.write(file, saveRide(bendDocument));
        for (const [tick, station] of [[10, 0.255], [40, 0.255], [25, 0.25]]) {
            const offset = bendDistance(station) - bendDistance(tick / 100);
            const result = run("observe", file, String(tick), ...(offset ? ["--offset", String(offset)] : []));
            expect(result.code, result.stderr).toBe(0);
            const expected = bendObservation(tick / 100, station);
            expect(JSON.parse(result.stdout)).toMatchObject({ tick, offsetMeters: offset, endReason: "complete", observation: {
                lateral: expect.closeTo(expected.lateral, 6), normal: expect.closeTo(expected.normal, 6),
                rollRadPerSecond: expect.closeTo(expected.rollRadPerSecond, 6), speedMps: expected.speedMps,
            } });
        }
        for (const [tick, offset] of [[0, -1], [50, 1], [51, 0]]) {
            const result = run("observe", file, String(tick), "--offset", String(offset));
            expect(result.code, result.stderr).toBe(0);
            expect(JSON.parse(result.stdout)).toMatchObject({ tick, endTick: 50, observation: null });
        }
        expect(run("observe", file, "0", "--offset", "Infinity")).toMatchObject({ code: 1, stdout: "" });
        const reverse = { ...bendDocument, initial: { ...bendDocument.initial, speed: -20 } };
        await Bun.write(file, saveRide(reverse));
        expect(run("observe", file, "0", "--offset", "1")).toMatchObject({
            code: 1, stdout: "", stderr: expect.stringContaining("forward traversal"),
        });

        const refused = openRide(await Bun.file(fixture("straight")).text());
        refused.spans[0].normal.push({ tick: 25, value: -1, ease: "hold" });
        await Bun.write(file, saveRide(refused));
        for (const [tick, offset] of [[25, 0], [25, 0.001], [26, 0]]) {
            const result = run("observe", file, String(tick), "--offset", String(offset));
            expect(result.code, result.stderr).toBe(0);
            expect(JSON.parse(result.stdout)).toMatchObject({ endReason: "unsatisfiable", endTick: 25,
                refusal: { tick: 25 }, observation: tick === 25 && !offset ? { normal: 1, speedMps: 6 } : null });
        }
        refused.spans[0].normal[0].value = -1;
        await Bun.write(file, saveRide(refused));
        const immediate = run("observe", file, "0");
        expect(immediate.code, immediate.stderr).toBe(0);
        expect(JSON.parse(immediate.stdout)).toMatchObject({ endReason: "unsatisfiable", endTick: 0, observation: null });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);

test("observe accepts a forward launch and reports no reading at its zero-speed station", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-launch-"));
    try {
        const file = join(dir, "ride.json");
        const launch = { ...bendDocument, initial: { ...bendDocument.initial, speed: 0 } };
        await Bun.write(file, saveRide(launch));
        const moving = run("observe", file, "10", "--offset", "0.3");
        expect(moving.code, moving.stderr).toBe(0);
        const stationTime = 0.2; // s = 10t²; 0.1 m + 0.3 m lands at 0.4 m.
        expect(JSON.parse(moving.stdout)).toMatchObject({ observation: {
            speedMps: 2, rollRadPerSecond: expect.closeTo(1.5, 6),
            normal: expect.closeTo((4 + 9 * Math.cos(Math.sqrt(13) * stationTime)) / 13, 6),
        } });
        // The stored distance at tick 10 is rounded to Float32.
        const origin = run("observe", file, "10", "--offset", String(-Math.fround(0.1)));
        expect(origin.code, origin.stderr).toBe(0);
        expect(JSON.parse(origin.stdout)).toMatchObject({ endReason: "complete", observation: null });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 2_000);

const constantExtremes = (value: number) => ({ min: { value, tick: 0 }, max: { value, tick: 0 } });
const straightExtremes = {
    height: constantExtremes(0), speed: constantExtremes(6),
    normal: constantExtremes(1), lateral: constantExtremes(0),
};

test("solve reports the straight ride's constant height, speed and felt forces", () => {
    const solved = run("solve", fixture("straight"));
    expect(solved.code, solved.stderr).toBe(0);
    expect(JSON.parse(solved.stdout).extremes).toEqual(straightExtremes);
});

test("solve reports the first drop's low point, not just its endpoint", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "ride.json");
        const source = openSavedRide(await Bun.file(fixture("first-drop")).text());
        const [x, , z] = source.initial.position;
        await Bun.write(file, saveRide({ ...source, initial: { ...source.initial, position: [x, 94.42, z] } }));
        const doc = openSavedRide(await Bun.file(file).text());
        const { trajectory } = solveRide(doc);
        const heights = Array.from({ length: trajectory.header.endTick + 1 }, (_, tick) =>
            tickAt(trajectory, tick).position[1]);
        const value = Math.min(...heights);
        expect(value).toBeCloseTo(2.66, 2);
        expect(heights.indexOf(value)).toBe(595);
        const solved = run("solve", file);
        expect(solved.code, solved.stderr).toBe(0);
        expect(JSON.parse(solved.stdout).extremes?.height.min).toEqual({ tick: 595, value });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("solve distinguishes physical refusal, bad input and evaluation errors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "ride.json");
        const source = openRide(await Bun.file(fixture("straight")).text());
        for (const [property, value, diagnostic] of [
            ["normal", -1, ""],
            ["normal", -1e308, "normal discriminant"],
            ["lateral", 1e308, "trajectory position: tick 26 float 0 is NaN"],
        ] as const) {
            const doc = structuredClone(source);
            doc.spans[0][property].push({ tick: 25, value, ease: "hold" });
            await Bun.write(file, saveRide(doc));
            const solved = run("solve", file);
            if (diagnostic) {
                expect(solved).toMatchObject({ code: 2, stdout: "" });
                expect(solved.stderr).toStartWith("evaluation error: ");
                expect(solved.stderr).toContain(diagnostic);
            } else {
                expect(solved).toMatchObject({ code: 0, stderr: "" });
                expect(JSON.parse(solved.stdout)).toMatchObject({ length: 100, endTick: 25, endReason: "unsatisfiable",
                    endpoint: { position: [0, 0, -1.5] }, extremes: straightExtremes,
                    refusal: { reason: "unsatisfiable", tick: 25, lane: "forces", quantity: "normal discriminant" } });
            }
        }
        await Bun.write(file, "{");
        for (const [path, diagnostic] of [[file, "malformed JSON"], [join(dir, "missing"), "missing"]]) {
            const result = run("solve", path);
            expect(result).toMatchObject({ code: 1, stdout: "" });
            expect(result.stderr).toContain(diagnostic);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 2_000);

test("file undo consumes a serialized inverse containing negative zero", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "drop.kex"), inverseFile = join(dir, "inverse.json");
        const bytes = await Bun.file(fixture("first-drop")).text();
        await Bun.write(file, bytes);
        const applied = run("apply", file, '[{"p":["initial","speed"],"od":6.7,"oi":-0}]');
        expect(applied.code, applied.stderr).toBe(0);
        expect(JSON.parse(await Bun.file(file).text()).initial.speed).toBe(-0);
        const reopened = run("get", file);
        expect(reopened.stdout).toBe(await Bun.file(file).text());
        await Bun.write(inverseFile, applied.stdout);
        expect(run("undo", file, "--ops-file", inverseFile)).toEqual({ code: 0, stdout: bytes, stderr: "" });
        expect(JSON.parse(applied.stdout)[0].od).toBe(-0);
        expect(await Bun.file(file).text()).toBe(bytes);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 2_000);

test("a legacy v5 edit upgrades the bytes without renaming the file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "drop.ride.json");
        const legacy = await Bun.file(join(import.meta.dir, "first-drop.ride.json")).text();
        const native = await Bun.file(fixture("first-drop")).text();
        await Bun.write(file, legacy);
        expect(run("get", file)).toEqual({ code: 0, stdout: native, stderr: "" });
        expect(await Bun.file(file).text()).toBe(legacy);
        const applied = run("apply", file, '[{"p":["length"],"od":650,"oi":651}]');
        expect(applied.code, applied.stderr).toBe(0);
        expect(await Bun.file(file).text()).toBe(native.replace('"length": 650', '"length": 651'));
        expect(run("undo", file, applied.stdout)).toEqual({ code: 0, stdout: native, stderr: "" });
        expect(run("get", file)).toEqual({ code: 0, stdout: native, stderr: "" });
        expect(await Bun.file(file).text()).toBe(native);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 2_000);

test("an op list with a repeated member is refused without editing the ride", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "ride.kex");
        const bytes = await Bun.file(fixture("first-drop")).text();
        await Bun.write(file, bytes);
        // JSON.parse keeps only the last "oi"; the client must not choose one for the agent.
        const ops = '[{"p":["initialLanes","yaw","value"],"od":0,"oi":0.25,"oi":0.5}]';
        expect(run("apply", file, ops)).toMatchObject({
            code: 1, stdout: "", stderr: 'ops: duplicate JSON member "oi"\n',
        });
        expect(await Bun.file(file).text()).toBe(bytes);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 2_000);

test("describe states the tick duration that a constant-speed solve travels by", () => {
    const stated = /ticks of (\d+) ms/.exec(run("describe").stdout);
    expect(stated).not.toBeNull();
    const solved = JSON.parse(run("solve", fixture("straight")).stdout);
    const { speed, distance } = solved.endpoint;
    expect(solved).toMatchObject({ endReason: "complete", endpoint: { a: 0 } });
    expect(distance).toBeCloseTo(speed * solved.endTick * Number(stated![1]) / 1000, 5);
}, 1_000);

async function checkShapes(help: string, invoke: typeof run, complete: (stdout: string) => void) {
    const stated = /Shapes: ([^]*?)\.\n/.exec(help)?.[1] ?? "";
    const cubic = /(\w+) takes params \[c1, c2\], absolute cubic controls in the transition's units;/.exec(stated)?.[1];
    const presets = /(\w+(?:, \w+)*) take params null/.exec(stated)?.[1].split(", ") ?? [];
    expect([cubic, ...presets].sort()).toEqual(Object.keys(builtInShapes).sort());
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "ride.json");
        const bytes = await Bun.file(fixture("first-drop")).text();
        const { initialLanes, transitions: [first] } = JSON.parse(bytes);
        for (const id of [cubic, ...presets]) {
            await Bun.write(file, bytes);
            // Absolute controls at the transition's endpoints keep the cubic between them.
            const params = id === cubic ? [initialLanes.pitch.value, first.to] : null;
            const ops = [{ p: ["transitions", 0, "shape"], od: first.shape, oi: { id, params } }];
            const applied = invoke("apply", file, JSON.stringify(ops));
            expect(applied.code, `${id}: ${applied.stderr}`).toBe(0);
            const solved = invoke("solve", file);
            expect(solved.code, `${id}: ${solved.stderr}`).toBe(0);
            complete(solved.stdout);
            expect(invoke("undo", file, applied.stdout)).toEqual({ code: 0, stdout: bytes, stderr: "" });
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test("describe names every built-in shape with params that apply and solve", async () => {
    await checkShapes(run("describe").stdout, run, stdout => expect(JSON.parse(stdout).endReason).toBe("complete"));
}, 5_000);

const native = process.env.KEXEDIT_NATIVE_CLI_TEST;
test.skipIf(!native)("native --help discovers edit syntax and applicable built-in shapes", async () => {
    const invoke = runner([native!]);
    const top = invoke("--help");
    expect(top).toMatchObject({ code: 0, stderr: "" });
    for (const verb of ["solve", "sample", "observe", "get", "apply", "undo", "host", "stop", "capture"]) {
        expect(top.stdout).toMatch(new RegExp(`\\b${verb} +`));
        expect(invoke(verb, "--help")).toMatchObject({ code: 0, stdout: expect.stringContaining(`Usage: kexedit ${verb} `), stderr: "" });
    }
    for (const args of [["describe"], ["describe", "--target", "unused.sock"]]) {
        expect(invoke(...args)).toEqual({ code: 1, stdout: "", stderr: "Unknown command 'describe'. Run kexedit --help for available commands.\n" });
    }
    const { stdout } = invoke("apply", "--help");
    for (const text of ["--ops-file", "nonempty JSON list", 'path "p"', '"od" + "oi" replace',
        '"oi" adds', '"od" removes', '"li" inserts', '"ld" removes', 'A mismatched "od" or "ld" refuses']) {
        expect(stdout).toContain(text);
    }
    await checkShapes(stdout, invoke, output => expect(output).toStartWith("Verdict: complete\n"));
}, 5_000);

test("sample prints the prescription at the center of the requested tick", async () => {
    const file = fixture("first-drop");
    const { initialLanes, transitions } = JSON.parse(await Bun.file(file).text());
    const cubic = (u: number, a: number, b: number, c: number, d: number) =>
        (1 - u) ** 3 * a + 3 * (1 - u) ** 2 * u * b + 3 * (1 - u) * u * u * c + u ** 3 * d;
    for (const tick of [0, 324, 325, 649]) {
        const index = transitions.findIndex(({ start, end }: { start: number; end: number }) => start <= tick && tick < end);
        const { start, end, to, shape: { params: [c1, c2] } } = transitions[index];
        const from = index === 0 ? initialLanes.pitch.value : transitions[index - 1].to;
        const sampled = run("sample", file, String(tick));
        expect(sampled.code, sampled.stderr).toBe(0);
        const { pitch, speed } = JSON.parse(sampled.stdout);
        expect(speed).toEqual({ quantity: "free" });
        expect(pitch.quantity).toBe("normalG");
        expect(Math.abs(pitch.value - cubic((tick - start + 0.5) / (end - start), from, c1, c2, to)), `tick ${tick}`)
            .toBeLessThan(1e-12);
    }
}, 1_000);

test("sample reports a v5 driven target and its acceleration limit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kexedit-driven-"));
    try {
        const file = join(dir, "driven.ride.json");
        const ride = openSavedRide(await Bun.file(fixture("first-drop")).text());
        if (ride.version !== 5) throw new Error("expected a v5 first drop");
        await Bun.write(file, saveRide({ ...ride, energy: { kind: "driven", target: 12, accel: 2 } }));
        const sampled = run("sample", file, "3");
        expect(sampled.code, sampled.stderr).toBe(0);
        expect(JSON.parse(sampled.stdout).speed).toEqual({ quantity: "speedMps", value: 12, accelerationLimit: 2 });
    } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the CLI describes current arguments", () => {
    const described = run("describe");
    expect(described).toMatchObject({ code: 0, stderr: "" });
    expect(run("--help")).toEqual(described);
    for (const verb of ["host", "get", "apply", "undo", "solve", "sample", "describe", "stop"]) {
        expect(described.stdout).toContain(`\n  ${verb} `);
    }
    expect(run("create")).toEqual({ code: 1, stdout: "", stderr: described.stdout });
}, 2_000);

test("CLI dispatch rejects retired commands even with a ride argument", async () => {
    const described = await runCli(["describe"]);
    if (!("stdout" in described)) throw new Error(described.error);
    for (const verb of ["create", "energy", "key", "live", "open", "rates", "retime", "roll", "span", "target"]) {
        await expect(runCli([verb, fixture("first-drop")]), verb).rejects.toThrow(new Error(described.stdout.trimEnd()));
    }
});

test("sample rejects the exclusive end tick", () => {
    expect(run("sample", fixture("first-drop"), "650")).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("[0, 650)") });
});
