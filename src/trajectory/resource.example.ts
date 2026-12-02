import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { evaluateRide } from "./ride";
import { tickAt } from "./trajectory";

export type ResolvedLimit = Readonly<{ netAcceleration: number }>;

export function resolveLimit(path: string, pinnedSha256: string): ResolvedLimit {
    const bytes = readFileSync(path);
    if (createHash("sha256").update(bytes).digest("hex") !== pinnedSha256)
        throw new Error("snapshot SHA-256 mismatch");
    const data: unknown = JSON.parse(bytes.toString("utf8"));
    if (typeof data !== "object" || data === null || !("schema" in data) ||
        data.schema !== "synthetic-longitudinal-limit/v1") throw new Error("invalid limit schema");
    if (!("unit" in data) || data.unit !== "m/s^2") throw new Error("invalid limit unit");
    if (!("frame" in data) || data.frame !== "train-forward") throw new Error("invalid limit frame");
    if (!("netAcceleration" in data) || typeof data.netAcceleration !== "number" ||
        !Number.isFinite(data.netAcceleration) || data.netAcceleration >= 0)
        throw new Error("expected a finite negative net acceleration limit");
    return Object.freeze({ netAcceleration: data.netAcceleration });
}

export function evaluateLimit(limit: ResolvedLimit) {
    return evaluateRide({
        length: 100,
        rate: 100,
        initial: { position: [0, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], speed: 10, distance: 0 },
        constants: { g: 9.81, heartToCom: -0.9, mass: 500, friction: 0.03, drag: 2e-5 },
        intents: Array.from({ length: 100 }, () => ({
            shape: { kind: "rates", omega: [0, 0, 0] },
            energy: { kind: "driven", target: 6, accel: -limit.netAcceleration },
        })),
    });
}

// bun src/trajectory/resource.example.ts [snapshot.json lowercase-sha256]
// These synthetic limits describe net acceleration, not hardware calibration.
if (import.meta.main) {
    try {
        const args = process.argv.slice(2);
        if (args.length !== 0 && args.length !== 2) throw new Error("expected a snapshot path and SHA-256 pin");
        const [path, pin] = args.length === 2 ? args : [
            `${import.meta.dir}/resources/limited.json`,
            "564944bf2b736458fb4ddda089ce05192f9c7938ad94725cdf5b8918590653a0",
        ];
        const { trajectory } = evaluateLimit(resolveLimit(path, pin));
        const { endTick, endReason } = trajectory.header;
        const { position, speed, distance } = tickAt(trajectory, endTick);
        console.log(JSON.stringify({ endReason, endTick, position, speed, distance }));
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
