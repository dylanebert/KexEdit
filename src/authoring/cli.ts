import { readFile } from "node:fs/promises";
import { openSavedRide } from "./document";
import { hostRide, requestRide, withRideWriter } from "./host";
import { failure, mutates, type Result, rideSession, usage } from "./verbs";

async function run([verb, ...args]: string[]): Promise<Result> {
    const invalid = () => { throw new Error(usage.trimEnd()); };
    if (verb === "--help" && args.length === 0) return { stdout: usage };
    if (verb === "host") {
        if (args.length !== 3 || args[1] !== "--target" || !args[2]) return invalid();
        await hostRide(args[0], args[2]);
        return { stdout: "" };
    }
    if (verb === "open") {
        if (!args[0] || args[0].startsWith("--") || (args.length !== 1 && (args.length !== 2 || args[1] !== "--no-open"))) {
            return invalid();
        }
        const { serveSavedRide } = await import("./open-host");
        return { stdout: `${await serveSavedRide(args[0], args.length === 2)}\n` };
    }
    if (!["describe", "get", "solve", "sample", "apply", "undo", "stop"].includes(verb)) return invalid();
    if (verb === "describe" && args.length === 0) return { stdout: usage };
    const remote = args[0] === "--target";
    const location = args[remote ? 1 : 0];
    if (!location || location.startsWith("--") || (verb === "stop" && !remote)) return invalid();
    let operands = args.slice(remote ? 2 : 1);
    if (mutates(verb) && operands[0] === "--ops-file") {
        if (operands.length !== 2 || (remote && verb === "undo")) return invalid();
        operands = [await readFile(operands[1], "utf8")];
    }
    if (remote) return requestRide(location, verb, operands);
    const local = async (file: string) => rideSession(file, openSavedRide(await readFile(file, "utf8")))(verb, operands);
    return mutates(verb) ? withRideWriter(location, local) : local(location);
}

const result = await run(Bun.argv.slice(2)).catch(failure);
if ("stdout" in result) process.stdout.write(result.stdout);
else {
    console.error(result.error);
    process.exitCode = result.code;
}
