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
export type CreateTargetTransitionUndo = CreateTargetTransition & { previousVersion: RideDocument["version"] };
export type SetTargetDestination = Pick<TargetTransition, "start" | "destination">;
export type SetTargetDestinationUndo = SetTargetDestination;

/** Create a linear target transition with its destination set once to the incoming prescribed target. */
export function createTargetTransition(source: RideDocument, { start, end }: CreateTargetTransition) {
    const targetTransitions = source.version === 2 ? source.targetTransitions.slice() : [];
    targetTransitions.push({ start, end, destination: targetAt(source, start) });
    targetTransitions.sort((a, b) => a.start - b.start);
    const document = validateRide({ ...source, version: 2, targetTransitions });
    const undo: CreateTargetTransitionUndo = { start, end, previousVersion: source.version };
    return { document, undo };
}

/** Remove just the created transition, restoring v1 if it was the only new v2 content. */
export function undoCreateTargetTransition(source: RideDocument, undo: CreateTargetTransitionUndo): RideDocument {
    const { document, index } = selectTransition(source, undo.start);
    if (document.targetTransitions[index].end !== undo.end)
        throw new Error("target transition end: does not match creation");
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
    const undo: SetTargetDestinationUndo = { start, destination: previous.destination };
    return { document: validateRide({ ...document, targetTransitions }), undo };
}

/** Restore just the addressed transition's destination. */
export function undoSetTargetDestination(source: RideDocument, undo: SetTargetDestinationUndo): RideDocument {
    return setTargetDestination(source, undo).document;
}
