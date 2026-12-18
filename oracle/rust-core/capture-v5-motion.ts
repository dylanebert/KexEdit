// From the repository root: bun oracle/rust-core/capture-v5-motion.ts /path/to/pin
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const pin = resolve(process.argv[2]!);
const moduleAt = (name: string) => pathToFileURL(resolve(pin, "src/authoring", name)).href;
const { openSavedRide, readPrescriptions, solveRide } = await import(moduleAt("document.ts"));
const { applyOps } = await import(moduleAt("ops.ts"));
const raw = await Bun.file(resolve(pin, "src/authoring/first-drop.kex")).text();
const straight = {
    kex: 1, version: 5, length: 8,
    initial: { position: [1, 2, 3], rotation: [0, 1, 0, 0], speed: 6 },
    constants: { g: 8, heartToCom: -0.5, heartToRail: -1, mass: 700, friction: 0.03, drag: 0.02 },
    initialLanes: {
        pitch: { quantity: "normalG", value: 1 }, yaw: { quantity: "lateralG", value: 0 },
        roll: { quantity: "rollRadPerSecond", value: 0 },
    },
    transitions: [], energy: { kind: "driven", target: 7, accel: 2 },
};
const refused = JSON.stringify({ ...straight, transitions: [
    { lane: "pitch", quantity: "normalG", start: 2, end: 3, to: -100, shape: { id: "linear", params: null } },
], energy: { kind: "free" } });
// Rail loss is active on a rotating, freely rolling ride, not on the driven straight.
const free = JSON.parse(raw);
Object.assign(free.constants, straight.constants);
const ops = [{ p: ["constants", "heartToRail"], od: -1, oi: -2 }];
for (const [name, text, edit] of [
    ["first-drop", raw, null], ["driven", JSON.stringify(straight), null],
    ["edited", JSON.stringify(free), ops], ["refused", refused, null],
] as const) {
    const opened = openSavedRide(text);
    if (opened.version !== 5) throw Error("expected v5");
    const document = edit ? applyOps(opened, [...edit]).document : opened;
    const { lanes } = readPrescriptions(document);
    const { length, trajectory, refusal, ride } = solveRide(document);
    const path = ride?.path().path;
    console.log(JSON.stringify({ name, text, edit, lanes, length, header: trajectory.header,
        rows: Array.from(trajectory.ticks), refusal: refusal ?? null,
        path: path ? { header: path.header, poses: Array.from(path.poses) } : null }));
}
