import type { SampledDocument } from "../authoring/document";

// Constant body spin about (0, 2, -3) and v(t) = 4 + 20t, t in seconds.
// Rodrigues' formula gives the gravity projection independently of quaternion integration.
export const bendDistance = (t: number) => 4 * t + 10 * t * t;
export const bendSpeed = (t: number) => 4 + 20 * t;
export function bendObservation(now: number, station: number) {
    const speedMps = bendSpeed(now);
    const scaledRate = speedMps / bendSpeed(station);
    const angle = Math.sqrt(13) * station;
    return {
        normal: (4 + 9 * Math.cos(angle)) / 13,
        lateral: -3 / Math.sqrt(13) * Math.sin(angle) - (2 * scaledRate * speedMps) / 10,
        rollRadPerSecond: 3 * scaledRate,
        speedMps,
    };
}

export const bendDocument: SampledDocument = {
    version: 6, length: 50,
    constants: { g: 10, heartToCom: 0, friction: 0, drag: 0, mass: 1 },
    initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 4 },
    lanes: {
        pitch: [{ start: 0, end: 50, quantity: "pitchRadPerSecond", values: Array(50).fill(0) }],
        yaw: [{ start: 0, end: 50, quantity: "yawRadPerSecond", values: Array(50).fill(2) }],
        roll: [{ start: 0, end: 50, quantity: "rollRadPerSecond", values: Array(50).fill(3) }],
        speed: [{ start: 0, end: 50, quantity: "speedMps", values: Array(50).fill(14), accelerationLimit: 20 }],
    },
};
