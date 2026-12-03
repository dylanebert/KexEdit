import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readRollTransition, readTargetTransition, type RideDocument, type SavedRideDocument, saveRide,
    type TargetTransition, validateRide } from "./document";

export type RetimeAddress = { lane: "target" | "roll"; start: number };
type TransitionRecord = ReturnType<typeof record>;
type Change = { lane: RetimeAddress["lane"]; before: TransitionRecord; after: TransitionRecord };
type V2 = Extract<RideDocument, { version: 2 }>;

function v2(source: SavedRideDocument): V2 {
    if (source.version !== 2) throw new Error("retime: expected a saved version 2 ride");
    return source;
}

function digest(source: V2): string {
    return createHash("sha256").update(saveRide(source)).digest("hex");
}

function record(transition: TargetTransition) {
    // Match the saved JSON representation, including its normalization of signed zero.
    const saved: TargetTransition = JSON.parse(JSON.stringify(transition));
    return { transition: saved, pins: (saved.keys ?? []).map(({ offset, value }) => ({
        tick: transition.start + offset, value,
    })) };
}

function checkedTicks(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value === 0)
        throw new Error("retime: expected a nonzero safe integer tick offset");
    return value;
}

function translate(before: TransitionRecord, ticks: number): TransitionRecord {
    const { transition } = before;
    const start = transition.start + ticks;
    const end = transition.end + ticks;
    if (start < 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end))
        throw new Error("retime: translated bounds must be nonnegative safe integers");
    return record({ ...transition, start, end });
}

function lane(source: V2, name: RetimeAddress["lane"]): readonly TargetTransition[] {
    return name === "target" ? source.targetTransitions : source.rollTransitions ?? [];
}

function replace(source: V2, changes: Change[], from: "before" | "after", to: "before" | "after"): RideDocument {
    function update(name: RetimeAddress["lane"]) {
        const current = new Map(lane(source, name).map(transition => [transition.start, transition]));
        const additions: TargetTransition[] = [];
        for (const change of changes) {
            if (change.lane !== name) continue;
            const old = change[from].transition;
            const found = current.get(old.start);
            if (!found || !isDeepStrictEqual(record(found), change[from]))
                throw new Error(`retime: missing, duplicate or mismatched ${name}:${old.start} record`);
            current.delete(old.start);
            additions.push(change[to].transition);
        }
        return [...current.values(), ...additions].sort((a, b) => a.start - b.start);
    }
    return validateRide({ ...source, targetTransitions: update("target"), rollTransitions: update("roll") });
}

/** Preview a translation of only the named transitions, against one canonical saved source. */
export function previewRetime(source: SavedRideDocument, ticks: number, addresses: RetimeAddress[]) {
    const ride = v2(source);
    checkedTicks(ticks);
    if (addresses.length === 0) throw new Error("retime: select at least one transition");
    const changes = addresses.map(({ lane: name, start }): Change => {
        const selected = lane(ride, name).find(transition => transition.start === start);
        if (!selected) throw new Error(`retime: no ${name}:${start} transition`);
        const before = record(selected);
        return { lane: name, before, after: translate(before, ticks) };
    });
    replace(ride, changes, "before", "after");
    return { kind: "retime-plan", sourceDigest: digest(ride), ticks, changes };
}

function fields(value: unknown, ...keys: string[]): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function readChanges(value: unknown, ticks: number): Change[] {
    if (!Array.isArray(value) || value.length === 0) throw new Error("retime: expected a nonempty change list");
    return value.map(change => {
        if (!fields(change, "lane", "before", "after") || (change.lane !== "target" && change.lane !== "roll") ||
            !fields(change.before, "transition", "pins")) throw new Error("retime: malformed change record");
        const read = change.lane === "target" ? readTargetTransition : readRollTransition;
        const before = record(read(change.before.transition, `retime ${change.lane} before`));
        const after = translate(before, ticks);
        if (!isDeepStrictEqual(change.before, before) || !isDeepStrictEqual(change.after, after))
            throw new Error("retime: expected exact records with a uniform translation and unchanged payload");
        return { lane: change.lane, before, after };
    });
}

/** Apply an exact translation plan only to the canonical source it was previewed against. */
export function commitRetime(source: SavedRideDocument, plan: unknown) {
    const ride = v2(source);
    if (!fields(plan, "kind", "sourceDigest", "ticks", "changes") || plan.kind !== "retime-plan" ||
        typeof plan.sourceDigest !== "string" || !/^[a-f0-9]{64}$/.test(plan.sourceDigest))
        throw new Error("retime: malformed plan");
    if (plan.sourceDigest !== digest(ride)) throw new Error("retime: stale plan; source digest does not match");
    const ticks = checkedTicks(plan.ticks);
    const changes = readChanges(plan.changes, ticks);
    return { document: replace(ride, changes, "before", "after"), undo: { kind: "retime-batch", ticks, changes } };
}

/** Restore the entire batch only where its full post-edit records still match. */
export function undoRetime(source: SavedRideDocument, receipt: unknown): RideDocument {
    const ride = v2(source);
    if (!fields(receipt, "kind", "ticks", "changes") || receipt.kind !== "retime-batch")
        throw new Error("retime: malformed receipt");
    return replace(ride, readChanges(receipt.changes, checkedTicks(receipt.ticks)), "after", "before");
}
