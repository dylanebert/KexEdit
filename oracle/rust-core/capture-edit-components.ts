import { execFileSync } from "node:child_process";
import { encode } from "./encode-json";

const pin = "bcadf86277e53c6a4e93072bcd96c33810129f5c";
const negative = process.argv.includes("--negative-control");
const source = execFileSync("git", ["show", `${pin}:src/authoring/ops.ts`], {
    cwd: import.meta.dir, encoding: "utf8",
});
const end = source.indexOf("    try {\n        const document = readLaneDocument(root.document);");
if (!source.startsWith("import ") || end < 0) throw new Error("pin component boundary moved");
// Execute the pinned component loop verbatim, stopping before ride validation.
let loop = source.slice(source.indexOf("\n") + 1, end);
if (negative) {
    const guard = "if (Object.is(a, b)) return true;";
    if (!loop.includes(guard)) throw new Error("pin equality guard moved");
    loop = loop.replace(guard, "if (a === b || Object.is(a, b)) return true;");
}
const code = `${loop}\nreturn root.document;\n}`;
const js = new Bun.Transpiler({ loader: "ts" }).transformSync(code.replace("export function applyOps", "function applyOps"));
const apply = new Function(`${js}\nreturn applyOps;`)();
const lines = (await Bun.file(`${import.meta.dir}/edit-component-cases.jsonl`).text()).trimEnd().split("\n");
for (const line of negative ? lines.slice(0, 1) : lines) {
    const { name, document, ops } = JSON.parse(line);
    let result;
    try {
        const edited = apply(document, ops);
        result = edited === undefined ? { absent: true } : { value: encode(edited) };
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        result = { error: error.message };
    }
    if (negative && (name !== "stale signed zero" || JSON.stringify(result) !== '{"value":["object",[[[120],["number","3ff0000000000000"]]]]}')) {
        throw new Error(`negative control did not accept the stale replacement: ${JSON.stringify(result)}`);
    }
    console.log(JSON.stringify({ name, ...result }));
}
