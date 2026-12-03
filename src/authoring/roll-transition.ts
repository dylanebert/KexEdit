import { type RideDocument, type RollTransition, readRollTransition, rollAt, validateRide } from "./document";

type RollEdit = { start: number } & (
    { action: "create"; end: number } | { action: "set"; destination: number } |
    { action: "move"; newStart: number } | { action: "resize"; edge: "start" | "end"; tick: number } |
    { action: "delete" }
);

type RollUndo = {
    kind: "edit-roll-transition";
    previousVersion: 1 | 2;
    before: RollTransition | null;
    after: RollTransition | null;
};

function rolls(source: RideDocument) {
    return (source.version === 2 ? source.rollTransitions : undefined) ?? [];
}

function selectRoll(source: RideDocument, start: number) {
    const entry = rolls(source).find(item => item.start === start);
    if (!entry) throw new Error("roll transition start: expected an existing transition start tick");
    return entry;
}

function replaceRoll(source: RideDocument, remove: RollTransition | null, add: RollTransition | null,
    restoreV1 = false): RideDocument {
    const rollTransitions = rolls(source).filter(entry => entry.start !== remove?.start);
    if (add) rollTransitions.push(add);
    rollTransitions.sort((a, b) => a.start - b.start);
    const targetTransitions = source.version === 2 ? source.targetTransitions : [];
    if (restoreV1 && !rollTransitions.length && !targetTransitions.length) {
        const { initial, constants, spans } = source;
        return validateRide({ version: 1, initial, constants, spans });
    }
    return validateRide({ ...source, version: 2, targetTransitions, rollTransitions });
}

/** Edit only the addressed roll transition, validating its final placement. */
export function editRollTransition(source: RideDocument, edit: RollEdit) {
    const { start } = edit;
    let before: RollTransition | null = null;
    let after: RollTransition | null = null;
    if (edit.action === "create") {
        after = { start, end: edit.end, destination: rollAt(source, start), shape: "cubic" };
    } else {
        before = selectRoll(source, start);
        switch (edit.action) {
            case "set": after = { ...before, destination: edit.destination }; break;
            case "move": after = { ...before, start: edit.newStart, end: edit.newStart + (before.end - start) }; break;
            case "resize": after = { ...before, [edit.edge]: edit.tick }; break;
            case "delete": break;
        }
    }
    const undo: RollUndo = { kind: "edit-roll-transition", previousVersion: source.version, before, after };
    return { document: replaceRoll(source, before, after), undo };
}

/** Read the addressed transition and prescribed roll rate from start through end, defaulting to start. */
export function inspectRollTransition(source: RideDocument, start: number, tick = start) {
    const transition = selectRoll(source, start);
    if (!Number.isSafeInteger(tick) || tick < transition.start || tick > transition.end) {
        throw new Error(`roll inspection tick: expected an integer in [${transition.start}, ${transition.end}]`);
    }
    return { transition, tick, rollRadPerSecond: rollAt(source, tick) };
}

function isSingleRollChange(before: RollTransition, after: RollTransition) {
    const sameStart = before.start === after.start;
    const sameEnd = before.end === after.end;
    if (sameStart && sameEnd) return true; // Set, including a no-op.
    if (before.destination !== after.destination) return false;
    if (sameStart || sameEnd) return true; // One-edge resize.
    return before.end - before.start === after.end - after.start; // Move.
}

/** Reverse a local roll edit without restoring unrelated keys or transitions. */
export function undoRollTransition(source: RideDocument, receipt: unknown): RideDocument {
    const malformed = () => new Error("roll transition receipt: malformed inverse");
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
        Object.keys(receipt).length !== 4 || !("kind" in receipt) || receipt.kind !== "edit-roll-transition" ||
        !("previousVersion" in receipt) || (receipt.previousVersion !== 1 && receipt.previousVersion !== 2) ||
        !("before" in receipt) || !("after" in receipt)) throw malformed();
    const before = receipt.before === null ? null : readRollTransition(receipt.before, "roll receipt.before");
    const after = receipt.after === null ? null : readRollTransition(receipt.after, "roll receipt.after");
    if ((!before && !after) || (before && receipt.previousVersion === 1) ||
        (before && after && !isSingleRollChange(before, after))) throw malformed();
    if (source.version !== 2) throw new Error("roll transition receipt: requires a v2 ride");
    if (after) {
        const current = selectRoll(source, after.start);
        if (current.end !== after.end || current.destination !== after.destination)
            throw new Error("roll transition receipt: current bounds or destination do not match");
    }
    return replaceRoll(source, after, before, receipt.previousVersion === 1);
}
