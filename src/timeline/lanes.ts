import { accelerationLimitAt, type Lane, type PrescriptionLanes, type Region } from "../authoring/prescriptions";

export const laneRows = [
    ["pitch", "Normal"], ["yaw", "Lateral"], ["roll", "Roll"], ["speed", "Velocity"],
] as const satisfies readonly (readonly [Lane, string])[];

type CurvePoint = { tick: number; y: number };
type Range = { min: number; max: number };
type Limit = { curve: CurvePoint[]; label: string };
const emptyRange = () => ({ min: Infinity, max: -Infinity });
function include(range: Range, value: number) {
    range.min = Math.min(range.min, value);
    range.max = Math.max(range.max, value);
}
function ordinate({ min, max }: Range, value: number) {
    const scale = Number.isFinite(max - min) ? 1 : 0.5;
    return min === max ? 0.5 : (max * scale - value * scale) / (max * scale - min * scale);
}
export type LaneSpan = {
    start: number;
    end: number;
} & ({ kind: "free"; quantity: "free" } | ({ quantity: Exclude<Region["quantity"], "free">; limit?: Limit } & (
    { kind: "hold"; y: number } | { kind: "transition" | "sampled"; curve: CurvePoint[] })));

/** Project evaluated prescriptions onto half-open spans, sharing one vertical scale per lane. */
export function projectLanes(lanes: PrescriptionLanes): LaneSpan[][] {
    return laneRows.map(([lane]) => {
        // Quantities in different units cannot share one vertical scale.
        const bounds = new Map<Region["quantity"], Range>();
        const limits = emptyRange();
        for (const region of lanes[lane]) {
            if (region.quantity === "free") continue;
            const range = bounds.get(region.quantity) ?? emptyRange();
            for (const value of "value" in region ? [region.value] : region.values) include(range, value);
            if (region.quantity === "speedMps") {
                const limit = region.accelerationLimit;
                for (const value of typeof limit === "number" ? [limit] : limit) include(limits, value);
            }
            bounds.set(region.quantity, range);
        }
        return lanes[lane].map((region): LaneSpan => {
            const { start, end, quantity } = region;
            if (quantity === "free") return { kind: "free", start, end, quantity };
            const y = (value: number) => ordinate(bounds.get(quantity)!, value);
            const detail = quantity === "speedMps" ? { limit: projectLimit(region, limits) } : {};
            if ("value" in region) return { kind: "hold", start, end, quantity, y: y(region.value), ...detail };
            return { kind: region.transition ? "transition" : "sampled", start, end, quantity, ...detail,
                curve: region.values.map((value, i) => ({ tick: start + i + 0.5, y: y(value) })) };
        });
    });
}

function projectLimit(region: Extract<Region, { quantity: "speedMps" }>, scale: Range): Limit {
    const { start, end, accelerationLimit } = region;
    const range = emptyRange();
    const curve = Array.from({ length: typeof accelerationLimit === "number" ? 1 : end - start }, (_, i) => {
        const value = accelerationLimitAt(region, start + i);
        include(range, value);
        return { tick: start + i + 0.5, y: ordinate(scale, value) };
    });
    const values = range.min === range.max ? `${range.min}` : `${range.min}–${range.max}`;
    return { curve, label: `Acceleration limit: ${values} m/s²` };
}

/** Draw the tick-center polyline and fill below it, carrying the outer samples to the span edges. */
export function curvePreview({ start, end, curve }: { start: number; end: number; curve: CurvePoint[] }) {
    const points = `${start},${curve[0]!.y} ${curve.map(({ tick, y }) => `${tick},${y}`).join(" ")} ${end},${curve.at(-1)!.y}`;
    return { points, area: `M${start},1 L${points} ${end},1 Z` };
}
