import { isParameter, type Parameter, type RideDocument, type RideKey, targetAt, type TargetTransition,
    validateRide } from "./document";

interface KeyLane {
    /** Zero-based span index, including when two spans have keys at the same tick. */
    span: number;
    property: Parameter;
}

export interface SetKey extends KeyLane {
    key: RideKey;
}

export interface SetKeyUndo extends KeyLane {
    tick: number;
    previous: Omit<RideKey, "tick"> | null;
}

function changeKey(source: RideDocument, { span, property }: KeyLane, tick: number, key: RideKey | null) {
    const selected = Number.isSafeInteger(span) && span >= 0 ? source.spans[span] : undefined;
    if (!selected) throw new Error("set-key span: expected an existing span index");
    if (!isParameter(property)) throw new Error("set-key property: unknown property");
    if (!Number.isSafeInteger(tick) || tick < selected.start || tick > selected.end)
        throw new Error("set-key tick: expected an integer from span start through span end");

    const keys = selected[property].filter(item => item.tick !== tick);
    if (key) keys.push(key);
    keys.sort((a, b) => a.tick - b.tick);
    const spans = source.spans.slice();
    spans[span] = { ...selected, [property]: keys };
    return validateRide({ ...source, spans });
}

/** Set one authored key without mutating the source; return the data needed to undo it. */
export function setKey(source: RideDocument, { span, property, key }: SetKey) {
    const lane = { span, property };
    const { tick } = key;
    const document = changeKey(source, lane, tick, key);
    const previous = source.spans[span][property].find(item => item.tick === tick);
    const undo: SetKeyUndo = { ...lane, tick, previous: previous ? { value: previous.value, ease: previous.ease } : null };
    return { document, undo };
}

/** Restore the addressed key (or remove the insertion), preserving unrelated edits. */
export function undoSetKey(source: RideDocument, undo: SetKeyUndo): RideDocument {
    return changeKey(source, undo, undo.tick, undo.previous && { ...undo.previous, tick: undo.tick });
}

export type CreateTargetTransition = Pick<TargetTransition, "start" | "end">;
export type CreateTargetTransitionUndo = TargetTransition & {
    kind: "create-target-transition";
    previousVersion: RideDocument["version"];
};
export type SetTargetDestination = Pick<TargetTransition, "start" | "destination">;
export type SetTargetDestinationUndo = TargetTransition & {
    kind: "set-target-destination";
    previousDestination: number;
};
export interface MoveTargetTransition {
    start: number;
    newStart: number;
}
export interface ResizeTargetTransition {
    start: number;
    edge: "left" | "right";
    tick: number;
}
type TargetBoundsUndo = TargetTransition & {
    kind: "set-target-bounds";
    previousStart: number;
    previousEnd: number;
};
export type DeleteTargetTransition = Pick<TargetTransition, "start">;
export type DeleteTargetTransitionUndo = TargetTransition & { kind: "delete-target-transition" };
type TargetTransitionUndo = CreateTargetTransitionUndo | SetTargetDestinationUndo | TargetBoundsUndo |
    DeleteTargetTransitionUndo;

/** Create a linear target transition with its destination set once to the incoming prescribed target. */
export function createTargetTransition(source: RideDocument, { start, end }: CreateTargetTransition) {
    const targetTransitions = source.version === 2 ? source.targetTransitions.slice() : [];
    const transition = { start, end, destination: targetAt(source, start) };
    targetTransitions.push(transition);
    targetTransitions.sort((a, b) => a.start - b.start);
    const document = validateRide({ ...source, version: 2, targetTransitions });
    const undo: CreateTargetTransitionUndo = { kind: "create-target-transition", ...transition,
        previousVersion: source.version };
    return { document, undo };
}

/** Remove just the created transition, restoring v1 if it was the only new v2 content. */
export function undoCreateTargetTransition(source: RideDocument, undo: CreateTargetTransitionUndo): RideDocument {
    const { document, index } = matchTransition(source, undo);
    const targetTransitions = document.targetTransitions.filter((_, i) => i !== index);
    if (undo.previousVersion === 1 && targetTransitions.length === 0) {
        const { initial, constants, spans } = document;
        return validateRide({ version: 1, initial, constants, spans });
    }
    return validateRide({ ...document, targetTransitions });
}

function selectTransition(source: RideDocument, start: number) {
    if (source.version === 2) {
        const index = source.targetTransitions.findIndex(item => item.start === start);
        if (index !== -1) return { document: source, index };
    }
    throw new Error("target transition start: expected an existing transition start tick");
}

/** Set the absolute destination of the transition addressed by its start tick. */
export function setTargetDestination(source: RideDocument, { start, destination }: SetTargetDestination) {
    const { document, index } = selectTransition(source, start);
    const targetTransitions = document.targetTransitions.slice();
    const previous = targetTransitions[index];
    targetTransitions[index] = { ...previous, destination };
    const undo: SetTargetDestinationUndo = { kind: "set-target-destination", start, end: previous.end,
        destination, previousDestination: previous.destination };
    return { document: validateRide({ ...document, targetTransitions }), undo };
}

/** Restore just the addressed transition's destination. */
export function undoSetTargetDestination(source: RideDocument, undo: SetTargetDestinationUndo): RideDocument {
    matchTransition(source, undo);
    return setTargetDestination(source, { start: undo.start, destination: undo.previousDestination }).document;
}

function replaceTransition({ document, index }: ReturnType<typeof selectTransition>, transition: TargetTransition) {
    const targetTransitions = document.targetTransitions.slice();
    targetTransitions[index] = transition;
    targetTransitions.sort((a, b) => a.start - b.start);
    return validateRide({ ...document, targetTransitions });
}

function setTargetBounds(selected: ReturnType<typeof selectTransition>, start: number, end: number) {
    const previous = selected.document.targetTransitions[selected.index];
    const transition = { start, end, destination: previous.destination };
    const undo: TargetBoundsUndo = { kind: "set-target-bounds", ...transition,
        previousStart: previous.start, previousEnd: previous.end };
    return { document: replaceTransition(selected, transition), undo };
}

/** Move the transition to a new start tick, preserving width and destination. Check only its final placement. */
export function moveTargetTransition(source: RideDocument, { start, newStart }: MoveTargetTransition) {
    const selected = selectTransition(source, start);
    const previous = selected.document.targetTransitions[selected.index];
    return setTargetBounds(selected, newStart, newStart + (previous.end - previous.start));
}

/** Set one edge tick, leaving the opposite edge and destination unchanged. */
export function resizeTargetTransition(source: RideDocument, { start, edge, tick }: ResizeTargetTransition) {
    const selected = selectTransition(source, start);
    const previous = selected.document.targetTransitions[selected.index];
    if (edge === "left") return setTargetBounds(selected, tick, previous.end);
    if (edge === "right") return setTargetBounds(selected, start, tick);
    throw new Error("edge: expected left or right");
}

/** Remove one transition by its start tick without changing the document version. */
export function deleteTargetTransition(source: RideDocument, { start }: DeleteTargetTransition) {
    const { document, index } = selectTransition(source, start);
    const targetTransitions = document.targetTransitions.slice();
    const [removed] = targetTransitions.splice(index, 1);
    const undo: DeleteTargetTransitionUndo = { kind: "delete-target-transition", ...removed };
    return { document: validateRide({ ...document, targetTransitions }), undo };
}

function restoreDeletedTransition(source: RideDocument, { start, end, destination }: DeleteTargetTransitionUndo) {
    if (source.version !== 2) throw new Error("target transition receipt: deletion undo requires a v2 ride");
    const targetTransitions = [...source.targetTransitions, { start, end, destination }];
    targetTransitions.sort((a, b) => a.start - b.start);
    return validateRide({ ...source, targetTransitions });
}

function matchTransition(source: RideDocument, { start, end, destination }: TargetTransition) {
    const selected = selectTransition(source, start);
    const current = selected.document.targetTransitions[selected.index];
    if (current.end !== end || current.destination !== destination)
        throw new Error("target transition receipt: current bounds or destination do not match");
    return selected;
}

function readTargetTransitionUndo(value: unknown): TargetTransitionUndo {
    const malformed = () => new Error("target transition receipt: malformed inverse");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw malformed();
    const receipt = value as Record<string, unknown>;
    const { kind, start, end, destination, previousVersion, previousDestination, previousStart, previousEnd } = receipt;
    const fields = ["kind", "start", "end", "destination"];
    if (kind === "create-target-transition") fields.push("previousVersion");
    else if (kind === "set-target-destination") fields.push("previousDestination");
    else if (kind === "set-target-bounds") fields.push("previousStart", "previousEnd");
    else if (kind !== "delete-target-transition") throw malformed();
    if (Object.keys(receipt).length !== fields.length || !fields.every(field => Object.hasOwn(receipt, field)) ||
        typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start ||
        typeof destination !== "number" || !Number.isFinite(destination)) throw malformed();
    if (kind === "create-target-transition") {
        if (previousVersion !== 1 && previousVersion !== 2) throw malformed();
        return { kind, start, end, destination, previousVersion };
    }
    if (kind === "set-target-bounds") {
        if (typeof previousStart !== "number" || !Number.isSafeInteger(previousStart) || previousStart < 0 ||
            typeof previousEnd !== "number" || !Number.isSafeInteger(previousEnd) || previousEnd <= previousStart)
            throw malformed();
        return { kind, start, end, destination, previousStart, previousEnd };
    }
    if (kind === "delete-target-transition") return { kind, start, end, destination };
    if (typeof previousDestination !== "number" || !Number.isFinite(previousDestination)) throw malformed();
    return { kind, start, end, destination, previousDestination };
}

/** Validate a caller-owned inverse and apply it only when the transition matches or its deleted placement is still free. */
export function undoTargetTransition(source: RideDocument, receipt: unknown): RideDocument {
    const undo = readTargetTransitionUndo(receipt);
    switch (undo.kind) {
        case "create-target-transition": return undoCreateTargetTransition(source, undo);
        case "delete-target-transition": return restoreDeletedTransition(source, undo);
        case "set-target-destination": return undoSetTargetDestination(source, undo);
        case "set-target-bounds": return replaceTransition(matchTransition(source, undo), {
            start: undo.previousStart, end: undo.previousEnd, destination: undo.destination,
        });
    }
}
