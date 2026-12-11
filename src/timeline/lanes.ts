import type { LaneDocument } from "../authoring/document";
import { quantities, type ShapedTransition } from "../authoring/shaped-transitions";

export const laneOrder = ["pitch", "yaw", "roll", "speed"] as const satisfies readonly (keyof typeof quantities)[];

export type LaneSpan = {
    kind: "transition" | "hold";
    quantity: ShapedTransition["quantity"] | "energy";
    start: number;
    end: number;
};

/** Project validated v5 authoring onto half-open tick intervals, without sampling the solve. */
export function projectLanes({ length, initialLanes, transitions }: LaneDocument): LaneSpan[][] {
    return laneOrder.map(lane => {
        const seed = initialLanes[lane];
        if (!seed) {
            // Ride-wide energy prescribes longitudinal motion, not a constant solved speed.
            return lane === "speed" ? [{ kind: "hold", quantity: "energy", start: 0, end: length }] : [];
        }
        const spans: LaneSpan[] = [];
        const { quantity } = seed;
        let tick = 0;
        for (const { start, end } of transitions.filter(span => span.lane === lane).sort((a, b) => a.start - b.start)) {
            if (tick < start) spans.push({ kind: "hold", quantity, start: tick, end: start });
            spans.push({ kind: "transition", quantity, start, end });
            tick = end;
        }
        if (tick < length) spans.push({ kind: "hold", quantity, start: tick, end: length });
        return spans;
    });
}
