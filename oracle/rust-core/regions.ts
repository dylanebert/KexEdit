import type { resolvePrescriptions } from "../../src/authoring/prescriptions";
import type { Intent } from "../../src/trajectory/policies";
import { check } from "./compare";

export type Resolution = Intent[] | string;

export async function readExpected(): Promise<Record<string, Resolution>> {
    return JSON.parse(await Bun.file(new URL("./region-reference.json", import.meta.url)).text(),
        (_, value) => value === "-0" ? -0 : value);
}

export function capture(resolve: typeof resolvePrescriptions, ...args: Parameters<typeof resolve>): Resolution {
    try { return resolve(...args); }
    catch (error) { if (error instanceof Error) return error.message; throw error; }
}

export function compareResolution(id: string, actual: Resolution, expected: Resolution): void {
    if (typeof expected === "string" || typeof actual === "string") {
        check(id, "resolution", actual, expected);
        return;
    }
    check(id, "intents.length", actual.length, expected.length);
    for (const [tick, intent] of expected.entries()) check(id, `tick ${tick}`, actual[tick], intent);
}
