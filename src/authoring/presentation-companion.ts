import { writeSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

async function view(offsetMeters: number, noOpen: boolean) {
    // stdin is a private, full-duplex socket inherited from the owning host.
    // Exiting on EOF also closes HTTP clients if the owner is killed abruptly.
    process.stdin.setEncoding("utf8");
    process.stdin.on("end", () => process.exit(0));
    process.stdin.on("error", () => process.exit(1));
    let pending: Promise<string> | undefined;
    let receive: ((text: string) => void) | undefined;
    let text = "";
    process.stdin.on("data", (chunk: string) => {
        if (!receive) process.exit(1);
        if (chunk.endsWith("\0")) {
            const snapshot = text + chunk.slice(0, -1);
            text = "";
            const done = receive;
            receive = undefined;
            pending = undefined;
            done(snapshot);
        } else text += chunk;
    });
    const { serveHostView } = await import("./host-view");
    await serveHostView(() => {
        // Concurrent browser polls may share the one in-flight committed read.
        return pending ??= new Promise<string>(resolve => {
            receive = resolve;
            writeSync(0, "?");
        });
    }, { noOpen, offsetMeters, root: fileURLToPath(new URL("../../", import.meta.url)) });
    writeSync(0, "!");
}

const [mode, offset, noOpen] = Bun.argv.slice(2);
try {
    if (mode === "--host-view") {
        await view(Number(offset), noOpen === "--no-open");
    } else {
        // The native CLI owns the destination. This path is its private staging file.
        if (!mode || Bun.argv.length !== 3) throw new Error("expected one staging path");
        await import("./preload");
        const { renderRide } = await import("./capture");
        const { png, ...receipt } = await renderRide(await Bun.stdin.text());
        await writeFile(mode, png, { flag: "wx" });
        process.stdout.write(JSON.stringify(receipt));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
}
