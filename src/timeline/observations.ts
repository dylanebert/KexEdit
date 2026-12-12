import type { Lane } from "../authoring/prescriptions";
import { type MotionObservation, type ReadObservation } from "../trajectory/observe";
import { emptyRange, fixedRange, include, laneRows, ordinate, type DisplayRanges } from "./lanes";

type Quantity = keyof DisplayRanges;
type Selector = Readonly<{ quantity: Quantity; value: (sample: MotionObservation) => number | null }>;
export type LaneSelectors = Readonly<Record<Lane, Selector>>;
export type ObservationSeries = Readonly<Record<Lane, Readonly<{
    quantity: Quantity;
    valueAt: (tick: number) => number | null;
}>>>;

export const defaultLaneSelectors: LaneSelectors = {
    pitch: { quantity: "normalG", value: sample => sample.normal },
    yaw: { quantity: "lateralG", value: sample => sample.lateral },
    roll: { quantity: "rollRadPerSecond", value: sample => sample.rollRadPerSecond },
    speed: { quantity: "speedMps", value: sample => sample.speedMps },
};

/** A read-only series per row, in quantity units at integer ticks; null breaks a trace. */
export function observationSeries(read: ReadObservation, selectors = defaultLaneSelectors): ObservationSeries {
    const series = ({ quantity, value }: Selector) => ({ quantity, valueAt(tick: number) {
        const sample = read(tick);
        return sample === null ? null : value(sample);
    } });
    return { pitch: series(selectors.pitch), yaw: series(selectors.yaw), roll: series(selectors.roll), speed: series(selectors.speed) };
}

export type ObservationTrace = { quantity: Quantity; path: string };

/** Project integer-tick samples on the lane scales. Never bridge missing coverage. */
export function projectObservations(series: ObservationSeries, endTick: number, ranges: DisplayRanges): ObservationTrace[] {
    return laneRows.map(([lane]) => {
        const { quantity, valueAt } = series[lane];
        const fixed = fixedRange(ranges, quantity);
        const bounds = fixed ?? emptyRange();
        const values = Array.from({ length: endTick + 1 }, (_, tick) => {
            const value = valueAt(tick);
            if (value === null || !Number.isFinite(value)) return null;
            if (!fixed) include(bounds, value);
            return value;
        });
        const path: string[] = [];
        for (let tick = 0; tick < values.length; tick++) {
            const value = values[tick];
            if (value == null) continue;
            const point = `${tick},${ordinate(bounds, value)}`;
            if (values[tick - 1] != null) path.push(`L${point}`);
            else if (values[tick + 1] != null) path.push(`M${point}`);
            else path.push(`M${point}L${point}`); // A round cap marks an isolated reading.
        }
        return { quantity, path: path.join("") };
    });
}
