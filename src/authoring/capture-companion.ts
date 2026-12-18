import { writeFile } from "node:fs/promises";
import "./preload";

// The native CLI owns the destination. This path is its private staging file.
const [staged] = Bun.argv.slice(2);
try {
    if (!staged || Bun.argv.length !== 3) throw new Error("expected one staging path");
    const { renderRide } = await import("./capture");
    const { png, ...receipt } = await renderRide(await Bun.stdin.text());
    await writeFile(staged, png, { flag: "wx" });
    process.stdout.write(JSON.stringify(receipt));
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
}
