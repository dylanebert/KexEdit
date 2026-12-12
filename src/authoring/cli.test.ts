import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tickAt } from "../trajectory/trajectory";
import { openRide, openSavedRide, saveRide, solveRide } from "./document";
import { builtInShapes } from "./shape-definitions";

const cli = join(import.meta.dir, "cli.ts");
const fixture = (name: string) => join(import.meta.dir, `${name}.ride.json`);
const run = (...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, cli, ...args], { stderr: "pipe", timeout: 5000 });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
};

test("v1 through v4 still open and solve, but cannot be edited", () => {
    for (const [i, name] of ["straight", "retime", "body-rates", "geometric-handoff"].entries()) {
        const file = fixture(name);
        const opened = run("get", file);
        expect(opened.code, opened.stderr).toBe(0);
        expect(JSON.parse(opened.stdout).version).toBe(i + 1);
        const solved = run("solve", file);
        expect(solved.code, solved.stderr).toBe(0);
        expect(JSON.parse(solved.stdout).endReason).toBe("complete");
        expect(run("apply", file, '[{"p":["initial","speed"],"od":6,"oi":7}]')).toMatchObject({
            code: 1, stdout: "", stderr: "apply requires a version 5 ride\n",
        });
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
}, 1_000);

test("an op list with a repeated member is refused without editing the ride", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ride-cli-"));
    try {
        const file = join(dir, "ride.json");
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
}, 250);

test("describe states the tick duration that a constant-speed solve travels by", () => {
    const stated = /ticks of (\d+) ms/.exec(run("describe").stdout);
    expect(stated).not.toBeNull();
    const solved = JSON.parse(run("solve", fixture("straight")).stdout);
    const { speed, distance } = solved.endpoint;
    expect(solved).toMatchObject({ endReason: "complete", endpoint: { a: 0 } });
    expect(distance).toBeCloseTo(speed * solved.endTick * Number(stated![1]) / 1000, 5);
}, 1_000);

test("describe names every built-in shape with params that apply and solve", async () => {
    const stated = /Shapes: ([^]*?)\.\n/.exec(run("describe").stdout)?.[1] ?? "";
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
            const applied = run("apply", file, JSON.stringify(ops));
            expect(applied.code, `${id}: ${applied.stderr}`).toBe(0);
            const solved = run("solve", file);
            expect(solved.code, `${id}: ${solved.stderr}`).toBe(0);
            expect(JSON.parse(solved.stdout).endReason, id).toBe("complete");
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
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

test("the CLI describes current arguments and rejects retired commands", () => {
    const described = run("describe");
    expect(described).toMatchObject({ code: 0, stderr: "" });
    expect(run("--help")).toEqual(described);
    for (const verb of ["host", "get", "apply", "undo", "solve", "sample", "describe", "stop"]) {
        expect(described.stdout).toContain(`\n  ${verb} `);
    }
    for (const verb of ["create", "energy", "key", "live", "open", "rates", "retime", "roll", "span", "target"]) {
        expect(run(verb)).toMatchObject({ code: 1, stdout: "", stderr: described.stdout });
    }
    expect(run("sample", fixture("first-drop"), "650")).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("[0, 650)") });
}, 2_000);
