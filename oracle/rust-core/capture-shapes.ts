// Argument: absolute path to shape-definitions.ts in the reference worktree.
const { builtInShapes } = await import(process.argv[2]);
const cases = await Bun.file(new URL("shape-cases.tsv", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    const [name, id, raw, u, from, to] = line.split("\t");
    let output: string;
    try {
        if (!Object.hasOwn(builtInShapes, id)) throw new Error(`unknown shape ${id}`);
        const shape = builtInShapes[id](JSON.parse(raw));
        // Match the endpoint checks at the pinned evaluateLanes boundary.
        if (!(Math.abs(shape(0, +from, +to) - +from) <= 1e-12)) throw new Error("violates incoming endpoint");
        if (!(Math.abs(shape(1, +from, +to) - +to) <= 1e-12)) throw new Error("violates destination endpoint");
        const value = shape(+u, +from, +to);
        output = Object.is(value, -0) ? "-0" : String(value);
    } catch (error) {
        output = `error: ${error instanceof Error ? error.message : String(error)}`;
    }
    console.log(`${name}\t${output}`);
}
