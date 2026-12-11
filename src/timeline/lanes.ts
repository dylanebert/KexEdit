import type { LaneDocument } from "../authoring/document";
import type { LaneValues, ShapedTransition } from "../authoring/shaped-transitions";

export const laneRows = [
    ["pitch", "Pitch"], ["yaw", "Yaw"], ["roll", "Roll"], ["speed", "Speed"],
] as const satisfies readonly (readonly [keyof LaneValues, string])[];

type CurvePoint = { tick: number; y: number };
export type LaneSpan = {
    quantity: ShapedTransition["quantity"];
    start: number;
    end: number;
} & ({ kind: "hold"; y: number } | { kind: "transition"; curve: CurvePoint[] });

/** Project evaluated prescriptions onto half-open spans, sharing one vertical scale per lane. */
export function projectLanes({ length, initialLanes, transitions, energy }: LaneDocument, samples: readonly LaneValues[]): LaneSpan[][] {
    return laneRows.map(([lane]) => {
        const seed = initialLanes[lane];
        if (!seed) {
            return lane === "speed" && energy.kind === "driven"
                ? [{ kind: "hold", quantity: "speedMps", start: 0, end: length, y: 0.5 }]
                : [];
        }
        const { quantity } = seed;
        let min = Infinity, max = -Infinity;
        for (const sample of samples) {
            const value = sample[lane]!.value;
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
        // Halve before subtraction if finite endpoints span more than Number.MAX_VALUE.
        const scale = Number.isFinite(max - min) ? 1 : 0.5;
        const y = (tick: number) => min === max ? 0.5 :
            (max * scale - samples[tick]![lane]!.value * scale) / (max * scale - min * scale);
        const spans: LaneSpan[] = [];
        let tick = 0;
        for (const { start, end } of transitions.filter(span => span.lane === lane).sort((a, b) => a.start - b.start)) {
            if (tick < start) spans.push({ kind: "hold", quantity, start: tick, end: start, y: y(tick) });
            const curve = Array.from({ length: end - start }, (_, index) => ({ tick: start + index + 0.5, y: y(start + index) }));
            spans.push({ kind: "transition", quantity, start, end, curve });
            tick = end;
        }
        if (tick < length) spans.push({ kind: "hold", quantity, start: tick, end: length, y: y(tick) });
        return spans;
    });
}

/** Draw the tick-center polyline and fill below it, carrying the outer samples to the span edges. */
export function curvePreview({ start, end, curve }: Extract<LaneSpan, { kind: "transition" }>) {
    const points = `${start},${curve[0]!.y} ${curve.map(({ tick, y }) => `${tick},${y}`).join(" ")} ${end},${curve.at(-1)!.y}`;
    return { points, area: `M${start},1 L${points} ${end},1 Z` };
}
