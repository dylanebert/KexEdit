import { expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { bendDocument } from "../trajectory/observation.fixture";
import { saveKex } from "./document";
import { hostViewExchange, hostViewOffsetHeader, hostViewRide } from "./host-view-route";

const cli = join(import.meta.dir, "cli.ts");
const spawn = (args: string[]) => Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
async function result(child: ReturnType<typeof spawn>) {
    const [code, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
}
const run = (...args: string[]) => result(spawn(args));
const fixture = join(import.meta.dir, "first-drop.kex");

async function waitForSocket(path: string) {
    for (let i = 0; i < 100; i++) {
        if ((await lstat(path).catch(() => undefined))?.isSocket()) return;
        await Bun.sleep(10);
    }
    throw new Error("host did not create its socket");
}

test("file and host verbs agree, stale edits cannot overwrite commits, and disconnect does not stop the host", async () => {
    const dir = await mkdtemp("/tmp/kex-host-");
    const target = join(dir, "sock");
    const file = join(dir, "file.kex"), hosted = join(dir, "host.kex");
    const opsFile = join(dir, "ops.json");
    const canonical = await readFile(fixture, "utf8");
    await Promise.all([writeFile(file, canonical), writeFile(hosted, canonical)]);
    const host = spawn(["host", hosted, "--target", target]);
    const local = (verb: string, ...args: string[]) => run(verb, file, ...args);
    const remote = (verb: string, ...args: string[]) => run(verb, "--target", target, ...args);
    const same = async (direct: ReturnType<typeof run>, live: ReturnType<typeof run>) => {
        const [a, b] = await Promise.all([direct, live]);
        expect(a.code, a.stderr).toBe(0);
        expect(b).toEqual(a);
        expect(await readFile(hosted, "utf8")).toBe(await readFile(file, "utf8"));
        return a.stdout;
    };
    try {
        await waitForSocket(target);
        await same(local("describe"), remote("describe"));
        expect(await same(local("get"), remote("get"))).toBe(canonical);
        await same(local("solve"), remote("solve"));
        const speed = '[{"p":["initial","speed"],"od":6.7,"oi":-0}]';
        const speedInverse = await same(local("apply", speed), remote("apply", speed));
        expect(JSON.parse(speedInverse)[0].od).toBe(-0);
        const signed = await same(local("get"), remote("get"));
        expect(JSON.parse(signed).initial.speed).toBe(-0);
        for (const [ops, diagnostic] of [
            ['[{"p":["initial","speed"],"od":0,"oi":7}]', "stale old value"],
            ['[{"p":["initial","speed"],"od":-0,"oi":7},{"p":["length"],"od":650,"oi":0}]', "length"],
            ['[{"p":["initial","speed"],"od":-0,"oi":7,"oi":8}]', "duplicate JSON member"],
        ]) {
            const rejected = await remote("apply", ops);
            expect(rejected).toEqual(await local("apply", ops));
            expect(rejected).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(diagnostic) });
            expect((await remote("get")).stdout).toBe(signed);
            expect(await readFile(hosted, "utf8")).toBe(signed);
            expect(await readFile(file, "utf8")).toBe(signed);
        }
        expect(await same(local("undo", speedInverse), remote("undo"))).toBe(canonical);
        expect((await remote("undo")).stderr).toContain("no edit in history");
        const ops = '[{"p":["initialLanes","yaw","value"],"od":0,"oi":0.25}]';
        await writeFile(opsFile, ops);
        const inverse = await same(local("apply", ops), remote("apply", "--ops-file", opsFile));
        expect(JSON.parse(await same(local("sample", "0"), remote("sample", "0")))).toMatchObject({
            yaw: { quantity: "lateralG", value: 0.25 },
        });
        const edited = await same(local("get"), remote("get"));
        expect(edited).not.toBe(canonical);
        const [stale, directStale] = await Promise.all([remote("apply", ops), local("apply", ops)]);
        expect(stale).toEqual(directStale);
        expect(stale).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("stale old value") });
        expect(await readFile(hosted, "utf8")).toBe(edited);
        // The host undoes only its own history; an explicit inverse would pop an entry it did not apply.
        expect(await remote("undo", inverse)).toMatchObject({
            code: 1, stdout: "", stderr: expect.stringContaining("host undo takes no inverse argument"),
        });
        expect(await readFile(hosted, "utf8")).toBe(edited);
        expect(await same(local("undo", inverse), remote("undo"))).toBe(canonical);
        expect((await remote("undo")).stderr).toContain("no edit in history");

        await new Promise<void>((resolve, reject) => {
            const peer = createConnection(target, () => { peer.destroy(); });
            peer.once("close", () => resolve());
            peer.once("error", reject);
        });
        expect(await same(local("get"), remote("get"))).toBe(canonical);

        // Concurrent edits based on the same old value cannot both succeed. Raw requests sent in one tick
        // overlap inside the host, which spawned clients do not.
        const send = (words: string[]) => new Promise<{ stdout?: string; error?: string }>((resolve, reject) => {
            let response = "";
            const peer = createConnection(target, () => { peer.end(JSON.stringify(words)); });
            peer.setEncoding("utf8").on("data", chunk => { response += chunk; });
            peer.once("close", () => resolve(JSON.parse(response)));
            peer.once("error", reject);
        });
        const [first, second] = await Promise.all([send(["apply", ops]), send(["apply", ops.replace("0.25", "0.5")])]);
        expect([first, second].filter(reply => "stdout" in reply)).toHaveLength(1);
        expect(("stdout" in first ? second : first).error).toContain("stale old value");
        expect((await remote("undo")).stdout).toBe(canonical);

        const refused = await run("host", file, "--target", target);
        expect(refused).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("target already exists") });
        expect((await run("apply", hosted, ops)).code).toBe(1);
        const idle = createConnection(target);
        await new Promise<void>((resolve, reject) => {
            idle.once("connect", resolve);
            idle.once("error", reject);
        });
        idle.resume();
        try {
            expect(await remote("stop")).toEqual({ code: 0, stdout: "", stderr: "" });
        } finally {
            idle.destroy();
        }
        expect(await lstat(target).catch(error => error.code)).toBe("ENOENT");
        expect(await lstat(`${hosted}.kexedit-lock`).catch(error => error.code)).toBe("ENOENT");
        expect(await result(host)).toMatchObject({ code: 0, stdout: "", stderr: expect.stringContaining("host listening:") });
        expect(await run("get", hosted)).toEqual({ code: 0, stdout: canonical, stderr: "" });
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 10_000);

test("hosted observation defaults to the offset on the authenticated snapshot", async () => {
    const dir = await mkdtemp("/tmp/kex-observe-host-");
    const target = join(dir, "sock"), ride = join(dir, "ride.kex");
    const document = saveKex(bendDocument);
    await mkdir(join(dir, "dist"));
    await Promise.all([writeFile(ride, document), writeFile(join(dir, "dist/index.html"), "<!doctype html>")]);
    const host = Bun.spawn([process.execPath, "--preload", join(import.meta.dir, "preload.ts"), cli,
        "host", ride, "--target", target, "--view", "--no-open", "--offset", "-0.25"],
    { cwd: dir, stdout: "pipe", stderr: "inherit" });
    const stdout = host.stdout.getReader();
    try {
        let line = "";
        while (!line.includes("\n")) {
            const { done, value } = await stdout.read();
            if (done) throw new Error("host did not print a URL");
            line += Buffer.from(value).toString();
        }
        const url = new URL(line.trim());
        const endpoint = new URL(hostViewRide, url);
        expect((await fetch(endpoint)).headers.has(hostViewOffsetHeader)).toBe(false);
        const exchange = await fetch(new URL(hostViewExchange, url), { method: "POST",
            headers: { Origin: url.origin, Authorization: `Bearer ${url.hash.slice(1)}` } });
        expect(exchange.ok).toBe(true);
        const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${await exchange.text()}` } });
        expect(response.ok).toBe(true);
        expect(response.headers.get(hostViewOffsetHeader)).toBe("-0.25");
        expect(await response.text()).toBe(document);
        const [remote, direct, overridden, zero] = await Promise.all([
            run("observe", "--target", target, "10"), run("observe", ride, "10", "--offset", "-0.25"),
            run("observe", "--target", target, "10", "--offset", "0"), run("observe", ride, "10"),
        ]);
        expect(remote.code, remote.stderr).toBe(0);
        expect(remote).toEqual(direct);
        expect(overridden.code, overridden.stderr).toBe(0);
        expect(overridden).toEqual(zero);
        expect((await run("stop", "--target", target)).code).toBe(0);
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        stdout.releaseLock();
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);

test("the host socket is owner-only even under umask 000", async () => {
    const dir = await mkdtemp("/tmp/kex-private-");
    const target = join(dir, "sock");
    const ride = join(dir, "ride.json");
    await writeFile(ride, await readFile(fixture));
    const host = Bun.spawn(["sh", "-c", 'umask 000; exec "$@"', "sh", process.execPath, cli,
        "host", ride, "--target", target], { stdout: "ignore", stderr: "ignore" });
    try {
        await waitForSocket(target);
        expect((await lstat(target)).mode & 0o777).toBe(0o600);
        expect((await run("stop", "--target", target)).code).toBe(0);
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);

test("a lost mutation response is unknown and the client does not resend", async () => {
    const dir = await mkdtemp("/tmp/kex-lost-");
    const target = join(dir, "sock");
    const requests: string[] = [];
    const server: Server = createServer({ allowHalfOpen: true }, socket => {
        let request = "";
        socket.setEncoding("utf8").on("data", chunk => { request += chunk; });
        socket.on("end", () => { requests.push(request); socket.end(); });
    });
    try {
        await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(target, resolve); });
        const ops = '[{"p":["initial","speed"],"od":6.7,"oi":7}]';
        expect(await run("apply", "--target", target, ops)).toMatchObject({
            code: 1, stdout: "", stderr: expect.stringContaining("outcome_unknown"),
        });
        expect(requests.map(request => JSON.parse(request))).toEqual([["apply", ops]]);
    } finally {
        await new Promise<void>(resolve => { server.close(() => resolve()); });
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);

test("an edit queued behind stop is refused and not committed", async () => {
    const dir = await mkdtemp("/tmp/kex-stop-");
    const target = join(dir, "sock");
    const ride = join(dir, "ride.json");
    await writeFile(ride, await readFile(fixture));
    const host = spawn(["host", ride, "--target", target]);
    try {
        await waitForSocket(target);
        const connect = () => new Promise<Socket>((resolve, reject) => {
            const peer = createConnection(target, () => resolve(peer));
            peer.once("error", reject);
        });
        const reply = (peer: Socket) => new Promise<{ stdout?: string; error?: string }>(resolve => {
            let response = "";
            peer.setEncoding("utf8").on("data", chunk => { response += chunk; });
            peer.once("close", () => resolve(JSON.parse(response)));
        });
        const peers = await Promise.all([connect(), connect(), connect()]);
        const replies = peers.map(reply);
        // The first edit awaits its file write, so stop and the second edit both queue behind it.
        peers[0].end(JSON.stringify(["apply", '[{"p":["length"],"od":650,"oi":651}]']));
        peers[1].end(JSON.stringify(["stop"]));
        peers[2].end(JSON.stringify(["apply", '[{"p":["length"],"od":651,"oi":652}]']));
        const [first, stop, queued] = await Promise.all(replies);
        expect(first.stdout).toBeString();
        expect(stop).toEqual({ stdout: "" });
        expect(queued.error).toContain("host is stopping");
        expect((await result(host)).code).toBe(0);
        expect(JSON.parse(await readFile(ride, "utf8")).length).toBe(651);
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);

test("an edit whose ride write fails is refused and the host keeps the file's document", async () => {
    const dir = await mkdtemp("/tmp/kex-unwritable-");
    const target = join(dir, "sock");
    const ride = join(dir, "ride.json");
    const canonical = await readFile(fixture, "utf8");
    await writeFile(ride, canonical);
    const host = spawn(["host", ride, "--target", target]);
    try {
        await waitForSocket(target);
        // The ride is replaced through a staging directory beside it; a read-only directory refuses that write.
        await chmod(dir, 0o555);
        expect(await run("apply", "--target", target, '[{"p":["length"],"od":650,"oi":651}]')).toMatchObject({
            code: 1, stdout: "", stderr: expect.stringContaining("EACCES"),
        });
        expect(await readFile(ride, "utf8")).toBe(canonical);
        expect((await run("get", "--target", target)).stdout).toBe(canonical);
        expect((await run("undo", "--target", target)).stderr).toContain("no edit in history");
        await chmod(dir, 0o700);
        expect((await run("stop", "--target", target)).code).toBe(0);
    } finally {
        await chmod(dir, 0o700);
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);

test("a relative capture output names the client's directory, not the host's", async () => {
    const dir = await mkdtemp("/tmp/kex-relative-");
    const target = join(dir, "sock");
    const ride = join(dir, "ride.json");
    const hostDir = join(dir, "host"), clientDir = join(dir, "client");
    await Promise.all([mkdir(hostDir), mkdir(clientDir), writeFile(ride, await readFile(fixture))]);
    await writeFile(join(clientDir, "shot.png"), "old artifact");
    // bunfig.toml is found from the working directory, so the host outside the repository names its preload.
    const host = Bun.spawn([process.execPath, "--preload", join(import.meta.dir, "preload.ts"), cli,
        "host", ride, "--target", target], { cwd: hostDir, stdout: "pipe", stderr: "pipe" });
    try {
        await waitForSocket(target);
        // Only the client's shot.png can refuse this before rendering; the host's directory is empty.
        const client = Bun.spawn([process.execPath, cli, "capture", "--target", target, "--output", "shot.png"],
            { cwd: clientDir, stdout: "pipe", stderr: "pipe" });
        expect(await result(client)).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("already exists") });
        expect(await readFile(join(clientDir, "shot.png"), "utf8")).toBe("old artifact");
        expect(await readdir(hostDir)).toEqual([]);
        expect((await run("stop", "--target", target)).code).toBe(0);
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 5_000);
