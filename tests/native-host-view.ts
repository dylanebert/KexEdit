// Focused HTTP contract against a native host and a minimal trusted build.
import assert from "node:assert/strict";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { isAbsolute, join } from "node:path";
import { hostViewExchange, hostViewOffsetHeader, hostViewRide } from "../src/authoring/host-view-route";
import { parseObserve } from "../scripts/native-inspection";

const [native] = Bun.argv.slice(2);
assert(native && isAbsolute(native), "pass the absolute path to the native CLI");
const dir = await mkdtemp("/tmp/kex-native-view-");
const trusted = join(dir, "trusted");
const caller = join(dir, "caller");
const ride = join(caller, "ride.kex"), target = join(caller, "sock");
const entry = join(trusted, "src/authoring");
const dist = join(trusted, "dist");
const opener = join(trusted, process.platform === "darwin" ? "open" : "xdg-open");
const marker = join(trusted, "opened");
const env = { ...process.env, PATH: trusted, KEXEDIT_PRESENTATION_BUN: process.execPath,
    KEXEDIT_PRESENTATION_COMPANION: join(entry, "presentation-companion.ts") };
const start = (...options: string[]) => Bun.spawn([native, "host", ride, "--target", target, ...options],
    { cwd: caller, env, stdout: "pipe", stderr: "pipe" });
const children: ReturnType<typeof start>[] = [];
const run = (...args: string[]) => {
    const result = Bun.spawnSync([native, ...args], { cwd: caller });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    return result.stdout.toString();
};
const remote = (verb: string, ...args: string[]) => run(verb, "--target", target, ...args);
const hostURL = async (host: ReturnType<typeof start>) => {
    children.push(host);
    const stdout = host.stdout.getReader();
    try {
        let line = "";
        while (!line.includes("\n")) {
            const { value, done } = await stdout.read();
            if (done) throw new Error(await new Response(host.stderr).text());
            line += Buffer.from(value).toString();
        }
        return new URL(line.trim());
    } finally {
        stdout.releaseLock();
    }
};
const exchange = (url: URL, origin = url.origin) => fetch(new URL(hostViewExchange, url), {
    method: "POST", headers: { Origin: origin, Authorization: `Bearer ${url.hash.slice(1)}` },
});
const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });
const exists = (path: string) => lstat(path).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
});
const failedStart = async (diagnostic: RegExp) => {
    const failed = start("--view", "--no-open");
    children.push(failed);
    assert.equal(await failed.exited, 1);
    assert.equal(await new Response(failed.stdout).text(), "");
    assert.match(await new Response(failed.stderr).text(), diagnostic);
    assert(!(await exists(target)));
    assert(!(await exists(`${ride}.kexedit-lock`)));
};

try {
    await mkdir(entry, { recursive: true });
    await mkdir(join(caller, "dist"), { recursive: true });
    await Bun.write(join(caller, "dist/index.html"), "untrusted caller build");
    await symlink(join(import.meta.dir, "../node_modules"), join(trusted, "node_modules"));
    for (const file of ["presentation-companion.ts", "host-view.ts", "host-view-route.ts"])
        await copyFile(join(import.meta.dir, "../src/authoring", file), join(entry, file));
    await copyFile(join(import.meta.dir, "../src/authoring/first-drop.kex"), ride);
    await writeFile(opener, `#!/bin/sh\nprintf '%s' "$1" > '${marker}'\n`);
    await chmod(opener, 0o700);
    await failedStart(/requires an existing build/);
    await mkdir(join(dist, "assets"), { recursive: true });
    await Bun.write(join(dist, "index.html"), "trusted build");
    await Bun.write(join(dist, "assets/client.js"), "trusted asset");
    await symlink(join(caller, "dist/index.html"), join(dist, "assets/link.js"));
    await failedStart(/must not contain symlinks/);
    await rm(join(dist, "assets/link.js"));

    const host = start("--view", "--no-open", "--offset", "-1");
    const url = await hostURL(host);
    assert.equal(url.hostname, "127.0.0.1");
    assert.match(url.hash, /^#[\w-]{43}$/);
    const endpoint = new URL(hostViewRide, url);
    const port = Number(url.port);
    const idle = createConnection({ host: "127.0.0.1", port });
    idle.on("error", () => {});
    idle.write("GET /view HTTP/1.1\r\n"); // An incomplete HTTP request cannot hold stop.
    try {
        assert.equal(await (await fetch(url)).text(), "trusted build");
        assert.equal(await (await fetch(new URL("/assets/client.js", url))).text(), "trusted asset");
        for (const path of ["/", "/index.html", "/assets/client.js?x", "/src/authoring/host-view.ts"])
            assert.equal((await fetch(new URL(path, url))).status, 403, path);
        assert.equal((await fetch(url, { headers: { Host: `localhost:${port}` } })).status, 403);
        assert.equal((await exchange(url, "https://elsewhere.invalid")).status, 403);
        assert.equal((await fetch(endpoint, { headers: authorization(url.hash.slice(1)) })).status, 403);
        const bearer = await (await exchange(url)).text();
        assert.match(bearer, /^[\w-]{43}$/);
        assert.equal((await exchange(url)).status, 403);
        const headers = authorization(bearer);
        assert.equal((await fetch(endpoint, { headers: authorization("x".repeat(43)) })).status, 403);
        assert.equal((await fetch(endpoint, { headers: { ...headers, Origin: "https://elsewhere.invalid" } })).status, 403);
        assert.equal((await fetch(endpoint, { method: "POST", headers })).status, 405);
        const snapshot = () => fetch(endpoint, { headers });
        const initial = remote("get");
        const response = await snapshot();
        assert.equal(response.headers.get(hostViewOffsetHeader), "-1");
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(await response.text(), initial);
        const defaultOffset = remote("observe", "14");
        assert.equal(defaultOffset, run("observe", ride, "14", "--offset", "-1"));
        assert.equal(parseObserve(defaultOffset).offsetMeters, -1);
        assert.equal(parseObserve(defaultOffset).observation, null);
        const override = remote("observe", "14", "--offset", "-0");
        assert.equal(override, run("observe", ride, "14", "--offset", "-0"));
        const observed = parseObserve(override);
        assert.equal(observed.offsetMeters, -0);
        assert.notEqual(observed.observation, null);
        remote("apply", '[{"p":["length"],"od":650,"oi":651}]');
        const edited = remote("get");
        assert.notEqual(edited, initial);
        assert.equal(await (await snapshot()).text(), edited);
        remote("undo");

        // Move both pathnames out from under the owning host. Neither replacement is its source.
        const oldTarget = `${target}.old`;
        await rename(target, oldTarget);
        await Bun.write(ride, edited);
        const otherRide = join(caller, "other.kex");
        await Bun.write(otherRide, edited);
        const replacement = Bun.spawn([native, "host", otherRide, "--target", target], { cwd: caller, stdout: "pipe", stderr: "pipe" });
        children.push(replacement);
        for (let i = 0; i < 100 && !await exists(target); i++) await Bun.sleep(10);
        assert.equal(remote("get"), edited);
        assert.equal(await (await snapshot()).text(), initial);
        assert.equal(run("stop", "--target", oldTarget), "");
        assert.equal(await host.exited, 0);
        await assert.rejects(snapshot);
        assert.equal(remote("get"), edited);
        remote("stop");
        assert.equal(await replacement.exited, 0);
        assert(!(await Bun.file(marker).exists()), "--no-open launched the browser");

        const restarted = start("--view");
        const next = await hostURL(restarted);
        for (let i = 0; i < 100 && !await Bun.file(marker).exists(); i++) await Bun.sleep(10);
        assert.equal(await readFile(marker, "utf8"), next.href);
        const currentEndpoint = new URL(hostViewRide, next);
        const oldToken = new URL(next);
        oldToken.hash = url.hash;
        assert.equal((await exchange(oldToken)).status, 403);
        assert.equal((await fetch(currentEndpoint, { headers })).status, 403);
        const currentBearer = await (await exchange(next)).text();
        assert.equal((await fetch(currentEndpoint, { headers })).status, 403);
        assert.equal(await (await fetch(currentEndpoint, { headers: authorization(currentBearer) })).text(), edited);
        restarted.kill("SIGKILL");
        await restarted.exited;
        for (let i = 0; i < 100; i++) {
            try { await fetch(currentEndpoint); } catch { break; }
            assert(i < 99, "HTTP listener survived its killed owner");
            await Bun.sleep(10);
        }
    } finally {
        idle.destroy();
    }
    console.log("Native host view guards and lifecycle passed");
} finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all(children.map(child => child.exited));
    await rm(dir, { recursive: true, force: true });
}
