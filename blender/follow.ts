import { createInterface } from "node:readline";
import { requestRide } from "../src/authoring/request";

/** Only publish a solve after checking that its input is still the latest commit. */
export async function followRide<T>(target: string, solve: (document: string) => T | Promise<T>) {
    async function get() {
        const result = await requestRide(target, "get", [], 2000).catch(() => null);
        return result && "stdout" in result ? result.stdout : null;
    }

    let previous: string | null = null;
    let solved = false;
    let published: string | undefined;
    const acknowledgements = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    async function send(status: string, candidate?: T) {
        const line = JSON.stringify([status, candidate ?? null]) + "\n";
        await new Promise<void>((resolve, reject) => {
            process.stdout.write(line, error => error ? reject(error) : resolve());
        });
    }

    async function publish(status: string) {
        if (status === published) return;
        await send(status);
        published = status;
    }

    let document = await get();
    while (true) {
        if (document === null) {
            await publish("Disconnected");
        } else {
            if (document !== previous) {
                await publish("Updating");
                let candidate: T | undefined;
                try {
                    candidate = await solve(document);
                } catch {
                    // A physical refusal is an export; only evaluation errors arrive here.
                }
                previous = document;
                solved = candidate !== undefined;
                if (candidate !== undefined) {
                    await send("Candidate", candidate);
                    // A stdout write can complete before Blender has drained the payload.
                    // Do not validate or publish until Blender has staged the whole candidate.
                    const ack = await acknowledgements.next();
                    if (ack.done) return;
                    if (ack.value !== "ready") throw new Error("invalid candidate acknowledgement");
                }
                const current = await get();
                if (current !== document) {
                    document = current;
                    continue;
                }
            }
            await publish(solved ? "Live" : "Solve failed");
        }
        await Bun.sleep(250);
        document = await get();
    }
}
