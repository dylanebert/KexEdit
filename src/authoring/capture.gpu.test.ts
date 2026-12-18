import { expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { poseAt, type Quat, rotate, type Vec3 } from "../path/path";
import { pathOffsetPose } from "../path/placement";
import { openSavedRide, solveRide } from "./document";
import { straightRates } from "../testing/sampled-ride";

import { cli } from "../../tests/native-cli";

function run(cwd: string, executable: string, env: NodeJS.ProcessEnv | undefined, ...args: string[]) {
    const { exitCode, stdout, stderr } = Bun.spawnSync([executable, ...args], { cwd, env });
    return { code: exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

// Dawn reports adapter limit reductions on the rendering process's native stderr.
const dawnLimitWarning = /^Warning: maxDynamic(?:Uniform|Storage)BuffersPerPipelineLayout artificially reduced from \d+ to \d+ to fit dynamic offset allocation limit\.$/;
function unexpectedRenderStderr(stderr: string) {
    return stderr.trimEnd().split(/\r?\n/).filter(line => !dawnLimitWarning.test(line)).join("\n");
}

interface Receipt {
    output: string;
    width: number;
    height: number;
    camera: { position: Vec3; rotation: Quat; fov: number };
}

// Invert the camera pose and project with the pinhole model, not Shallot's view/projection code.
function pixel(point: Vec3, { camera, width, height }: Receipt) {
    const [qx, qy, qz, qw] = camera.rotation;
    const [x, y, z] = rotate([-qx, -qy, -qz, qw], [
        point[0] - camera.position[0], point[1] - camera.position[1], point[2] - camera.position[2],
    ]);
    expect(z).toBeLessThan(0);
    const scale = height / (-2 * z * Math.tan(camera.fov * Math.PI / 360));
    return [Math.floor(width / 2 + x * scale), Math.floor(height / 2 - y * scale)];
}

test("opening capture fits all four cars on a 1.86 m solved straight", async () => {
    const dir = await mkdtemp("/tmp/kex-short-capture-");
    try {
        const ride = join(dir, "short.ride.json"), output = join(dir, "short.png");
        const bytes = JSON.stringify(straightRates(93));
        await writeFile(ride, bytes);
        expect(solveRide(openSavedRide(bytes)).ride!.path().path.header.length).toBeCloseTo(1.86, 5);
        const result = run(dir, cli, undefined, "capture", ride, "--output", output);
        expect(result.code, result.stderr).toBe(0);
        const receipt: Receipt = JSON.parse(result.stdout);
        const image = PNG.sync.read(await readFile(output));
        for (const station of [3.675, 1.225, -1.225, -3.675]) {
            for (const x of [-0.75, 0.75]) for (const y of [-1.175, 0.175]) for (const z of [-1.1, 1.1]) {
                const [px, py] = pixel([x, y, z - station], receipt);
                expect(px, `car ${station}, corner (${px}, ${py})`).toBeGreaterThan(2);
                expect(px).toBeLessThan(receipt.width - 3);
                expect(py).toBeGreaterThan(2);
                expect(py).toBeLessThan(receipt.height - 3);
                expect(hasWarmEdge(image, px, py), `car ${station}, corner (${px}, ${py})`).toBe(true);
            }
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 9_000);

function hasWarmEdge(image: PNG, px: number, py: number) {
    for (let j = py - 2; j <= py + 2; j++) for (let i = px - 2; i <= px + 2; i++) {
        if (i < 0 || i >= image.width || j < 0 || j >= image.height) continue;
        const [r, g, b] = image.data.subarray((j * image.width + i) * 4, (j * image.width + i) * 4 + 3);
        if (r > 180 && g > 145 && g < 0.92 * r && b < 0.8 * g) return true;
    }
    return false;
}

// The grid can supply green pixels, so only count them near the trough.
const pathRadius = 5;
function hasPathPixel(image: PNG, x: number, y: number, allowGreen: boolean) {
    for (let j = y - pathRadius; j <= y + pathRadius; j++) {
        for (let i = x - pathRadius; i <= x + pathRadius; i++) {
            const at = (j * image.width + i) * 4;
            const [r, g, b] = image.data.subarray(at, at + 3);
            if ((r > 130 && g < 0.45 * r && b < 0.35 * r) ||
                (r > 150 && g > 140 && b > 110 && r > g && g > b) ||
                (allowGreen && g > 115 && g > 1.3 * r && g > 1.3 * b)) return true;
        }
    }
    return false;
}

test("capture shows the tick-zero train, crest and trough without editing or changing solve", async () => {
    const dir = await mkdtemp("/tmp/kex-capture-");
    const client = join(dir, "client-alias"), hostDir = join(dir, "host");
    const ride = join(dir, "ride.kex"), target = join(dir, "sock"), output = join(client, "drop.png");
    const bytes = await readFile(join(import.meta.dir, "first-drop.kex"), "utf8");
    await writeFile(ride, bytes);
    // Exercise the same pathname distinction as macOS's /tmp alias on Linux too.
    await symlink(".", client);
    await mkdir(hostDir);
    const deviceLog = join(dir, "devices.jsonl");
    const env = process.env.KEXEDIT_CAPTURE_ADAPTER ? {
        ...process.env,
        KEXEDIT_PRESENTATION_BUN: process.execPath,
        KEXEDIT_PRESENTATION_COMPANION: join(import.meta.dir, "../../tests/capture-device-companion.ts"),
        KEXEDIT_CAPTURE_DEVICE_LOG: deviceLog,
    } : undefined;
    const executable = env ? join(import.meta.dir, "rust/target/release/kexedit") : cli;
    const host = Bun.spawn([executable, "host", "../ride.kex", "--target", "../sock"], { cwd: hostDir, stderr: "pipe", env });
    const hostStderr = new Response(host.stderr).text();
    const local = (verb: string, ...args: string[]) => run(client, executable, env, verb, ride, ...args);
    const remote = (verb: string, ...args: string[]) => run(client, executable, env, verb, "--target", target, ...args);
    try {
        for (let i = 0; i < 100 && !(await lstat(target).catch(() => undefined)); i++) await Bun.sleep(10);
        const before = local("solve");
        expect(before.code, before.stderr).toBe(0);
        expect(remote("solve")).toEqual(before);

        const direct = local("capture", "--output", output);
        expect(direct.code, direct.stderr).toBe(0);
        expect(unexpectedRenderStderr(direct.stderr)).toBe("");
        const receipt: Receipt = JSON.parse(direct.stdout);
        const png = await readFile(output);
        const image = PNG.sync.read(png);
        expect(receipt.output).toBe(output);
        expect([image.width, image.height]).toEqual([receipt.width, receipt.height]);

        const solved = solveRide(openSavedRide(bytes));
        const path = solved.ride!.path().path;
        for (const station of [3.675, 1.225, -1.225, -3.675]) {
            const { position, rotation } = pathOffsetPose(path, station, 1.8, [0, -0.5, 0]);
            // Look for the warm longitudinal edges, not a solid pixel at the heartline.
            let edges = 0;
            for (const x of [-0.75, 0.75]) for (const y of [-0.675, 0.675]) {
                const [dx, dy, dz] = rotate(rotation, [x, y, 0]);
                const [px, py] = pixel([position[0] + dx, position[1] + dy, position[2] + dz], receipt);
                if (hasWarmEdge(image, px, py)) edges++;
            }
            expect(edges, `car at station ${station}`).toBeGreaterThanOrEqual(3);
        }
        const points = Array.from({ length: path.header.count }, (_, i) => poseAt(path, i).position);
        const crest = points.reduce((high, point) => point[1] > high[1] ? point : high);
        const trough = points.slice(points.indexOf(crest) + 1).reduce((low, point) => point[1] < low[1] ? point : low);
        expect(crest[1] - trough[1]).toBeGreaterThan(10);
        for (const [name, point] of [["crest", crest], ["trough", trough]] as const) {
            const [x, y] = pixel(point, receipt);
            expect(x).toBeGreaterThanOrEqual(pathRadius);
            expect(y).toBeGreaterThanOrEqual(pathRadius);
            expect(x).toBeLessThan(image.width - pathRadius);
            expect(y).toBeLessThan(image.height - pathRadius);
            expect(hasPathPixel(image, x, y, name === "trough"), `${name} at (${x}, ${y})`).toBe(true);
        }

        expect(remote("capture", "--output", output)).toMatchObject({ code: 1, stderr: expect.stringContaining("already exists") });
        expect(await readFile(output)).toEqual(png);
        await writeFile(output, "old artifact");
        expect(remote("capture", "--output", output, "--replace")).toEqual({
            code: 0, stdout: direct.stdout, stderr: "",
        });
        expect(await readFile(output)).toEqual(png);
        expect(remote("capture", "--output", ride, "--replace")).toMatchObject({ code: 1, stderr: expect.stringContaining("cannot replace its ride") });
        expect(local("solve")).toEqual(before);
        expect(remote("solve")).toEqual(before);
        expect(remote("get").stdout).toBe(bytes);
        expect(await readFile(ride, "utf8")).toBe(bytes);

        const edit = remote("apply", '[{"p":["initial","speed"],"od":6.7,"oi":8}]');
        expect(edit.code, edit.stderr).toBe(0);
        const live = remote("capture", "--output", "drop.png", "--replace");
        expect(live.code, live.stderr).toBe(0);
        const liveReceipt: Receipt = JSON.parse(live.stdout);
        expect(liveReceipt.output).toBe(join(await realpath(client), "drop.png"));
        const edited = await readFile(output);
        expect(edited.equals(png), "the edited snapshot must change the rendered view").toBe(false);
        const fromFile = local("capture", "--output", output, "--replace");
        expect(fromFile.code, fromFile.stderr).toBe(0);
        expect(JSON.parse(fromFile.stdout)).toEqual({ ...liveReceipt, output });
        expect(await readFile(output)).toEqual(edited);
        if (env) {
            const grants = (await readFile(deviceLog, "utf8")).trim().split("\n");
            expect(grants).toHaveLength(4); // Each successful file/live capture opened a guarded device.
            for (const grant of grants) {
                console.info("KexEdit Dawn capture device", grant);
                const { features, limits } = JSON.parse(grant);
                expect(features).toContain("indirect-first-instance");
                expect(limits.maxBindGroups).toBeGreaterThanOrEqual(4);
                expect(limits.maxStorageBuffersPerShaderStage).toBeGreaterThanOrEqual(8);
            }
        }
        expect(await lstat(join(hostDir, "drop.png")).catch(error => error.code)).toBe("ENOENT");
        expect(remote("stop").code).toBe(0);
        const stderr = await hostStderr;
        expect(await host.exited, stderr).toBe(0);
        expect(unexpectedRenderStderr(stderr)).toBe("host listening: ../sock");
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 25_000);
