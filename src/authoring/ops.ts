import { type LaneDocument, readLaneDocument } from "./document";
import { quantities } from "./shaped-transitions";

export type RideOp = { p: readonly (string | number)[] } & (
    | { oi: unknown; od?: unknown; li?: never; ld?: never }
    | { od: unknown; oi?: never; li?: never; ld?: never }
    | { li: unknown; oi?: never; od?: never; ld?: never }
    | { ld: unknown; oi?: never; od?: never; li?: never }
);

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function index(key: unknown): key is number {
    return typeof key === "number" && Number.isSafeInteger(key) && key >= 0;
}

function has(container: unknown, key: unknown): boolean {
    return Array.isArray(container) ? index(key) && Object.hasOwn(container, key)
        : object(container) && typeof key === "string" && Object.hasOwn(container, key);
}

function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length
            && a.every((value, i) => sameValue(value, b[i]));
    }
    return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length
        && Object.keys(a).every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

function copyJson(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
}

const reserved = new Set(["__proto__", "constructor", "prototype"]);
const lanes = Object.keys(quantities);

function precedes(a: unknown, b: unknown): boolean {
    if (!object(a) || !object(b) || typeof a.start !== "number" || typeof b.start !== "number") return false;
    if (typeof a.lane !== "string" || typeof b.lane !== "string") return false;
    const left = lanes.indexOf(a.lane);
    const right = lanes.indexOf(b.lane);
    return left >= 0 && right >= 0 && (a.start < b.start || (a.start === b.start && left < right));
}

/** Apply JSON0 object edits and list insertions/deletions with plain JSON values to a canonical v5 ride. Components run in sequence; the final
 * ride is validated as a whole. Undo components run in reverse order against that ride.
 */
export function applyOps(document: LaneDocument, ops: readonly RideOp[]): { document: LaneDocument; inverse: RideOp[] } {
    const root: Record<string, unknown> = { document: copyJson(document) };
    const inverse: RideOp[] = [];
    for (const [i, op] of ops.entries()) {
        const fail = (reason: string): never => { throw new Error(`op ${i}: ${reason}`); };
        if (!object(op) || !Array.isArray(op.p)) fail("invalid op shape");
        const { p } = op;
        for (const part of p) {
            if (typeof part === "string" && reserved.has(part)) fail(`reserved path segment ${part}`);
        }
        const oi = Object.hasOwn(op, "oi"), od = Object.hasOwn(op, "od");
        const li = Object.hasOwn(op, "li"), ld = Object.hasOwn(op, "ld");
        if (Object.keys(op).length !== 1 + Number(oi) + Number(od) + Number(li) + Number(ld)
            || (oi || od ? li || ld : li === ld)) fail("invalid op shape");
        const badPath = () => fail(`bad path ${JSON.stringify(p)}`);
        const stale = () => fail(`stale old value at ${JSON.stringify(p)}`);
        let parent: unknown = root;
        for (const part of p.length === 0 ? [] : ["document", ...p.slice(0, -1)]) {
            if (!has(parent, part)) badPath();
            parent = (parent as Record<string | number, unknown>)[part];
        }
        const key = p.length === 0 ? "document" : p.at(-1);
        const undoPath = [...p];
        if (li || ld) {
            if (!Array.isArray(parent) || !index(key) || key > parent.length || (ld && !has(parent, key))) {
                return badPath();
            }
            if (ld && !sameValue(parent[key], copyJson(op.ld))) stale();
            const inserted = li ? copyJson(op.li) : undefined;
            // A delete must also be invertible as an insert at the same index.
            const draft = root.document;
            if (object(draft) && parent === draft.transitions) {
                const entry = li ? inserted : parent[key];
                if (parent.slice(0, key).some(before => precedes(entry, before))
                    || parent.slice(key + Number(ld)).some(after => precedes(after, entry))) {
                    fail("noncanonical transition order");
                }
            }
            if (li) {
                parent.splice(key, 0, inserted);
                inverse.push({ p: undoPath, ld: copyJson(inserted) });
            } else {
                const old = parent[key];
                parent.splice(key, 1);
                inverse.push({ p: undoPath, li: old });
            }
        } else {
            if (!object(parent) || typeof key !== "string") return badPath();
            const exists = has(parent, key);
            const old = exists ? parent[key] : undefined;
            if (exists !== od || (od && !sameValue(old, copyJson(op.od)))) stale();
            if (oi) {
                const inserted = copyJson(op.oi);
                parent[key] = inserted;
                inverse.push(od ? { p: undoPath, od: copyJson(inserted), oi: old }
                    : { p: undoPath, od: copyJson(inserted) });
            } else {
                delete parent[key];
                inverse.push({ p: undoPath, oi: old });
            }
        }
    }
    try {
        const document = readLaneDocument(root.document);
        // The reader sorts transitions. Refuse reordering rather than move an undo path.
        if (!sameValue(document.transitions, (root.document as LaneDocument).transitions)) {
            throw new Error("noncanonical transition order");
        }
        return { document, inverse: inverse.reverse() };
    } catch (error) {
        throw new Error(`invalid result: ${error instanceof Error ? error.message : String(error)}`);
    }
}
