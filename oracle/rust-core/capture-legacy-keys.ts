const pin = "bcadf86277e53c6a4e93072bcd96c33810129f5c";
const { exitCode, stdout, stderr } = Bun.spawnSync(["git", "show", `${pin}:src/authoring/document.ts`]);
if (exitCode !== 0) throw new Error(stderr.toString());
const document = stdout.toString();
// Extract the private sampler and its two helpers unchanged from the pin.
let source = document.slice(document.indexOf("function mix("), document.indexOf("// Derive sampling keys"));
if (process.argv.includes("--wrong-pin")) {
    const correct = "if (right?.offset === offset) return right.value;";
    if (!source.includes(correct)) throw new Error("missing negative control site");
    source = source.replace(correct, "if (right?.offset === offset) return a.value;");
}

type Key = { tick: number; value: number; ease: string; bias?: number; seed?: number[];
    pins?: { offset: number; value: number }[] };
const sampler: (keys: Key[]) => (tick: number) => number = new Function(
    new Bun.Transpiler({ loader: "ts" }).transformSync(source) + "\nreturn sampler;",
)();
const ease = { h: "hold", l: "linear", c: "cubic", s: "custom" } as const;
function parseKey(text: string): Key {
    const [tick, value, kind, shape, pins] = text.split(",");
    return { tick: Number(tick), value: Number(value), ease: ease[kind as keyof typeof ease],
        ...(kind === "s" ? { seed: shape.split(":").map(Number), pins: pins?.split("|").map(pair => {
            const [offset, value] = pair.split(":").map(Number);
            return { offset, value };
        }) } : shape === undefined ? {} : { bias: Number(shape) }) };
}

const cases = await Bun.file(new URL("legacy-key-cases.tsv", import.meta.url)).text();
let previous: string | undefined;
let sample: (tick: number) => number;
for (const line of cases.trimEnd().split("\n")) {
    if (line.startsWith("#")) continue;
    const [name, keys, tick, analytic, bound] = line.split("\t");
    if (name !== previous) {
        sample = sampler(keys.split(";").map(parseKey));
        previous = name;
    }
    let actual: number | string;
    try {
        actual = sample!(Number(tick));
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        actual = error.message;
    }
    const display = Object.is(actual, -0) ? "-0" : String(actual);
    const value = Number(analytic);
    const matches = Number.isNaN(value) ? actual === analytic : Number(bound) === 0
        ? Object.is(actual, value)
        : typeof actual === "number" && Math.abs(actual - value) <= Number(bound);
    if (!matches) throw new Error(`${name} tick ${tick}: expected ${analytic}, got ${display}`);
    console.log(`${name}\t${tick}\t${display}`);
}
