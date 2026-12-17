import { inspect } from "node:util";

// The rule variants are data so a native adapter need not import the reference implementation.
export type Rule =
    | { kind: "exact"; value: unknown }
    | { kind: "bytes"; hex: string }
    | { kind: "scalar"; value: number; bound: number }
    | { kind: "quaternion"; value: readonly number[]; bound: number; normalize: boolean };

const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const show = (value: unknown) => inspect(value, { depth: 1, maxArrayLength: 6 });

function difference(actual: unknown, expected: unknown, path: string): { path: string; detail: string } | undefined {
    if (Object.is(actual, expected)) return;
    if ((Array.isArray(actual) && Array.isArray(expected)) || (record(actual) && record(expected))) {
        if (Array.isArray(actual) && Array.isArray(expected) && actual.length !== expected.length)
            return { path: `${path}.length`, detail: `expected ${expected.length}, got ${actual.length}` };
        const a = actual as Record<string, unknown>, e = expected as Record<string, unknown>;
        for (const key of new Set([...Object.keys(e), ...Object.keys(a)])) {
            const child = `${path}.${key}`;
            if (!Object.hasOwn(a, key)) return { path: child, detail: "missing field" };
            if (!Object.hasOwn(e, key)) return { path: child, detail: "unexpected field" };
            const fail = difference(a[key], e[key], child);
            if (fail) return fail;
        }
        return;
    }
    return { path, detail: `expected ${show(expected)}, got ${show(actual)}` };
}

export const hex = (view: ArrayBufferView) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("hex");

export function compare(caseId: string, field: string, actual: unknown, rule: Rule): void {
    const fail = (path: string, detail: string): never => { throw new Error(`${caseId} ${path}: ${detail}`); };
    switch (rule.kind) {
        case "exact": {
            const mismatch = difference(actual, rule.value, field);
            if (mismatch) fail(mismatch.path, mismatch.detail);
            return;
        }
        case "bytes": {
            const found = ArrayBuffer.isView(actual) ? hex(actual) : fail(field, "expected byte view");
            if (found.length !== rule.hex.length) fail(field, `byte length ${found.length / 2}, expected ${rule.hex.length / 2}`);
            for (let i = 0; i < found.length; i += 2) {
                if (found.slice(i, i + 2) !== rule.hex.slice(i, i + 2))
                    fail(`${field}[${i / 2}]`, `byte ${found.slice(i, i + 2)}, expected ${rule.hex.slice(i, i + 2)}`);
            }
            return;
        }
        case "scalar": {
            if (typeof actual !== "number" || !Number.isFinite(actual) || !Number.isFinite(rule.value) ||
                !Number.isFinite(rule.bound) || !(Math.abs(actual - rule.value) <= rule.bound))
                fail(field, `expected ${rule.value} ± ${rule.bound}, got ${String(actual)}`);
            return;
        }
        case "quaternion": {
            const vector = (q: unknown): number[] => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite)
                ? q : fail(field, "expected four finite quaternion components");
            const a = vector(actual), e = vector(rule.value);
            const an = Math.hypot(...a), en = Math.hypot(...e);
            if (!(Math.abs(an - 1) <= 1e-4 && Math.abs(en - 1) <= 1e-4)) fail(field, "non-unit quaternion");
            const distance = (sign: number) => Math.hypot(...a.map((n, i) =>
                n / (rule.normalize ? an : 1) - sign * e[i] / (rule.normalize ? en : 1)));
            const error = Math.min(distance(1), distance(-1));
            if (!Number.isFinite(rule.bound) || !(error <= rule.bound)) fail(field, `quaternion error ${error} exceeds ${rule.bound}`);
        }
    }
}

export function check(caseId: string, field: string, actual: unknown, value: unknown): void {
    compare(caseId, field, actual, { kind: "exact", value });
}

export function diagnostic(fn: () => unknown): string | null {
    try { fn(); return null; } catch (error) { if (error instanceof Error) return error.message; throw error; }
}
