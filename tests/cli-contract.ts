import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import expected from "./cli-contract-results.json";

const [mode, ...options] = Bun.argv.slice(2);
const probe = options[0] === "--probe";
if (probe) options.shift();
const [separator, ...command] = options;
assert((mode === "reference" || mode === "native") && separator === "--" && command.length,
    "Usage: bun tests/cli-contract.ts (reference|native) [--probe] -- EXECUTABLE [ARG...]");
const native = mode === "native";
const root = join(import.meta.dir, "..");
const guide = readFileSync(join(root, "docs/cli-contract.md"), "utf8");
const examples = [...guide.matchAll(/^```console\n([\s\S]*?)^```$/gm)].flatMap(([, block]) =>
    block.split(/(?=^\$ )/m).map(entry => {
        const newline = entry.indexOf("\n");
        return { command: entry.slice(2, newline), output: entry.slice(newline + 1) };
    }));
function lookup(command: string, occurrence = 0) {
    const entry = examples.filter(entry => entry.command === command)[occurrence];
    assert(entry, `Missing example: ${command} (${occurrence + 1})`);
    return entry.output;
}

const sample = JSON.parse(lookup("kexedit sample drop.kex 325 --json"));
const edit = lookup("cat edit.json").trimEnd();
const inverse = JSON.parse(lookup("cat inverse.json"));
const liveInverse = JSON.parse(lookup(`kexedit apply --target ride.sock '${edit}'`));
assert.deepEqual(liveInverse, inverse, "file and live examples must undo the same edit");
const completeText = lookup("kexedit solve drop.kex");
const refusalText = lookup("kexedit solve drop.kex", 1);
const staleText = native ? lookup("kexedit apply drop.kex --ops-file edit.json") : 'op 0: stale old value at ["initial","speed"]\n';

const original = readFileSync(join(root, "src/authoring/first-drop.kex"), "utf8");
const cwd = mkdtempSync(join(tmpdir(), "kex-cli-"));
const socket = join(cwd, "ride.sock");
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
    return native ? [...args, "--json"] : args;
}
function diagnostic(args: string[], status: number, pattern: RegExp) {
    const actual = run(args, status);
    assert.match(actual.output, pattern, `${actual.label}: stderr`);
}

function bytes(file: string, contents: string) {
    assert.deepEqual(readFileSync(join(cwd, file)), Buffer.from(contents), `${file}: saved bytes`);
}

function inspect(location: string[]) {
    json(readArgs(["solve", ...location]), expected.complete);
    json(readArgs(["sample", ...location, "325"]), sample);
    const { length, endTick, endReason, refusal } = expected.complete;
    json(readArgs(["observe", ...location, "325"]), {
        length, endTick, endReason, refusal, tick: 325, offsetMeters: 0, observation: expected.observation,
    });
    if (native) {
        text(["solve", ...location], completeText);
        text(["sample", ...location, "325"], lookup("kexedit sample drop.kex 325"));
        text(["observe", ...location, "325"], lookup("kexedit observe --target ride.sock 325"));
    }
}

function editRide(file: string, location: string[], live: boolean) {
    text(["get", ...location], original);
    const apply = ["apply", ...location, ...(live ? [edit] : ["--ops-file", "edit.json"])];
    const applied = run(apply);
    assert.deepEqual(JSON.parse(applied.output), live ? liveInverse : inverse, `${applied.label}: inverse JSON`);
    if (!live) writeFileSync(join(cwd, "inverse.json"), applied.output);
    const changed = original.replace('"speed": 6.7', '"speed": 0');
    bytes(file, changed);
    text(["get", ...location], changed);
    text(["apply", ...location, "--ops-file", "edit.json"], staleText, 1);
    bytes(file, changed);
    json(readArgs(["solve", ...location]), expected.refused);
    if (native) text(["solve", ...location], refusalText);
    const { length, endTick, endReason, refusal } = expected.refused;
    json(readArgs(["observe", ...location, "0"]), {
        length, endTick, endReason, refusal, tick: 0, offsetMeters: 0, observation: null,
    });
    text(["undo", ...location, ...(live ? [] : ["--ops-file", "inverse.json"])], original);
    bytes(file, original);
    text(["get", ...location], original);
    json(readArgs(["solve", ...location]), expected.complete);
    if (native) text(["solve", ...location], completeText);
    if (live) {
        diagnostic(["undo", ...location], 1, /no edit in history|nothing to undo|history is empty/i);
        bytes(file, original);
    }
}

try {
    writeFileSync(join(cwd, "drop.kex"), original);
    if (native) text(["--help"], lookup("kexedit --help"));
    if (probe) {
        json(readArgs(["sample", "drop.kex", "325"]), sample);
    } else {
        if (native) {
            text(["slove"], lookup("kexedit slove"), 1);
            for (const verb of ["solve", "sample", "apply"]) text([verb, "--help"], lookup(`kexedit ${verb} --help`));
        }
        writeFileSync(join(cwd, "edit.json"), `${edit}\n`);
        inspect(["drop.kex"]);
        editRide("drop.kex", ["drop.kex"], false);
        assert(!existsSync(fileLock), "file writer lock remains after undo");

        writeFileSync(join(cwd, "bad.kex"), "{");
        diagnostic(readArgs(["solve", "bad.kex"]), 1, /malformed JSON/i);
        const broken = JSON.parse(readFileSync(join(root, "src/authoring/straight.ride.json"), "utf8"));
        broken.spans[0].normal.push({ tick: 25, value: -1e308, ease: "hold" });
        writeFileSync(join(cwd, "evaluation-error.ride.json"), JSON.stringify(broken));
        diagnostic(readArgs(["solve", "evaluation-error.ride.json"]), 2, /normal discriminant/i);

        writeFileSync(join(cwd, "live.kex"), original);
        const process = Bun.spawn([...command, "host", "live.kex", "--target", "ride.sock"], {
            cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
        });
        host = process;
        hostLogs = Promise.all([new Response(process.stdout).text(), new Response(process.stderr).text()]);
        const deadline = performance.now() + 3000;
        while (!existsSync(socket) && host.exitCode === null && performance.now() < deadline) await Bun.sleep(10);
        assert(existsSync(socket) && lstatSync(socket).isSocket(), "host did not bind ride.sock");
        const target = ["--target", "ride.sock"];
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
console.log(`${mode}: ${probe ? "discovery/sample probe" : "file and live cases; host stopped, socket and locks removed"}; temporary directory removed`);
