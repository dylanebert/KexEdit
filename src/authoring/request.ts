import { createConnection } from "node:net";

export type Result = { stdout: string } | { code: 1 | 2; error: string };
export const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export const failure = (error: unknown): Result => ({ code: 1, error: message(error) });
export const mutates = (verb: string) => verb === "apply" || verb === "undo";

/** Send one EOF-framed request. A timeout closes the socket, not just the caller's wait. */
export async function requestRide(target: string, verb: string, args: string[], timeoutMs?: number): Promise<Result> {
    let sent = false;
    try {
        return await new Promise<Result>((resolve, reject) => {
            const socket = createConnection(target);
            const timeout = timeoutMs === undefined ? undefined : setTimeout(() => {
                socket.destroy(new Error("host request timed out"));
            }, timeoutMs);
            socket.setEncoding("utf8");
            let response = "";
            socket.on("connect", () => {
                sent = true;
                socket.end(JSON.stringify([verb, ...args]));
            });
            socket.on("data", chunk => { response += chunk; });
            socket.on("error", reject);
            socket.on("close", () => {
                clearTimeout(timeout);
                try {
                    const result = JSON.parse(response);
                    if (typeof result?.stdout !== "string" &&
                        !((result?.code === 1 || result?.code === 2) && typeof result.error === "string")) {
                        throw new Error("invalid host response");
                    }
                    resolve(result);
                } catch {
                    reject(new Error("lost host response"));
                }
            });
        });
    } catch (error) {
        if (sent && mutates(verb)) throw new Error(`outcome_unknown: ${message(error)}; read the ride before editing again`);
        throw error;
    }
}
