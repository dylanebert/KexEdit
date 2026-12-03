import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openRide, saveRide } from "./document";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const fixture = new URL("./retime.ride.json", import.meta.url);

test("public retime previews, commits and undoes one saved batch", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "kex-retime-"));
    try {
        const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, ...args], { cwd });
        const ok = (...args: string[]) => {
            const result = run(...args);
            if (result.exitCode !== 0) throw new Error(result.stderr.toString());
            return result.stdout.toString();
        };
        const refuse = (diagnostic: string, ...args: string[]) => {
            const result = run(...args);
            expect(result.exitCode).toBe(1);
            expect(result.stdout.toString()).toBe("");
            expect(result.stderr.toString()).toContain(diagnostic);
        };
        const file = (name: string) => Bun.file(join(cwd, name));
        const source = await Bun.file(fixture).text();
        const canonical = saveRide(openRide(source));
        await Bun.write(file("source"), source);
        const selection = ["target:34", "target:52", "roll:38"];
        refuse("roll key", "retime", "preview", "source", "+11", ...selection);
        refuse("signed decimal", "retime", "preview", "source", "12.0000000000000001", ...selection);
        const planned = ok("retime", "preview", "source", "+12", ...selection);
        const plan = JSON.parse(planned);
        expect(plan.changes[0]).toMatchObject({ before: { pins: [{ tick: 38, value: 7.2 }] }, after: { pins: [{ tick: 50, value: 7.2 }] } });
        await Bun.write(file("plan"), planned);
        await Bun.write(file("canonical"), canonical);
        refuse("EEXIST", "retime", "commit", "source", "plan", "--receipt", "source");
        const committed = ok("retime", "commit", "canonical", "plan", "--receipt", "receipt");
        await Bun.write(file("committed"), committed);
        expect(committed).toBe(saveRide(openRide(committed)));
        expect(JSON.parse(ok("roll", "inspect", "committed", "50")).rollRadPerSecond).toBe(0.25);
        expect(ok("undo", "committed", "receipt")).toBe(canonical);
        const receipt = await file("receipt").text();
        for (const [name, text] of [["plan", planned], ["receipt", receipt]]) {
            const { changes } = JSON.parse(text);
            // Both selections are valid on their own. Ordinary JSON.parse silently picks the second.
            const ambiguous = text.replace('"changes"', `"changes":${JSON.stringify(changes.slice(-1))},"changes"`);
            const escapedNested = text.replace('"destination"', '"desti\\u006eation":0,"destination"');
            for (const [bad, key] of [[ambiguous, "changes"], [escapedNested, "destination"]]) {
                await Bun.write(file(`duplicate-${name}`), bad);
                const args = name === "plan"
                    ? ["retime", "commit", "source", "duplicate-plan", "--receipt", "rejected"]
                    : ["undo", "committed", "duplicate-receipt"];
                refuse(`duplicate JSON member "${key}"`, ...args);
            }
        }
        const sibling = ok("key", "set", "committed", "0", "normal", "55", "0.9", "hold", "--receipt", "key-receipt");
        await Bun.write(file("sibling"), sibling);
        expect(ok("undo", "sibling", "key-receipt")).toBe(committed);
        const keyReceipt = await file("key-receipt").text();
        await Bun.write(file("ambiguous-kind"), keyReceipt.replace("{", '{"k\\u0069nd":"retime-batch",'));
        refuse('duplicate JSON member "kind"', "undo", "sibling", "ambiguous-kind");
        expect(ok("undo", "sibling", "receipt")).toBe(ok("key", "set", "source", "0", "normal", "55", "0.9", "hold"));
        refuse("stale plan", "retime", "commit", "committed", "plan", "--receipt", "rejected");
        plan.changes[1].after.transition.shape = "linear";
        await Bun.write(file("bad-plan"), JSON.stringify(plan));
        refuse("unchanged payload", "retime", "commit", "source", "bad-plan", "--receipt", "rejected");
        expect(await file("rejected").exists()).toBe(false);
        expect(readdirSync(cwd).filter(name => name.startsWith(".retime-"))).toEqual([]);
        expect(await file("source").text()).toBe(source);
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
}, 10_000);
