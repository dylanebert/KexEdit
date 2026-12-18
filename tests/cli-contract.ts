import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import expected from "./cli-contract-results.json";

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
const sampleAt325 = (location: string[]) => ["sample", ...location, "325"];
const observeAt325 = (location: string[]) => ["observe", ...location, "325"];
const editFile = "edit.json", inverseFile = "inverse.json";
const jsonArgs = (args: string[]) => [...args, "--json"];
const sample = JSON.parse(cliExample(jsonArgs(sampleAt325(file))));
const edit = lookup(["cat", editFile]).trimEnd();
const inverse = JSON.parse(lookup(["cat", inverseFile]));
const completeText = cliExample(solve(file));

const original = readFileSync(join(root, "src/authoring/first-drop.kex"), "utf8");
const cwd = mkdtempSync(join(tmpdir(), "kex-cli-"));
const socket = join(cwd, target[1]);
const hostLock = join(cwd, "live.kex.kexedit-lock");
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
function json(args: string[], value: unknown) {
    const actual = run(args);
    try {
        assert.deepEqual(JSON.parse(actual.output), value);
    } catch (error) {
        throw new Error(`${actual.label}: JSON stdout`, { cause: error });
    }
}
function readArgs(args: string[]) {
    return native ? jsonArgs(args) : args;
}
function diagnostic(args: string[], status: number, pattern: RegExp) {
    const actual = run(args, status);
    assert.match(actual.output, pattern, `${actual.label}: stderr`);
}

function bytes(file: string, contents: string) {
    assert.deepEqual(readFileSync(join(cwd, file)), Buffer.from(contents), `${file}: saved bytes`);
}

function inspect(location: string[]) {
    json(readArgs(solve(location)), expected.complete);
    json(readArgs(sampleAt325(location)), sample);
    const { length, endTick, endReason, refusal } = expected.complete;
    json(readArgs(observeAt325(location)), {
        length, endTick, endReason, refusal, tick: 325, offsetMeters: 0, observation: expected.observation,
    });
    const sampleText = cliExample(sampleAt325(file));
    const observationText = cliExample(observeAt325(target));
    if (native) {
        text(solve(location), completeText);
        text(sampleAt325(location), sampleText);
        text(observeAt325(location), observationText);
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
    const refusalText = cliExample(solve(file), { occurrence: 1 });
    json(readArgs(solve(location)), expected.refused);
    if (native) text(solve(location), refusalText);
    const { length, endTick, endReason, refusal } = expected.refused;
    json(readArgs(["observe", ...location, "0"]), {
        length, endTick, endReason, refusal, tick: 0, offsetMeters: 0, observation: null,
    });
    const undo = ["undo", ...location, ...(live ? [] : ["--ops-file", inverseFile])];
    assert.equal(cliExample(undo, { redirect: "/dev/null" }), "", "redirected undo displays no stdout");
    text(undo, original);
    bytes(ride, original);
    text(["get", ...location], original);
    json(readArgs(solve(location)), expected.complete);
    if (native) text(solve(location), completeText);
    if (live) {
        diagnostic(undo, 1, /no edit in history|nothing to undo|history is empty/i);
        bytes(ride, original);
    }
}

async function checkUnixSocket() {
    writeFileSync(join(cwd, "live.kex"), original);
    const process = Bun.spawn([...command, "host", "live.kex", ...target], {
        cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    host = process;
    hostLogs = Promise.all([new Response(process.stdout).text(), new Response(process.stderr).text()]);
    const deadline = performance.now() + 3000;
    while (!existsSync(socket) && host.exitCode === null && performance.now() < deadline) await Bun.sleep(10);
    assert(existsSync(socket) && lstatSync(socket).isSocket(), "host did not bind ride.sock");
    inspect(target);
    editRide("live.kex", target, true);
    bytes("drop.kex", original);
    text(["stop", ...target], "");
    const exit = await Promise.race([host.exited, Bun.sleep(3000).then(() => "timeout")]);
    assert.equal(exit, 0, "host exit after stop");
    const [stdout, stderr] = await hostLogs;
    assert.equal(stdout, "", "headless host stdout");
    if (!native || stderr) assert.equal(stderr, "host listening: ride.sock\n", "headless host stderr");
    assert(!existsSync(socket), "host socket remains after stop");
    assert(!existsSync(hostLock), "host writer lock remains after stop");
    stopped = true;
}

try {
    writeFileSync(join(cwd, file[0]), original);
    const discovery = (args: string[], status = 0) => {
        const output = cliExample(args);
        if (native) text(args, output, status);
    };
    discovery(["--help"]);
    if (probe) {
        json(readArgs(sampleAt325(file)), sample);
    } else {
        discovery(["slove"], 1);
        for (const verb of ["solve", "sample", "apply"]) discovery([verb, "--help"]);
        writeFileSync(join(cwd, editFile), `${edit}\n`);
        inspect(file);
        editRide(file[0], file, false);
        assert(!existsSync(fileLock), "file writer lock remains after undo");

        writeFileSync(join(cwd, "bad.kex"), "{");
        diagnostic(readArgs(["solve", "bad.kex"]), 1, /malformed JSON/i);
        const broken = JSON.parse(readFileSync(join(root, "src/authoring/straight.ride.json"), "utf8"));
        broken.spans[0].normal.push({ tick: 25, value: -1e308, ease: "hold" });
        writeFileSync(join(cwd, "evaluation-error.ride.json"), JSON.stringify(broken));
        diagnostic(readArgs(["solve", "evaluation-error.ride.json"]), 2, /normal discriminant/i);

        if (!filesOnly) await checkUnixSocket();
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
const cases = probe ? (native ? "help and sample probe" : "sample probe") : filesOnly ? "file cases only (Unix sockets not run)" :
    "file and Unix socket cases; host stopped, socket and locks removed";
console.log(`${mode} (${process.platform}): ${cases}; temporary directory removed`);
