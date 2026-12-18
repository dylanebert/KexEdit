import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { openSavedRide } from "./document";
import { hostRide, withRideWriter } from "./host";
import { failure, mutates, requestRide, type Result } from "./request";
import { parseOffset, rideSession, usage } from "./verbs";

export async function runCli([verb, ...args]: string[]): Promise<Result> {
    const invalid = () => { throw new Error(usage.trimEnd()); };
    if (verb === "--help" && args.length === 0) return { stdout: usage };
    if (verb === "host") {
        const [ride, flag, target, view, ...options] = args;
        if (!ride || flag !== "--target" || !target || (args.length > 3 && view !== "--view")) return invalid();
        const noOpen = options[0] === "--no-open";
        const offset = options.slice(noOpen ? 1 : 0);
        if (offset.length && (offset.length !== 2 || offset[0] !== "--offset")) return invalid();
        const offsetMeters = offset.length ? parseOffset(offset[1]) : 0;
        await hostRide(ride, target, view ? { noOpen, offsetMeters } : undefined);
        return { stdout: "" };
    }
    if (!["describe", "get", "solve", "capture", "sample", "observe", "apply", "undo", "stop"].includes(verb)) return invalid();
    if (verb === "describe" && args.length === 0) return { stdout: usage };
    const remote = args[0] === "--target";
    const location = args[remote ? 1 : 0];
    if (!location || location.startsWith("--") || (verb === "stop" && !remote)) return invalid();
    let operands = args.slice(remote ? 2 : 1);
    if (mutates(verb) && operands[0] === "--ops-file") {
        if (operands.length !== 2 || (remote && verb === "undo")) return invalid();
        operands = [await readFile(operands[1], "utf8")];
    }
    if (verb === "capture" && operands[0] === "--output" && operands[1] && !operands[1].startsWith("--")) {
        operands[1] = resolve(operands[1]);
    }
    if (remote) return requestRide(location, verb, operands);
    const local = async (file: string) => {
        const text = await readFile(file, "utf8");
        return rideSession(file, text, openSavedRide(text))(verb, operands);
    };
    return mutates(verb) ? withRideWriter(location, local) : local(location);
}

if (import.meta.main) {
    const result = await runCli(Bun.argv.slice(2)).catch(failure);
    if ("stdout" in result) process.stdout.write(result.stdout);
    else {
        console.error(result.error);
        process.exitCode = result.code;
    }
}
