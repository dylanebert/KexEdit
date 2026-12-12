import type { BodyRateDocument, SampledDocument } from "../authoring/document";
import type { Intent } from "../trajectory/policies";
import { RIDE_CONSTANTS, RIDE_START } from "../trajectory/ride.fixture";

const { position, rotation, speed: initialSpeed } = RIDE_START;

export function straightRates(length: number): BodyRateDocument {
    return { version: 3, initial: { position, rotation, speed: 2 }, constants: RIDE_CONSTANTS,
        span: { definition: "body-rates", start: 0, end: length,
            parameters: { pitchRadPerSecond: 0, yawRadPerSecond: 0, rollRadPerSecond: 0 } },
        energy: { kind: "driven", target: 2, accel: 1 } };
}

/** Express the raw 100 Hz policy fixtures as saved inputs for entity tests. */
export function sampledFixture(intents: readonly Intent[]): SampledDocument {
    const pitch: SampledDocument["lanes"]["pitch"][number][] = [];
    const yaw: SampledDocument["lanes"]["yaw"][number][] = [];
    const roll: SampledDocument["lanes"]["roll"][number][] = [];
    const speed: SampledDocument["lanes"]["speed"][number][] = [];
    for (let start = 0; start < intents.length;) {
        const intent = intents[start];
        const { shape, energy } = intent;
        let end = start + 1;
        while (intents[end] === intent) end++;
        const samples = (value: number) => Array<number>(end - start).fill(value);
        const bounds = { start, end };
        if (shape.kind === "geometry") throw new Error("unexpected geometry fixture");
        pitch.push(shape.kind === "forces" ? { ...bounds, quantity: "normalG", values: samples(shape.normal) }
            : { ...bounds, quantity: "pitchRadPerSecond", values: samples(shape.omega[0]) });
        yaw.push(shape.kind === "forces" ? { ...bounds, quantity: "lateralG", values: samples(shape.lateral) }
            : { ...bounds, quantity: "yawRadPerSecond", values: samples(shape.omega[1]) });
        roll.push({ ...bounds, quantity: "rollRadPerSecond", values: samples(shape.kind === "forces" ? shape.roll : shape.omega[2]) });
        speed.push(energy.kind === "free" ? { ...bounds, quantity: "free" }
            : { ...bounds, quantity: "speedMps", values: samples(energy.target), accelerationLimit: energy.accel });
        start = end;
    }
    return { version: 6, length: intents.length, initial: { position, rotation, speed: initialSpeed },
        constants: RIDE_CONSTANTS, lanes: { pitch, yaw, roll, speed } };
}
