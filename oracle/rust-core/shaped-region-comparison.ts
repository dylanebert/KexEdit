import { check, compare } from "./compare";
import { shapedCases } from "./shaped-region-cases";

const reference = await Bun.file(new URL("./shaped-region-reference.txt", import.meta.url)).text();
export const expectedShaped = new Map(reference.trimEnd().split(/^case /m).slice(1).map(block => {
    const [id, ...rows] = block.trimEnd().split("\n");
    return [id, rows] as const;
}));
if (expectedShaped.size !== Object.keys(shapedCases).length) throw new Error("shaped reference case count mismatch");

export function compareShaped(target: string, name: string, actual: string[]) {
    const id = `${target} ${name}`;
    const rows = expectedShaped.get(name);
    if (!rows) throw new Error(`${id}: missing reference case`);
    for (let i = 0; i < Math.max(rows.length, actual.length); i++) {
        const row = rows[i];
        const sample = row?.match(/^sample (\w+) (\d+) /);
        const intent = row?.match(/^intent (\d+) /);
        const field = sample ? `${sample[1]} tick ${sample[2]} sample` : intent ? `tick ${intent[1]} intent` : `row ${i + 1}`;
        const pitchTick = sample?.[1] === "pitch" ? sample[2] : intent?.[1];
        if (name === "remaining-easings" && (pitchTick === "0" || pitchTick === "1")) {
            const expected = row.split(" "), found = actual[i]?.split(" ") ?? [];
            const a = Number(found[3]), e = Number(expected[3]);
            found[3] = expected[3];
            check(id, field, found, expected);
            compare(id, `pitch tick ${pitchTick} ${sample ? "sample" : "intent"}`, a,
                { kind: "scalar", value: e, bound: 2 ** -44 });
        } else check(id, field, actual[i], row);
    }
}
