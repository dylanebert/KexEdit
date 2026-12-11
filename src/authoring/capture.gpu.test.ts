import { expect, test } from "bun:test";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { poseAt, type Quat, rotate, type Vec3 } from "../path/path";
import { tickAt } from "../trajectory/trajectory";
import { openSavedRide, solveRide } from "./document";

const cli = join(import.meta.dir, "cli.ts");
function run(...args: string[]) {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, cli, ...args]);
    return { code: exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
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

// At the crest the box hides the chord's end and the grid can supply green pixels.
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
    const ride = join(dir, "ride.json"), target = join(dir, "sock"), output = join(dir, "drop.png");
    const bytes = await readFile(join(import.meta.dir, "first-drop.ride.json"), "utf8");
    await writeFile(ride, bytes);
    const host = Bun.spawn([process.execPath, cli, "host", ride, "--target", target], { stderr: "pipe" });
    const local = (verb: string, ...args: string[]) => run(verb, ride, ...args);
    const remote = (verb: string, ...args: string[]) => run(verb, "--target", target, ...args);
    try {
        for (let i = 0; i < 100 && !(await lstat(target).catch(() => undefined)); i++) await Bun.sleep(10);
        const before = local("solve");
        expect(before.code, before.stderr).toBe(0);
        expect(remote("solve")).toEqual(before);

        const direct = local("capture", "--output", output);
        expect(direct.code, direct.stderr).toBe(0);
        const receipt: Receipt = JSON.parse(direct.stdout);
        const png = await readFile(output);
        const image = PNG.sync.read(png);
        expect(receipt.output).toBe(output);
        expect([image.width, image.height]).toEqual([receipt.width, receipt.height]);

        const solved = solveRide(openSavedRide(bytes));
        const [trainX, trainY] = pixel(tickAt(solved.trajectory, 0).position, receipt);
        expect(trainX).toBeGreaterThan(1);
        expect(trainY).toBeGreaterThan(1);
        expect(trainX).toBeLessThan(image.width - 1);
        expect(trainY).toBeLessThan(image.height - 1);
        let gold = 0;
        for (let j = trainY - 1; j <= trainY + 1; j++) {
            for (let i = trainX - 1; i <= trainX + 1; i++) {
                const [r, g, b] = image.data.subarray((j * image.width + i) * 4, (j * image.width + i) * 4 + 3);
                if (r > 80 && g > 0.65 * r && g < 0.9 * r && b < 0.55 * g) gold++;
            }
        }
        expect(gold, `train at (${trainX}, ${trainY})`).toBeGreaterThanOrEqual(5);

        const path = solved.ride!.path().path;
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
        expect(remote("capture", "--output", output, "--replace")).toEqual(direct);
        expect(await readFile(output)).toEqual(png);
        expect(remote("capture", "--output", ride, "--replace")).toMatchObject({ code: 1, stderr: expect.stringContaining("cannot replace its ride") });
        expect(local("solve")).toEqual(before);
        expect(remote("solve")).toEqual(before);
        expect(remote("get").stdout).toBe(bytes);
        expect(await readFile(ride, "utf8")).toBe(bytes);
        expect(remote("stop").code).toBe(0);
    } finally {
        if (host.exitCode === null) host.kill();
        await host.exited;
        await rm(dir, { recursive: true, force: true });
    }
}, 9_000);
