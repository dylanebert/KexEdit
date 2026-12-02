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
type TargetTransitionUndo = CreateTargetTransitionUndo | SetTargetDestinationUndo;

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
    const { kind, start, end, destination, previousVersion, previousDestination } = receipt;
    const fields = ["kind", "start", "end", "destination"];
    if (kind === "create-target-transition") fields.push("previousVersion");
    else if (kind === "set-target-destination") fields.push("previousDestination");
    else throw malformed();
    if (Object.keys(receipt).length !== fields.length || !fields.every(field => Object.hasOwn(receipt, field)) ||
        typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start ||
        typeof destination !== "number" || !Number.isFinite(destination)) throw malformed();
    if (kind === "create-target-transition") {
        if (previousVersion !== 1 && previousVersion !== 2) throw malformed();
        return { kind, start, end, destination, previousVersion };
    }
    if (typeof previousDestination !== "number" || !Number.isFinite(previousDestination)) throw malformed();
    return { kind, start, end, destination, previousDestination };
}

/** Validate a caller-owned inverse and apply it only to a matching transition. */
export function undoTargetTransition(source: RideDocument, receipt: unknown): RideDocument {
    const undo = readTargetTransitionUndo(receipt);
    return undo.kind === "create-target-transition" ? undoCreateTargetTransition(source, undo) :
        undoSetTargetDestination(source, undo);
}
