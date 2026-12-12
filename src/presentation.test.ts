import { expect, test } from "bun:test";
import { POSE_FLOATS, POSE_LANES, rotate, sampleCurve, type Curve, type Vec3 } from "./path/path";
import { pathOffsetPose } from "./path/placement";
import { carStations, carWireframe, DEFAULT_TRAIN_DISPLAY } from "./presentation";

function close(actual: Vec3, expected: Vec3) {
    actual.forEach((value, axis) => expect(value).toBeCloseTo(expected[axis], 5));
}

const straight = sampleCurve({ length: 2.25, position: s => [0, 0, -s],
    forward: () => [0, 0, -1], up: () => [0, 1, 0] }, 0.5);

test("default wireframes use four centered stations at fixed pitch and twelve edges each", () => {
    const stations = carStations(DEFAULT_TRAIN_DISPLAY);
    expect(stations).toHaveLength(4);
    for (const [i, station] of stations.entries()) {
        expect(station).toBeCloseTo((1.5 - i) * 2.45, 10);
        const car = DEFAULT_TRAIN_DISPLAY.cars[i];
        expect(carWireframe(car).segments.count).toBe(12);
        // Placement is invariant in distance even when the reference travels at launch speed.
        for (const reference of [0, 0.08, 1.5, 2.25]) {
            const pose = pathOffsetPose(straight, reference + station, car.wheelbase, car.offset);
            close(pose.position, [0, -0.5, -(reference + station)]);
        }
    }
    const [long, short] = [{ ...DEFAULT_TRAIN_DISPLAY.cars[0], length: 4 }, DEFAULT_TRAIN_DISPLAY.cars[1]];
    const [nose, tail] = carStations({ cars: [long, short], gap: 0.25 });
    expect(nose + long.length / 2).toBeCloseTo(-(tail - short.length / 2), 10);
    expect(nose - long.length / 2 - (tail + short.length / 2)).toBeCloseTo(0.25, 10);
});

const radius = 5;
const circle: Curve = { length: 5, position: s => [radius * (1 - Math.cos(s / radius)), 0, -radius * Math.sin(s / radius)],
    forward: s => [Math.sin(s / radius), 0, -Math.cos(s / radius)], up: () => [0, 1, 0] };

test("bend pose blends axle positions and the shortest rotation, then applies local offset", () => {
    const path = sampleCurve(circle, 0.25);
    // Antipodal quaternion at the front axle is the same frame, not a long-arc turn.
    const alternate = { ...path, poses: path.poses.slice() };
    const axle = 14 * POSE_FLOATS + POSE_LANES.rotation;
    for (let i = axle; i < axle + 4; i++) alternate.poses[i] *= -1;
    const pose = pathOffsetPose(alternate, 2.5, 2, [0.3, -0.5, -0.2]);
    const cos = Math.cos(0.5), sin = Math.sin(0.5), chordRadius = radius * Math.cos(0.2);
    close(pose.position, [radius - chordRadius * cos + 0.3 * cos + 0.2 * sin,
        -0.5, -chordRadius * sin + 0.3 * sin - 0.2 * cos]);
    close(rotate(pose.rotation, [0, 0, -1]), [sin, 0, -cos]);
});

test("endpoint projection uses each tangent and preserves its frame without extending the path", () => {
    const path = sampleCurve(circle, 0.3);
    close(pathOffsetPose(path, -2, 1, [0, 0, 0]).position, [0, 0, 2]);
    const pose = pathOffsetPose(path, 7, 1, [0, 0, 0]);
    const tip = circle.position(5), tangent = circle.forward(5);
    close(pose.position, [tip[0] + 2 * tangent[0], 0, tip[2] + 2 * tangent[2]]);
    close(rotate(pose.rotation, [0, 0, -1]), tangent);
    expect(path.header.length).toBe(5);

    const reverse = sampleCurve({ length: 2, position: s => [0, 0, s],
        forward: () => [0, 0, -1], up: () => [0, 1, 0] }, 0.5);
    const backing = pathOffsetPose(reverse, 3, 1, [0, 0, 0], [-1, -1]);
    close(backing.position, [0, 0, 3]);
    close(rotate(backing.rotation, [0, 0, -1]), [0, 0, -1]);
    // A terminal reversal can face the same way with travel opposing the last sampled chord.
    close(pathOffsetPose(reverse, 3, 1, [0, 0, 0], [-1, 1]).position, [0, 0, 1]);
});
