import { type Parameter, type RideDocument, validateRide } from "../authoring/document";

/** Build a legacy test fixture with a held force key on its first span. */
export function withHeldKey(source: RideDocument, property: Parameter, tick: number, value: number): RideDocument {
    const [first, ...rest] = source.spans;
    const keys = [...first[property].filter(key => key.tick !== tick), { tick, value, ease: "hold" }];
    return validateRide({ ...source, spans: [{ ...first, [property]: keys.sort((a, b) => a.tick - b.tick) }, ...rest] });
}
