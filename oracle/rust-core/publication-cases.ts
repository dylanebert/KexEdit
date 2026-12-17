import type { State } from "../../src/trajectory/integrator";
import type { Intent } from "../../src/trajectory/policies";
import type { RideConstants } from "../../src/trajectory/trajectory";
import { cases as packed } from "./packed-cases";

const constants: RideConstants = { g: 10, heartToCom: 0, mass: 500, friction: 0, drag: 0 };
const initial: State = { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 1, distance: 0 };
const drive = (target: number, omega: readonly [number, number, number] = [0, 0, 0]): Intent => ({
    shape: { kind: "rates", omega }, energy: { kind: "driven", target, accel: 2 },
});

export const publicationCases: readonly {
    id: string; initial: State; rate: number; constants: RideConstants; intents: readonly Intent[];
    error?: "empty-intents" | "evaluation" | "publication";
}[] = [
    ...packed.map(c => ({ ...c, error: c.intents.length === 0 ? "empty-intents" as const
        : c.id.includes("overflow") ? "publication" as const : undefined })),
    { id: "straight", initial, constants, rate: 2, intents: [drive(3), drive(2.5), drive(2.5)] },
    { id: "quarter-roll", initial, constants, rate: 1, intents: [drive(1, [0, 0, Math.PI / 2])] },
    { id: "mixed-rates", initial, constants, rate: 4, intents: [drive(1, [0.25, -0.5, 0.125])] },
    { id: "invalid-rate", initial, constants, rate: -1, intents: [drive(1)], error: "publication" },
    { id: "invalid-rotation", initial: { ...initial, rotation: [0, 0, 0, 0.5] }, constants, rate: 1,
        intents: [drive(1)], error: "publication" },
    { id: "geometry-evaluation", initial, constants, rate: 1, error: "evaluation", intents: [drive(1), {
        shape: { kind: "geometry", radiansPerMeter: [0, 0, 0] }, energy: { kind: "free" },
    }] },
];
