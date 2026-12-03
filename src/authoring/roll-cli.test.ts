import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));

test("public saved roll workflow integrates about the vertical forward axis", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "kex-roll-"));
    try {
        const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, ...args], { cwd });
        const ok = (...args: string[]) => {
            const result = run(...args);
            if (result.exitCode !== 0) throw new Error(result.stderr.toString());
            return result.stdout.toString();
        };
        const write = async (name: string, ...args: string[]) => {
            const text = ok(...args);
            await Bun.write(join(cwd, name), text);
            return text;
        };
        await write("base", "create", "force", "driven", "--duration-ticks", "100", "--position-m", "1", "2", "3",
            "--rotation-xyzw", `${Math.SQRT1_2}`, "0", "0", `${Math.SQRT1_2}`, "--initial-speed-mps", "6",
            "--gravity-mps2", "9.81", "--heart-to-com-m", "0", "--mass-kg", "500", "--friction", "0", "--drag-kg-per-m", "0",
            "--normal-g", "0", "--lateral-g", "0", "--roll-rad-per-s", "0", "--target-speed-mps", "6", "--accel-limit-mps2", "1");
        const keyed = await write("keyed", "key", "set", "base", "0", "roll", "80", "0", "hold");
        const created = await write("created", "roll", "create", "keyed", "20", "40", "--receipt", "create.json");
        expect(ok("undo", "created", "create.json")).toBe(keyed);
        expect(ok("solve", "created")).toBe(ok("solve", "keyed"));
        await write("dest", "roll", "set", "created", "20", "2", "--receipt", "set.json");
        expect(ok("undo", "dest", "set.json")).toBe(created);
        const upstream = await write("upstream", "key", "set", "dest", "0", "roll", "0", "1", "hold");
        const moved = await write("moved", "roll", "move", "upstream", "20", "30", "--receipt", "move.json");
        expect(ok("undo", "moved", "move.json")).toBe(upstream);
        const resized = await write("resized", "roll", "resize", "moved", "30", "end", "60", "--receipt", "resize.json");
        expect(ok("undo", "resized", "resize.json")).toBe(moved);
        const resizeReceipt = await Bun.file(join(cwd, "resize.json")).json();
        for (const patch of [{ destination: 3 }, { start: 25, end: 54 }]) {
            await Bun.write(join(cwd, "malformed.json"), JSON.stringify({ ...resizeReceipt,
                before: { ...resizeReceipt.before, ...patch },
            }));
            const result = run("undo", "resized", "malformed.json");
            expect(result.stdout.toString()).toBe("");
            expect(result.exitCode).toBe(1);
            expect(result.stderr.toString()).toContain("roll transition receipt: malformed inverse");
        }
        await write("deleted", "roll", "delete", "resized", "30", "--receipt", "delete.json");
        expect(ok("undo", "deleted", "delete.json")).toBe(resized);
        expect(JSON.parse(ok("roll", "inspect", "resized", "30"))).toMatchObject({ tick: 30, rollRadPerSecond: 1 });
        for (const [tick, rate] of [[30, 1], [45, 1.5], [60, 2]]) {
            expect(JSON.parse(ok("roll", "inspect", "resized", "30", `${tick}`)).rollRadPerSecond).toBe(rate);
        }
        await write("another", "roll", "create", "resized", "65", "75");
        for (const [args, diagnostic] of [
            [["roll", "inspect", "another", "30", "70"], "roll inspection tick: expected an integer in [30, 60]"],
            [["roll", "inspect", "another", "30", "29"], "roll inspection tick: expected an integer in [30, 60]"],
            [["roll", "resize", "resized", "30", "end", "80"], "conflicts with a roll key"],
            [["roll", "create", "resized", "60", "70"], "cannot share ticks"],
            [["roll", "move", "resized", "30", "30.00000000000000001"], "safe integer in decimal"],
            [["roll", "inspect", "resized", "30", "80.000000000000001"], "safe integer in decimal"],
        ] as const) {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        }
        const solved = JSON.parse(ok("solve", "resized"));
        expect(solved).toMatchObject({ endReason: "complete", endTick: 100, refusal: null });
        const { position, rotation: [x, y, z, w] } = solved.endpoint;
        for (const [i, coordinate] of [1, 8, 3].entries()) expect(position[i]).toBeCloseTo(coordinate, 4);
        // By cubic symmetry, interior samples pair to 3; the midpoint is 1.5.
        // Tick 30 contributes 1, so the transition sum is 1 + 29*1.5.
        const radians = (30 + 1 + 29 * 1.5 + 20 * 2) / 100;
        // World +Y rotation composed with the initial +X quarter turn.
        expect(2 * Math.atan2(y - z, x + w)).toBeCloseTo(radians, 5);
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
}, 10_000);
