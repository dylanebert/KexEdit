import { type SavedRideDocument, isParameter, isTargetBias, isTargetKeys, isTargetSeed, isTargetShape, type Parameter, readEnergy, type RideDocument,
    type RideKey, targetAt, type TargetKey, type TargetSeed, type TargetShape, type TargetTransition, validateRide } from "./document";

type CreateForceDrivenRide = Pick<RideDocument, "initial" | "constants"> & {
    duration: number;
    parameters: Record<Parameter, number>;
};

/** Create a constant force/driven prescription starting at tick zero, without solving it. */
export function createForceDrivenRide({ initial, constants, duration, parameters }: CreateForceDrivenRide): RideDocument {
    const hold = (name: Parameter): RideKey[] => [{ tick: 0, value: parameters[name], ease: "hold" }];
    return validateRide({ version: 1, initial, constants, spans: [{ start: 0, end: duration,
        normal: hold("normal"), lateral: hold("lateral"), roll: hold("roll"), target: hold("target"), accel: hold("accel"),
    }] });
}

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

function snapshotKey(key: RideKey): RideKey {
    if (!key || typeof key !== "object" || Array.isArray(key))
        throw new Error("set-key key: expected a plain data object");
    const prototype = Object.getPrototypeOf(key);
    if (prototype !== Object.prototype && prototype !== null)
        throw new Error("set-key key: expected a plain data object");

    const descriptors = Object.getOwnPropertyDescriptors(key);
    const names = ["tick", "value", "ease"] as const;
    for (const name of Reflect.ownKeys(descriptors)) {
        if (name !== "tick" && name !== "value" && name !== "ease")
            throw new Error(`set-key key.${String(name)}: unknown member`);
    }
    for (const name of names) {
        if (!Object.hasOwn(descriptors, name)) throw new Error(`set-key key.${name}: missing member`);
        const descriptor = descriptors[name];
        if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable)
            throw new Error(`set-key key.${name}: expected an enumerable data property`);
    }
    // changeKey validates the captured values against the ride schema.
    return { tick: descriptors.tick.value, value: descriptors.value.value, ease: descriptors.ease.value } as RideKey;
}

/** Set one plain-data key without mutating the source; return the data needed to undo it. */
export function setKey(source: RideDocument, { span, property, key }: SetKey) {
    const lane = { span, property };
    const authoredKey = snapshotKey(key);
    const document = changeKey(source, lane, authoredKey.tick, authoredKey);
    const previous = source.spans[span][property].find(item => item.tick === authoredKey.tick);
    const undo: SetKeyUndo = { ...lane, tick: authoredKey.tick,
        previous: previous ? { value: previous.value, ease: previous.ease } : null };
    return { document, undo };
}

/** Restore the addressed key (or remove the insertion), preserving unrelated edits. */
export function undoSetKey(source: RideDocument, undo: SetKeyUndo): RideDocument {
    return changeKey(source, undo, undo.tick, undo.previous && { ...undo.previous, tick: undo.tick });
}

type KeyValue = Omit<RideKey, "tick">;

/** Set a saved key and record the original span bounds and the authored post-edit key. */
export function setSavedKey(source: RideDocument, command: SetKey) {
    const { document, undo } = setKey(source, command);
    const { start, end } = document.spans[undo.span];
    const { value, ease } = document.spans[undo.span][undo.property].find(key => key.tick === undo.tick)!;
    return { document, undo: { kind: "set-key", ...undo, start, end, value, ease } };
}

function exactFields(value: unknown, fields: string[]): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
        Reflect.ownKeys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function isPlainData(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object") return false;
    const prototype = Object.getPrototypeOf(value);
    return (prototype === Object.prototype || prototype === null) &&
        Reflect.ownKeys(value).every(key => {
            const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
            return typeof key === "string" && descriptor.enumerable && Object.hasOwn(descriptor, "value");
        });
}

function savedScalar(parameters: object, parameter: string): number | undefined {
    return Object.getOwnPropertyDescriptor(parameters, parameter)?.value;
}

/** Replace one scalar named by the selected saved v4 span; record its inverse without solving. */
export function setSavedSpanParameter(source: SavedRideDocument, span: number, parameter: string, value: number) {
    if (source.version !== 4) throw new Error("span set: expected a version 4 ride");
    const selected = Number.isSafeInteger(span) && span >= 0 ? source.spans[span] : undefined;
    if (!selected) throw new Error("span set span: expected an existing span index");
    const { definition, start, end, parameters } = selected;
    const previous = savedScalar(parameters, parameter);
    if (previous === undefined) throw new Error(`span set parameter: ${parameter} is not saved by ${definition}`);
    if (!Number.isFinite(value)) throw new Error("span set value: expected a finite number");
    const spans = source.spans.slice();
    spans[span] = { ...selected, parameters: { ...parameters, [parameter]: value } } as typeof selected;
    return { document: { ...source, spans }, undo: { kind: "set-span-parameter", version: 4, definition,
        span, start, end, parameter, value, previous } };
}

/** Restore only the recorded scalar if the saved address and post-edit value still match. */
export function undoSavedSpanParameter(source: SavedRideDocument, receipt: unknown): SavedRideDocument {
    const malformed = () => new Error("span receipt: malformed inverse");
    if (!exactFields(receipt, ["kind", "version", "definition", "span", "start", "end", "parameter", "value", "previous"]) ||
        !isPlainData(receipt)) throw malformed();
    const { kind, version, definition, span, start, end, parameter, value, previous } = receipt;
    if (kind !== "set-span-parameter" || version !== 4 || (definition !== "forces" && definition !== "geometry") ||
        typeof span !== "number" || !Number.isSafeInteger(span) || span < 0 ||
        typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start || typeof parameter !== "string" ||
        !Number.isFinite(value) || typeof previous !== "number" || !Number.isFinite(previous)) throw malformed();
    if (source.version !== version) throw new Error("span receipt: expected a version 4 ride");
    const selected = source.spans[span];
    if (!selected || selected.definition !== definition || selected.start !== start || selected.end !== end ||
        savedScalar(selected.parameters, parameter) !== value)
        throw new Error("span receipt: current span index, definition, bounds or parameter value do not match");
    return setSavedSpanParameter(source, span, parameter, previous).document;
}

const rateParameter = {
    pitch: "pitchRadPerSecond",
    yaw: "yawRadPerSecond",
    roll: "rollRadPerSecond",
} as const;

function isRateComponent(value: unknown): value is keyof typeof rateParameter {
    return typeof value === "string" && Object.hasOwn(rateParameter, value);
}

/** Replace one constant rate in the existing saved span; record its inverse. */
export function setSavedRate(source: SavedRideDocument, span: number, component: string, value: number) {
    if (source.version !== 3) throw new Error("rates set: expected a version 3 body-rates document");
    if (span !== 0) throw new Error("rates set span: expected an existing span index");
    if (!isRateComponent(component)) throw new Error("rate component: expected pitch, yaw or roll");
    if (!Number.isFinite(value)) throw new Error("rate: expected a finite number");
    const { definition, start, end, parameters } = source.span;
    const parameter = rateParameter[component];
    const document = { ...source, span: { ...source.span, parameters: { ...parameters, [parameter]: value } } };
    return { document, undo: { kind: "set-rate", version: 3, definition, span, start, end,
        component, value, previous: parameters[parameter] } };
}

/** Restore only the recorded component if the saved span and its post-edit value still match. */
export function undoSavedRate(source: SavedRideDocument, receipt: unknown): SavedRideDocument {
    const malformed = () => new Error("rate receipt: malformed inverse");
    if (!exactFields(receipt, ["kind", "version", "definition", "span", "start", "end", "component", "value", "previous"]))
        throw malformed();
    if (!isPlainData(receipt)) throw malformed();
    const { kind, version, definition, span, start, end, component, value, previous } = receipt;
    if (kind !== "set-rate" || version !== 3 || definition !== "body-rates" || span !== 0 || start !== 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start || !isRateComponent(component) ||
        !Number.isFinite(value) || typeof previous !== "number" || !Number.isFinite(previous))
        throw malformed();
    if (source.version !== version) throw new Error("rate receipt: expected a version 3 body-rates document");
    const selected = source.span;
    if (selected.definition !== definition || selected.start !== start || selected.end !== end ||
        selected.parameters[rateParameter[component]] !== value)
        throw new Error("rate receipt: current span definition, bounds or component value do not match");
    return setSavedRate(source, span, component, previous).document;
}

function authoredEnergy(value: unknown) {
    if (!isPlainData(value)) throw new Error("energy: expected a plain data object");
    return readEnergy(value);
}

/** Replace the entire saved v3 energy prescription from tick zero, without solving. */
export function replaceSavedEnergy(source: SavedRideDocument, prescription: unknown) {
    if (source.version !== 3) throw new Error("energy replace: expected a version 3 body-rates document");
    const { definition, start, end } = source.span;
    const energy = authoredEnergy(prescription);
    return { document: { ...source, energy }, undo: { kind: "replace-energy", version: 3, definition, start, end,
        before: { ...source.energy }, after: { ...energy } } };
}

/** Restore energy alone if the saved span and complete post-edit prescription still match. */
export function undoSavedEnergy(source: SavedRideDocument, receipt: unknown): SavedRideDocument {
    const malformed = () => new Error("energy receipt: malformed inverse");
    if (!exactFields(receipt, ["kind", "version", "definition", "start", "end", "before", "after"]) || !isPlainData(receipt))
        throw malformed();
    const { kind, version, definition, start, end } = receipt;
    if (kind !== "replace-energy" || version !== 3 || definition !== "body-rates" || start !== 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start) throw malformed();
    const { before, after } = (() => {
        try {
            return { before: authoredEnergy(receipt.before), after: authoredEnergy(receipt.after) };
        } catch {
            throw malformed();
        }
    })();
    if (source.version !== version) throw new Error("energy receipt: expected a version 3 body-rates document");
    const { span, energy } = source;
    if (span.definition !== definition || span.start !== start || span.end !== end || energy.kind !== after.kind ||
        (energy.kind === "driven" && after.kind === "driven" && (energy.target !== after.target || energy.accel !== after.accel)))
        throw new Error("energy receipt: current span definition, bounds or energy do not match");
    return { ...source, energy: before };
}

function isKeyValue(value: unknown): value is KeyValue {
    return exactFields(value, ["value", "ease"]) && Number.isFinite(value.value) &&
        (value.ease === "hold" || value.ease === "linear");
}

/** Replay a saved edit receipt only against its matching span and post-edit key. */
export function undoSavedKey(source: RideDocument, receipt: unknown): RideDocument {
    const malformed = () => new Error("key receipt: malformed inverse");
    if (!exactFields(receipt, ["kind", "span", "start", "end", "property", "tick", "value", "ease", "previous"]))
        throw malformed();
    const { kind, span, start, end, property, tick, value, ease, previous } = receipt;
    if (kind !== "set-key" || typeof span !== "number" || !Number.isSafeInteger(span) || span < 0 ||
        typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start ||
        typeof tick !== "number" || !Number.isSafeInteger(tick) || tick < start || tick > end ||
        typeof property !== "string" || !isParameter(property) || !isKeyValue({ value, ease }) ||
        (previous !== null && !isKeyValue(previous)))
        throw malformed();
    const selected = source.spans[span];
    const current = selected?.[property].find(key => key.tick === tick);
    if (selected?.start !== start || selected.end !== end || !current || current.value !== value || current.ease !== ease)
        throw new Error("key receipt: current span bounds, value or ease do not match");
    return undoSetKey(source, { span, property, tick, previous });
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
type SetTargetShapeUndo = TargetTransition & {
    kind: "set-target-shape";
    shape: TargetShape;
    previousShape: Exclude<TargetShape, "custom"> | null;
    previousBias?: number;
};
type SetTargetKeyUndo = TargetTransition & {
    kind: "set-target-key";
    offset: number;
    previousValue: number | null;
};
type TargetTransitionUndo = CreateTargetTransitionUndo | SetTargetDestinationUndo | TargetBoundsUndo |
    DeleteTargetTransitionUndo | SetTargetShapeUndo | SetTargetKeyUndo;

/** Create a cubic target transition with its destination set once to the incoming prescribed target. */
export function createTargetTransition(source: RideDocument, { start, end }: CreateTargetTransition) {
    const targetTransitions = source.version === 2 ? source.targetTransitions.slice() : [];
    const transition: TargetTransition = { start, end, destination: targetAt(source, start), shape: "cubic" };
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
    if (undo.previousVersion === 1 && targetTransitions.length === 0 && !document.rollTransitions?.length) {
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
    const undo: SetTargetDestinationUndo = { kind: "set-target-destination", ...targetTransitions[index],
        previousDestination: previous.destination };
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

/** Read the saved transition and prescribed target from start through end, defaulting to start. */
export function inspectTargetTransition(source: RideDocument, start: number, tick = start) {
    const { document, index } = selectTransition(source, start);
    const transition = document.targetTransitions[index];
    if (!Number.isSafeInteger(tick) || tick < transition.start || tick > transition.end) {
        throw new Error(`target inspection tick: expected an integer in [${transition.start}, ${transition.end}]`);
    }
    return { transition, tick, targetMps: targetAt(document, tick) };
}

function presetSeed(shape: TargetShape | null, bias = 0): TargetSeed {
    return shape === "cubic" ? [0, 0, (1 + bias) / 2, 1, 1] : [0, 0.25, 0.5, 0.75, 1];
}

/** Set a preset or convert its curve to a normalized custom seed. */
export function setTargetShape(source: RideDocument,
    { start, shape, bias }: { start: number; shape: TargetShape; bias?: number }) {
    const selected = selectTransition(source, start);
    const { end, destination, shape: previousShape, bias: previousBias } =
        selected.document.targetTransitions[selected.index];
    if (previousShape === "custom") throw new Error("target shape: cannot replace a custom curve");
    const transition = { start, end, destination, shape, ...(bias !== undefined ? { bias } : {}),
        ...(shape === "custom" ? { seed: presetSeed(previousShape ?? null, previousBias) } : {}) };
    const document = replaceTransition(selected, transition);
    const undo: SetTargetShapeUndo = { kind: "set-target-shape", start, end, destination, shape,
        ...(transition.seed ? { seed: transition.seed } : {}), ...(bias ? { bias } : {}),
        previousShape: previousShape ?? null,
        ...(previousBias ? { previousBias } : {}) };
    return { document, undo };
}

function changeTargetKey(transition: TargetTransition, offset: number, value: number | null) {
    const keys = (transition.keys ?? []).filter(key => key.offset !== offset);
    if (value !== null) keys.push({ offset, value });
    keys.sort((a, b) => a.offset - b.offset);
    const { keys: _, ...rest } = transition;
    return keys.length ? { ...rest, keys } : rest;
}

/** Set one absolute target at a strictly interior tick of a custom transition. */
export function setTargetKey(source: RideDocument, { start, tick, value }: { start: number; tick: number; value: number }) {
    const selected = selectTransition(source, start);
    const previous = selected.document.targetTransitions[selected.index];
    if (previous.shape !== "custom") throw new Error("target key: requires custom shape");
    if (!Number.isSafeInteger(tick) || tick <= start || tick >= previous.end)
        throw new Error("target key tick: expected an integer strictly inside the transition");
    if (!Number.isFinite(value)) throw new Error("target key value: expected a finite number");
    const offset = tick - start;
    const transition = changeTargetKey(previous, offset, value);
    const undo: SetTargetKeyUndo = { kind: "set-target-key", ...transition, offset,
        previousValue: previous.keys?.find(key => key.offset === offset)?.value ?? null };
    return { document: replaceTransition(selected, transition), undo };
}

function retimeTarget(previous: TargetTransition, start: number, end: number): TargetTransition {
    const transition = { ...previous, start, end };
    if (!previous.keys) return transition;
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end < 0)
        throw new Error("target bounds: expected nonnegative safe integer ticks");
    if (end <= start) throw new Error("target bounds: expected end after start");
    const oldDuration = previous.end - previous.start;
    const duration = end - start;
    if (duration === oldDuration) return transition;
    // Even safe tick counts can produce an inexact Number product or quotient.
    const divisor = BigInt(oldDuration);
    const scale = BigInt(duration);
    return { ...transition, keys: previous.keys.map(({ offset, value }) => {
        const product = BigInt(offset) * scale;
        if (product % divisor !== 0n) throw new Error("target bounds: pin would not land on an integer tick");
        return { offset: Number(product / divisor), value };
    }) };
}

function setTargetBounds(selected: ReturnType<typeof selectTransition>, start: number, end: number) {
    const previous = selected.document.targetTransitions[selected.index];
    const transition = retimeTarget(previous, start, end);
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

/** Set one edge tick; preserve the opposite edge and scale pin offsets exactly or reject the edit. */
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

function restoreDeletedTransition(source: RideDocument, { kind: _, ...transition }: DeleteTargetTransitionUndo) {
    if (source.version !== 2) throw new Error("target transition receipt: deletion undo requires a v2 ride");
    const targetTransitions = [...source.targetTransitions, transition];
    targetTransitions.sort((a, b) => a.start - b.start);
    return validateRide({ ...source, targetTransitions });
}

function sameSeed(a?: TargetSeed, b?: TargetSeed) {
    return a === b || (a !== undefined && b !== undefined && a.every((n, i) => n === b[i]));
}

function sameTargetKeys(a?: TargetKey[], b?: TargetKey[]) {
    return a === b || (a !== undefined && b !== undefined && a.length === b.length &&
        a.every(({ offset, value }, i) => offset === b[i].offset && value === b[i].value));
}

function matchTransition(source: RideDocument, { start, end, destination, shape, bias, seed, keys }: TargetTransition) {
    const selected = selectTransition(source, start);
    const current = selected.document.targetTransitions[selected.index];
    if (current.end !== end || current.destination !== destination || current.shape !== shape ||
        current.bias !== bias || !sameSeed(current.seed, seed) || !sameTargetKeys(current.keys, keys))
        throw new Error("target transition receipt: current bounds, destination or curve do not match");
    return selected;
}

function readTargetTransitionUndo(value: unknown): TargetTransitionUndo {
    const malformed = () => new Error("target transition receipt: malformed inverse");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw malformed();
    const receipt = value as Record<string, unknown>;
    const { kind, start, end, destination, shape, bias, seed, previousShape, previousBias, previousVersion, previousDestination,
        previousStart, previousEnd, keys, offset, previousValue } = receipt;
    const fields = ["kind", "start", "end", "destination"];
    if (Object.hasOwn(receipt, "shape")) {
        if (!isTargetShape(shape)) throw malformed();
        fields.push("shape");
    }
    if (Object.hasOwn(receipt, "bias")) {
        if (shape !== "cubic" || !isTargetBias(bias)) throw malformed();
        fields.push("bias");
    }
    if (shape === "custom") {
        if (!isTargetSeed(seed)) throw malformed();
        fields.push("seed");
    }
    if (Object.hasOwn(receipt, "keys")) {
        if (shape !== "custom" || kind === "create-target-transition" || kind === "set-target-shape") throw malformed();
        fields.push("keys");
    }
    if (kind === "set-target-key") fields.push("offset", "previousValue");
    else if (kind === "create-target-transition") fields.push("previousVersion");
    else if (kind === "set-target-destination") fields.push("previousDestination");
    else if (kind === "set-target-bounds") fields.push("previousStart", "previousEnd");
    else if (kind === "set-target-shape") {
        fields.push("previousShape");
        if (Object.hasOwn(receipt, "previousBias")) {
            if (previousShape !== "cubic" || !isTargetBias(previousBias)) throw malformed();
            fields.push("previousBias");
        }
    }
    else if (kind !== "delete-target-transition") throw malformed();
    if (Object.keys(receipt).length !== fields.length || !fields.every(field => Object.hasOwn(receipt, field)) ||
        typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
        typeof end !== "number" || !Number.isSafeInteger(end) || end <= start ||
        typeof destination !== "number" || !Number.isFinite(destination)) throw malformed();
    const pins = isTargetKeys(keys, end - start) ? keys : undefined;
    if (Object.hasOwn(receipt, "keys") && !pins) throw malformed();
    const transition = { start, end, destination, ...(isTargetShape(shape) ? { shape } : {}),
        ...(isTargetBias(bias) && bias !== 0 ? { bias } : {}), ...(isTargetSeed(seed) ? { seed } : {}),
        ...(pins ? { keys: pins } : {}) };
    if (kind === "set-target-key") {
        if (typeof offset !== "number" || !pins?.some(key => key.offset === offset) ||
            (previousValue !== null && (typeof previousValue !== "number" || !Number.isFinite(previousValue))))
            throw malformed();
        return { kind, ...transition, offset, previousValue };
    }
    if (kind === "set-target-shape") {
        if (!isTargetShape(shape) || (previousShape !== null && previousShape !== "linear" && previousShape !== "cubic"))
            throw malformed();
        if (shape === "custom" && !sameSeed(transition.seed,
            presetSeed(previousShape, isTargetBias(previousBias) ? previousBias : 0))) throw malformed();
        return { kind, ...transition, shape, previousShape,
            ...(isTargetBias(previousBias) && previousBias !== 0 ? { previousBias } : {}) };
    }
    if (kind === "create-target-transition") {
        if (previousVersion !== 1 && previousVersion !== 2) throw malformed();
        return { kind, ...transition, previousVersion };
    }
    if (kind === "set-target-bounds") {
        if (typeof previousStart !== "number" || !Number.isSafeInteger(previousStart) || previousStart < 0 ||
            typeof previousEnd !== "number" || !Number.isSafeInteger(previousEnd) || previousEnd <= previousStart)
            throw malformed();
        return { kind, ...transition, previousStart, previousEnd };
    }
    if (kind === "delete-target-transition") return { kind, ...transition };
    if (typeof previousDestination !== "number" || !Number.isFinite(previousDestination)) throw malformed();
    return { kind, ...transition, previousDestination };
}

/** Validate a caller-owned inverse and apply it only when the transition matches or its deleted placement is still free. */
export function undoTargetTransition(source: RideDocument, receipt: unknown): RideDocument {
    const undo = readTargetTransitionUndo(receipt);
    switch (undo.kind) {
        case "create-target-transition": return undoCreateTargetTransition(source, undo);
        case "delete-target-transition": return restoreDeletedTransition(source, undo);
        case "set-target-destination": return undoSetTargetDestination(source, undo);
        case "set-target-key": {
            const selected = matchTransition(source, undo);
            const current = selected.document.targetTransitions[selected.index];
            return replaceTransition(selected, changeTargetKey(current, undo.offset, undo.previousValue));
        }
        case "set-target-bounds": {
            const selected = matchTransition(source, undo);
            const current = selected.document.targetTransitions[selected.index];
            return replaceTransition(selected, retimeTarget(current, undo.previousStart, undo.previousEnd));
        }
        case "set-target-shape": return replaceTransition(matchTransition(source, undo), {
            start: undo.start, end: undo.end, destination: undo.destination,
            ...(undo.previousShape ? { shape: undo.previousShape } : {}),
            ...(undo.previousBias ? { bias: undo.previousBias } : {}),
        });
    }
}
