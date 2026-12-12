import { expect, test } from "bun:test";
import { projectObservations } from "./observations";

test("an injected quantity keeps its fixed scale and missing ticks split the trace", () => {
    const values = [2, 4, null, 6, 8, null, 10, 12];
    const lane = { quantity: "pitchRadPerMeter", valueAt: (tick: number) => values[tick] ?? null } as const;
    const [trace] = projectObservations({ pitch: lane, yaw: lane, roll: lane, speed: lane }, 6,
        { pitchRadPerMeter: { min: 0, max: 8 } });
    expect(trace).toEqual({ quantity: "pitchRadPerMeter", path: "M0,0.75L1,0.5M3,0.25L4,0M6,-0.25L6,-0.25" });
});
