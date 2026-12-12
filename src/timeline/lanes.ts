import { type Lane, type PrescriptionLanes, type Region } from "../authoring/prescriptions";

export const laneRows = [
    ["pitch", "Pitch"], ["yaw", "Yaw"], ["roll", "Roll"], ["speed", "Speed"],
] as const satisfies readonly (readonly [Lane, string])[];

type CurvePoint = { tick: number; y: number };
export type LaneSpan = {
    start: number;
    end: number;
} & ({ kind: "free"; quantity: "free" } | ({ quantity: Exclude<Region["quantity"], "free"> } & (
    { kind: "hold"; y: number } | { kind: "transition" | "sampled"; curve: CurvePoint[] })));

/** Project evaluated prescriptions onto half-open spans, sharing one vertical scale per lane. */
export function projectLanes(lanes: PrescriptionLanes): LaneSpan[][] {
    return laneRows.map(([lane]) => {
        // Quantities in different units cannot share one vertical scale.
        const bounds = new Map<Region["quantity"], { min: number; max: number }>();
        for (const region of lanes[lane]) {
            if (region.quantity === "free") continue;
            const range = bounds.get(region.quantity) ?? { min: Infinity, max: -Infinity };
            for (const value of "value" in region ? [region.value] : region.values) {
                range.min = Math.min(range.min, value);
                range.max = Math.max(range.max, value);
            }
            bounds.set(region.quantity, range);
        }
        return lanes[lane].map((region): LaneSpan => {
            const { start, end, quantity } = region;
            if (quantity === "free") return { kind: "free", start, end, quantity };
            const { min, max } = bounds.get(quantity)!;
            // Halve before subtraction if finite endpoints span more than Number.MAX_VALUE.
            const scale = Number.isFinite(max - min) ? 1 : 0.5;
            const y = (value: number) => min === max ? 0.5 :
                (max * scale - value * scale) / (max * scale - min * scale);
            if ("value" in region) return { kind: "hold", start, end, quantity, y: y(region.value) };
            return { kind: region.transition ? "transition" : "sampled", start, end, quantity,
                curve: region.values.map((value, i) => ({ tick: start + i + 0.5, y: y(value) })) };
        });
    });
}

/** Draw the tick-center polyline and fill below it, carrying the outer samples to the span edges. */
export function curvePreview({ start, end, curve }: Extract<LaneSpan, { curve: CurvePoint[] }>) {
    const points = `${start},${curve[0]!.y} ${curve.map(({ tick, y }) => `${tick},${y}`).join(" ")} ${end},${curve.at(-1)!.y}`;
    return { points, area: `M${start},1 L${points} ${end},1 Z` };
}
