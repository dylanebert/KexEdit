import { rows } from "./authoring-target";

export type Verb = "apply" | "undo";
export type Reply = { edited: string; inverse?: string } | { error: number[]; unchanged?: string };
export const read = (file: string) => Bun.file(new URL(file, import.meta.url)).text();

export async function rawCases() {
    const source = await read("edit-batch-ride.kex");
    return Promise.all((await rows<{
        name: string; ops: string; ride?: string; rideFile?: string; verb?: Verb;
        syntaxLocation?: [line: number, column: number];
    }>("edit-raw-cases.jsonl")).map(async ({ name, ops, ride, rideFile, verb = "apply", syntaxLocation }) => ({
        name, ops, verb, syntaxLocation,
        ride: rideFile ? await read(rideFile) : ride === "unmarked" ? source.replace('{"kex":1,', "{") : ride ?? source,
    })));
}
