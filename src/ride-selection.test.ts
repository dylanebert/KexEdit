import { expect, test } from "bun:test";
import { createRideSelection } from "./ride-selection";

function pending() {
    let finish!: (value: string) => void;
    const ready = new Promise<string>(resolve => { finish = resolve; });
    return { ready, finish };
}

test("an old file read, module load or host response cannot replace a newer selection", async () => {
    const selection = createRideSelection(), commits: string[] = [];
    const file = pending(), module = pending(), hostResponseIsCurrent = selection.current();
    const commit = (text: string) => commits.push(text);
    const fromFile = selection.open(() => file.ready, commit).catch((error: Error) => error.message);
    const fromModule = selection.open(() => module.ready, commit).catch((error: Error) => error.message);
    await selection.open(async () => "selected", commit);
    file.finish("old file");
    module.finish("old module");
    expect(await Promise.all([fromFile, fromModule])).toEqual(["Ride open was superseded", "Ride open was superseded"]);
    expect(hostResponseIsCurrent()).toBe(false);
    expect(commits).toEqual(["selected"]);
});

test("disposing the view invalidates outstanding work and rejects new submissions", async () => {
    const selection = createRideSelection(), read = pending();
    const commit = () => { throw new Error("stale commit"); };
    const open = selection.open(() => read.ready, commit);
    const responseIsCurrent = selection.current();
    selection.dispose();
    read.finish("late");
    await expect(open).rejects.toThrow("superseded");
    await expect(selection.open(() => read.ready, commit)).rejects.toThrow("superseded");
    expect(responseIsCurrent()).toBe(false);
});
