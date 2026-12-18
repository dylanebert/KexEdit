import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import expected from "./cli-contract-results.json";
import { parseObserve, parseSample, parseSolve } from "../scripts/native-inspection";
import { builtInShapes } from "../src/authoring/shape-definitions";

const [mode, ...options] = Bun.argv.slice(2);
const probe = options[0] === "--probe";
const filesOnly = options[0] === "--files";
if (probe || filesOnly) options.shift();
const [separator, ...command] = options;
assert((mode === "reference" || mode === "native") && separator === "--" && command.length,
    "Usage: bun tests/cli-contract.ts (reference|native) [--probe|--files] -- EXECUTABLE [ARG...]");
assert(probe || filesOnly || process.platform !== "win32",
    "The full contract requires Unix sockets; use --files for the file contract only");
const native = mode === "native";
const root = join(import.meta.dir, "..");
const guide = readFileSync(join(root, "docs/cli-contract.md"), "utf8");
const examples = [...guide.matchAll(/^```console\n([\s\S]*?)^```$/gm)].flatMap(([, block]) =>
    block.split(/(?=^\$ )/m).map(entry => {
        const newline = entry.indexOf("\n");
        return { command: entry.slice(2, newline), output: entry.slice(newline + 1) };
    }));
const matched = new Set<(typeof examples)[number]>();
function lookup(argv: string[], { redirect, occurrence = 0 }: { redirect?: string; occurrence?: number } = {}) {
    // Only the inline JSON operand needs quoting in these examples. Never execute the prompt.
    const prompt = argv.map(arg => arg.startsWith("[") ? `'${arg}'` : arg).join(" ") +
        (redirect === undefined ? "" : ` > ${redirect}`);
    const entry = examples.filter(entry => entry.command === prompt)[occurrence];
    assert(entry, `Missing example: ${prompt} (${occurrence + 1})`);
    matched.add(entry);
    return entry.output;
}
const cliExample = (args: string[], options?: Parameters<typeof lookup>[1]) => lookup(["kexedit", ...args], options);

const file = ["drop.kex"], target = ["--target", "ride.sock"];
const solve = (location: string[]) => ["solve", ...location];
const sampleAt324 = (location: string[]) => ["sample", ...location, "324"];
const observeAt325 = (location: string[]) => ["observe", ...location, "325"];
const editFile = "edit.json", inverseFile = "inverse.json";

const edit = lookup(["cat", editFile]).trimEnd();
const inverse = JSON.parse(lookup(["cat", inverseFile]));
const completeText = cliExample(solve(file));

const original = readFileSync(join(root, "src/authoring/first-drop.kex"), "utf8");
// Keep live fixtures within Darwin's Unix socket path limit, independent of TMPDIR.
const temp = process.platform === "darwin" && !filesOnly && !probe ? "/tmp" : tmpdir();
const cwd = mkdtempSync(join(realpathSync(temp), "kex-cli-"));
const socket = join(cwd, target[1]);
const fileLock = join(cwd, "drop.kex.kexedit-lock");
let host: ReturnType<typeof Bun.spawn> | undefined;
let hostLogs: Promise<string[]> | undefined;
let stopped = false;

function run(args: string[], status = 0) {
    const label = `${mode}: kexedit ${args.join(" ")}`;
    try {
        const result = Bun.spawnSync([...command, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 3000 });
        const stdout = result.stdout.toString();
        const stderr = result.stderr.toString();
        assert.equal(result.exitCode, status, `exit status (signal ${result.signalCode}):\n${stderr || stdout}`);
        assert.equal(status ? stdout : stderr, "", status ? "failure stdout" : "success stderr");
        if (status) assert(stderr.trim(), "missing stderr diagnostic");
        return { label, output: status ? stderr : stdout };
    } catch (error) {
        throw new Error(label, { cause: error });
    }
}
function text(args: string[], output: string, status = 0) {
    const actual = run(args, status);
    assert.equal(actual.output, output, `${actual.label}: ${status ? "stderr" : "stdout"}`);
}
function inspection(args: string[], value: unknown, transcript?: string) {
    const { label, output } = run(args);
    try {
        const actual = !native ? JSON.parse(output) : args[0] === "solve" ? parseSolve(output) :
            args[0] === "sample" ? parseSample(output) : parseObserve(output);
        assert.deepEqual(actual, native && args[0] === "sample" ? { step: Number(args.at(-1)), lanes: value } : value);
        if (native && transcript !== undefined) assert.equal(output, transcript);
        return output;
    } catch (error) {
        throw new Error(`${label}: inspection stdout\n${output}`, { cause: error });
    }
}
function diagnostic(args: string[], status: number, pattern: RegExp) {
    const actual = run(args, status);
    assert.match(actual.output, pattern, `${actual.label}: stderr`);
}

function rejectsJson(location: string[]) {
    for (const args of [solve(location), sampleAt324(location), observeAt325(location)]) {
        text([...args, "--json"], `${args[0]}: unexpected argument '--json'\n`, 1);
    }
}

function bytes(file: string, contents: string) {
    assert.deepEqual(readFileSync(join(cwd, file)), Buffer.from(contents), `${file}: saved bytes`);
}

function inspect(location: string[]) {
    const complete = inspection(solve(location), expected.complete, completeText);
    if (native && location === file) {
        const rows = complete.trimEnd().split("\n");
        assert(rows.length <= 16, `First-drop solve uses ${rows.length} rows`);
        for (const row of rows) assert([...row].length <= 80, `First-drop solve exceeds 80 columns: ${row}`);
    }
    inspection(sampleAt324(location), expected.sample, cliExample(sampleAt324(file)));
    const { length, endTick, endReason, refusal } = expected.complete;
    inspection(observeAt325(location), {
        length, endTick, endReason, refusal, tick: 325, offsetMeters: 0, observation: expected.observation,
    }, cliExample(observeAt325(target)));
    if (native && location === target) rejectsJson(location);
}

function checkHelp() {
    const top = run(["--help"]).output;
    for (const verb of ["solve", "sample", "observe", "get", "apply", "undo", "host", "stop", "capture"]) {
        assert.match(top, new RegExp(`\\b${verb} +`), `--help lists ${verb}`);
        assert(run([verb, "--help"]).output.startsWith(`Usage: kexedit ${verb} `), `${verb} --help shows usage`);
    }
    for (const args of [["describe"], ["describe", "--target", "unused.sock"]]) {
        text(args, "Unknown command 'describe'. Run kexedit --help for available commands.\n", 1);
    }

    const help = run(["apply", "--help"]).output.replace(/\s+/g, " ");
    for (const phrase of ["--ops-file", "nonempty JSON list", 'path "p"', '"od" + "oi" replace',
        '"oi" adds', '"od" removes', '"li" inserts', '"ld" removes', 'A mismatched "od" or "ld" refuses']) {
        assert(help.includes(phrase), `apply --help omits ${phrase}`);
    }
    const shapes = /Shapes:\s*(\w+) takes params \[c1, c2\], absolute cubic controls in the transition's units; (\w+(?:, \w+)*) take params null\./.exec(help);
    assert(shapes, "apply --help omits shape parameters");
    const [, cubic, presets] = shapes;
    const ids = [cubic, ...presets.split(", ")];
    assert.deepEqual(ids.sort(), Object.keys(builtInShapes).sort(), "apply --help lists every built-in shape");
    const { initialLanes, transitions: [first] } = JSON.parse(original);
    for (const id of ids) {
        const params = id === cubic ? [initialLanes.pitch.value, first.to] : null;
        const ops = [{ p: ["transitions", 0, "shape"], od: first.shape, oi: { id, params } }];
        const inverse = run(["apply", ...file, JSON.stringify(ops)]).output;
        assert.equal(parseSolve(run(solve(file)).output).endReason, "complete", `solve after applying ${id}`);
        text(["undo", ...file, inverse], original);
        bytes(file[0], original);
    }
}

function editRide(ride: string, location: string[], live: boolean) {
    text(["get", ...location], original);
    const applyFromFile = (location: string[]) => ["apply", ...location, "--ops-file", editFile];
    const apply = live ? ["apply", ...location, edit] : applyFromFile(location);
    const redirect = live ? undefined : inverseFile;
    const applyOutput = cliExample(apply, { redirect });
    const applied = run(apply);
    assert.deepEqual(JSON.parse(applied.output), inverse, `${applied.label}: inverse JSON`);
    if (redirect) {
        assert.equal(applyOutput, "", "redirected apply displays no stdout");
        writeFileSync(join(cwd, redirect), applied.output);
    } else {
        assert.deepEqual(JSON.parse(applyOutput), inverse, "live example inverse JSON");
    }
    const changed = original.replace('"speed": 6.7', '"speed": 0');
    bytes(ride, changed);
    text(["get", ...location], changed);
    const staleText = cliExample(applyFromFile(file));
    text(applyFromFile(location), native ? staleText : 'op 0: stale old value at ["initial","speed"]\n', 1);
    bytes(ride, changed);
    inspection(solve(location), expected.refused, cliExample(solve(file), { occurrence: 1 }));
    const { length, endTick, endReason, refusal } = expected.refused;
    inspection(["observe", ...location, "0"], {
        length, endTick, endReason, refusal, tick: 0, offsetMeters: 0, observation: null,
    }, cliExample(["observe", ...file, "0"]));
    const undo = ["undo", ...location, ...(live ? [] : ["--ops-file", inverseFile])];
    assert.equal(cliExample(undo, { redirect: "/dev/null" }), "", "redirected undo displays no stdout");
    text(undo, original);
    bytes(ride, original);
    text(["get", ...location], original);
    inspection(solve(location), expected.complete, completeText);
    if (live) {
        diagnostic(undo, 1, /no edit in history|nothing to undo|history is empty/i);
        bytes(ride, original);
    }
}

const sharp = "sharp.kex";
function writeSharp() {
    writeFileSync(join(cwd, sharp), JSON.stringify({
        kex: 1, version: 6, length: 2,
        initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 10 },
        constants: { g: 10, heartToCom: 0, mass: 500, friction: 0, drag: 0 },
        lanes: {
            pitch: [{ start: 0, end: 2, quantity: "normalG", values: [1, 2] }],
            yaw: [{ start: 0, end: 2, quantity: "lateralG", values: [0, 0] }],
            roll: [{ start: 0, end: 2, quantity: "rollRadPerSecond", values: [0, 0] }],
            speed: [{ start: 0, end: 2, quantity: "speedMps", values: [10, 10], accelerationLimit: 1 }],
        },
    }));
}
function checkSharp(location: string[]) {
    const sample = (step: number, normal: number) => inspection(["sample", ...location, String(step)], {
        pitch: { quantity: "normalG", value: normal }, yaw: { quantity: "lateralG", value: 0 },
        roll: { quantity: "rollRadPerSecond", value: 0 },
        speed: { quantity: "speedMps", value: 10, accelerationLimit: 1 },
    });
    sample(0, 1);
    const outgoing = sample(1, 2);
    if (native) {
        text(["sample", ...location, "2"], "sample step: expected an integer in [0, 2)\n", 1);
        text(["sample", ...location, "-1"], "sample step: expected a nonnegative integer\n", 1);
    } else {
        diagnostic(["sample", ...location, "2"], 1, /\[0, 2\)/);
    }

    for (const [tick, expectedNormal] of [[0, 1], [1, 1], [2, 1 + Math.cos(0.01)]]) {
        // Flat 1g needs no pitch. At the start of step 1, 2g needs an extra
        // 10 m/s² at 10 m/s: 1 rad/s for 10 ms. At arrival the centripetal
        // term is still 1g, but the gravity projection is cos(0.01) g.
        // Speed and rate are exact in f32. In 1 - 2*qx² the f32 packing
        // error of qx = sin(0.005) is at most 2^-32, giving < 5e-12 in g.
        const { label, output } = run(["observe", ...location, String(tick)]);
        const { observation, ...boundary } = native ? parseObserve(output) : JSON.parse(output);
        assert.deepEqual(boundary, { length: 2, endTick: 2, endReason: "complete", refusal: null, tick, offsetMeters: 0 }, label);
        const matches = (normal: number) => Math.abs(normal - expectedNormal) < 5e-12;
        assert(observation && matches(observation.normal), `${label}: expected ${expectedNormal}g, got ${observation?.normal}g`);
        if (tick === 1) {
            const wrong = (native ? parseSample(outgoing).lanes : JSON.parse(outgoing)).pitch.value;
            assert(!matches(wrong), `${label}: outgoing step incorrectly matches the incoming load`);
        }
    }
}

const acceleratingRoll = "accelerating-roll.kex";
function writeAcceleratingRoll() {
    // As in the accelerating-roll observation oracle, pitch and yaw stay
    // zero, so only the roll angle changes the gravity projection.
    writeFileSync(join(cwd, acceleratingRoll), JSON.stringify({
        kex: 1, version: 6, length: 2,
        initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 2.125 },
        constants: { g: 8, heartToCom: 0, mass: 1, friction: 0, drag: 0 },
        lanes: {
            pitch: [{ start: 0, end: 2, quantity: "pitchRadPerSecond", values: [0, 0] }],
            yaw: [{ start: 0, end: 2, quantity: "yawRadPerSecond", values: [0, 0] }],
            roll: [{ start: 0, end: 2, quantity: "rollRadPerSecond", values: [8, 0] }],
            speed: [{ start: 0, end: 2, quantity: "speedMps", values: [10, 10], accelerationLimit: [200, 425] }],
        },
    }));
}
function checkDisplacedRoll(location: string[]) {
    // Constant acceleration: v = v0 + at and s = v0*t + a*t²/2.
    // At 5 ms in step 0: v = 3.125 m/s, s = 0.013125 m, roll = 0.04 rad.
    // At tick 2: v = 8.375 m/s and s = 0.03125 + 0.0625 = 0.09375 m.
    const offsetMeters = 0.013125 - 0.09375;
    const { label, output } = run(["observe", ...location, "2", "--offset", String(offsetMeters)]);
    const { observation, ...boundary } = native ? parseObserve(output) : JSON.parse(output);
    assert.deepEqual(boundary, { length: 2, endTick: 2, endReason: "complete", refusal: null, tick: 2, offsetMeters }, label);
    assert(observation, `${label}: station must be realized`);
    assert.equal(observation.speedMps, 8.375, `${label}: speed belongs to tick 2, not the station`);
    assert.equal(observation.longitudinal, 425 / 8, `${label}: acceleration belongs to incoming step 1, not the station's step 0`);
    // Packed endpoint distances, speeds and rates are exact here. Station
    // interpolation starts at identity; only f64 arithmetic needs allowance.
    for (const [field, want] of Object.entries({
        rollRadPerSecond: 8 * 8.375 / 3.125, normal: Math.cos(0.04), lateral: -Math.sin(0.04),
    })) {
        assert(Math.abs(observation[field] - want) < 1e-12, `${label}: ${field} expected ${want}, got ${observation[field]}`);
    }
}

function checkPartial(location: string[]) {
    // Two flat driven ticks at 1 m/s, then forces requiring at least 5 m/s.
    // The published distance and position are f32; the station loads are analytic.
    const refusal = { reason: "unsatisfiable", tick: 2, lane: "forces", quantity: "speed magnitude", need: 5, have: 1 };
    const solved = { length: 4, endTick: 2, endReason: "unsatisfiable", refusal };
    const extent = (value: number) => ({ min: { value, tick: 0 }, max: { value, tick: 0 } });
    const distance = Math.fround(2 * 0.01 * 1);
    inspection(solve(location), {
        ...solved, endpoint: { position: [0, 0, -distance], rotation: [0, 0, 0, 1], omega: [0, 0, 0], speed: 1, distance, a: 0 },
        extremes: { height: extent(0), speed: extent(1), normal: extent(1), lateral: extent(0) },
    });
    inspection(["sample", ...location, "0"], {
        pitch: { quantity: "pitchRadPerSecond", value: 0 },
        yaw: { quantity: "yawRadPerSecond", value: -0 },
        roll: { quantity: "rollRadPerSecond", value: 0 },
        speed: { quantity: "speedMps", value: 1, accelerationLimit: 2 },
    });
    inspection(["sample", ...location, "3"], {
        pitch: { quantity: "normalG", value: 1 }, yaw: { quantity: "lateralG", value: 0 },
        roll: { quantity: "rollRadPerSecond", value: 0 },
        speed: { quantity: "speedMps", value: 1, accelerationLimit: 2 },
    });
    inspection(["observe", ...location, "2", "--offset", "-0"], {
        ...solved, tick: 2, offsetMeters: -0,
        observation: { lateral: 0, normal: 1, longitudinal: 0, rollRadPerSecond: 0, speedMps: 1 },
    });
    inspection(["observe", ...location, "3"], { ...solved, tick: 3, offsetMeters: 0, observation: null });
}

async function checkUnixSocket(ride: string, check: (location: string[]) => void) {
    stopped = false;
    const process = Bun.spawn([...command, "host", ride, ...target], {
        cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    host = process;
    hostLogs = Promise.all([new Response(process.stdout).text(), new Response(process.stderr).text()]);
    const deadline = performance.now() + 3000;
    while (!existsSync(socket) && host.exitCode === null && performance.now() < deadline) await Bun.sleep(10);
    assert(existsSync(socket) && lstatSync(socket).isSocket(), "host did not bind ride.sock");
    check(target);
    text(["stop", ...target], "");
    const exit = await Promise.race([host.exited, Bun.sleep(3000).then(() => "timeout")]);
    assert.equal(exit, 0, "host exit after stop");
    const [stdout, stderr] = await hostLogs;
    assert.equal(stdout, "", "headless host stdout");
    if (!native || stderr) assert.equal(stderr, "host listening: ride.sock\n", "headless host stderr");
    assert(!existsSync(socket), "host socket remains after stop");
    assert(!existsSync(join(cwd, `${ride}.kexedit-lock`)), "host writer lock remains after stop");
    stopped = true;
}

try {
    writeFileSync(join(cwd, file[0]), original);
    const discovery = (args: string[], status = 0) => {
        const output = cliExample(args);
        if (native) text(args, output, status);
    };
    writeSharp();
    checkSharp([sharp]);
    writeAcceleratingRoll();
    checkDisplacedRoll([acceleratingRoll]);
    const partial = "partial.kex";
    const sampleDocument = `{
        "kex":1,"version":6,"length":4,
        "initial":{"position":[0,0,0],"rotation":[0,0,0,1],"speed":1},
        "constants":{"g":9.81,"heartToCom":0,"mass":500,"friction":0,"drag":0},
        "lanes":{
            "pitch":[{"start":0,"end":2,"quantity":"pitchRadPerSecond","values":[0,0]},
                     {"start":2,"end":4,"quantity":"normalG","values":[1,1]}],
            "yaw":[{"start":0,"end":2,"quantity":"yawRadPerSecond","values":[-0,0]},
                   {"start":2,"end":4,"quantity":"lateralG","values":[0,0]}],
            "roll":[{"start":0,"end":4,"quantity":"rollRadPerSecond","values":[0,0,0,0]}],
            "speed":[{"start":0,"end":4,"quantity":"speedMps","values":[1,1,1,1],"accelerationLimit":2}]
        }
    }`;
    writeFileSync(join(cwd, partial), sampleDocument);
    checkPartial([partial]);
    if (probe) {
        inspection(sampleAt324(file), expected.sample);
        if (native) rejectsJson(file);
    } else {
        discovery(["--help"]);
        discovery(["slove"], 1);
        for (const verb of ["solve", "sample", "observe", "apply"]) discovery([verb, "--help"]);
        if (native) {
            checkHelp();
            rejectsJson(file);
        }
        writeFileSync(join(cwd, editFile), `${edit}\n`);
        inspect(file);
        editRide(file[0], file, false);
        assert(!existsSync(fileLock), "file writer lock remains after undo");

        writeFileSync(join(cwd, "bad.kex"), "{");
        diagnostic(["solve", "bad.kex"], 1, /malformed JSON/i);
        const broken = JSON.parse(readFileSync(join(root, "src/authoring/straight.ride.json"), "utf8"));
        broken.spans[0].normal.push({ tick: 25, value: -1e308, ease: "hold" });
        writeFileSync(join(cwd, "evaluation-error.ride.json"), JSON.stringify(broken));
        diagnostic(["solve", "evaluation-error.ride.json"], 2, /normal discriminant/i);

        const stalled = JSON.parse(sampleDocument);
        stalled.initial.speed = 0;
        stalled.length = 1;
        for (const lane of ["pitch", "yaw", "roll"]) {
            stalled.lanes[lane] = [{ start: 0, end: 1, quantity: `${lane}RadPerSecond`, values: [0] }];
        }
        stalled.lanes.speed = [{ start: 0, end: 1, quantity: "free" }];
        writeFileSync(join(cwd, "stalled.kex"), JSON.stringify(stalled));
        inspection(["solve", "stalled.kex"], {
            ...expected.refused, length: 1, endReason: "stalled",
            refusal: { reason: "stalled", tick: 0, lane: "energy", need: 0, have: 0 },
        });
        if (!filesOnly) {
            writeFileSync(join(cwd, "live.kex"), original);
            await checkUnixSocket("live.kex", location => {
                inspect(location);
                editRide("live.kex", location, true);
                bytes("drop.kex", original);
            });
            await checkUnixSocket(partial, checkPartial);
            await checkUnixSocket(sharp, checkSharp);
            await checkUnixSocket(acceleratingRoll, checkDisplacedRoll);
        }
        const unchecked = examples.filter(entry => !matched.has(entry) &&
            !(filesOnly && entry.command.split(" ").includes("--target")));
        assert.deepEqual(unchecked.map(entry => entry.command), [],
            "Unchecked console prompts");
    }
} finally {
    if (host && !stopped) {
        if (host.exitCode === null) host.kill("SIGKILL");
        await host.exited;
        const [, stderr] = (await hostLogs) ?? [];
        if (stderr) console.error(stderr.trimEnd());
    }
    rmSync(cwd, { recursive: true, force: true });
    assert(!existsSync(cwd), `temporary session remains: ${cwd}`);
}
const cases = probe ? "boundary, displaced observation and exact sample probe" : filesOnly ? "file cases only (Unix sockets not run)" :
    "file and Unix socket cases; host stopped, socket and locks removed";
console.log(`${mode} (${process.platform}): ${cases}; temporary directory removed`);
