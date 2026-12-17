import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { observeTrajectory } from "../trajectory/observe";
import { feltForces, tickAt, type Trajectory } from "../trajectory/trajectory";
import { readPrescriptions, type SavedRideDocument, saveKex, solveRide } from "./document";
import { checkJsonMembers } from "./json-members";
import { applyOps, type RideOp } from "./ops";
import { accelerationLimitAt, laneNames, valueAt } from "./prescriptions";
import { builtInShapes } from "./shape-definitions";

const presets = Object.keys(builtInShapes).filter(id => id !== "bezier").join(", ");

export const usage = `usage: bun run kexedit COMMAND
  RIDE accepts .kex and legacy .ride.json files. Only v5 rides are editable.
  apply and undo write .kex JSON in place without renaming the file.
  host RIDE --target SOCKET [--view [--no-open] [--offset METERS]]
    --view prints and opens a private editor URL. --no-open only prints it.
    --offset sets the default for observe on this host.
  get RIDE | get --target SOCKET
    Times are integer ticks of 10 ms; length, start and end are ticks.
    Shapes: bezier takes params [c1, c2], absolute cubic controls in the transition's units;
    ${presets} take params null.
  apply RIDE OPS_JSON | apply --target SOCKET OPS_JSON
    Use --ops-file FILE instead of OPS_JSON to read an op list from a file.
    Apply updates the ride and prints inverse ops.
    OPS_JSON is a nonempty JSON list of json0 ops applied in order to the ride, not the "kex" file revision.
    Each op has a path "p", a list of member names and list indices, and one change:
    "od" and "oi" replace a member, "oi" alone adds an absent member, "od" alone removes one,
    "li" inserts an item at a list index, and "ld" removes one.
    Each "od" or "ld" must equal the value it removes, or the whole edit is refused.
  undo RIDE INVERSE_JSON | undo --target SOCKET
    Use --ops-file FILE instead of INVERSE_JSON. The host undoes its latest edit.
    Undo updates the ride and prints the restored document.
  solve RIDE | solve --target SOCKET
    extremes gives min and max values with ticks for solved height (m), speed (m/s), and felt normal and lateral forces (g).
  capture RIDE --output FILE [--replace] | capture --target SOCKET --output FILE [--replace]
    Write the framed 3D view as a PNG. An existing file is kept unless --replace is passed.
  sample RIDE TICK | sample --target SOCKET TICK
    Print all four lane prescriptions at a tick in [0, length). V5 shapes are sampled at tick centers.
  observe RIDE TICK [--offset METERS] | observe --target SOCKET TICK [--offset METERS]
    Read normal, lateral and longitudinal felt g, roll rate (rad/s), and speed (m/s).
    Offset is signed meters from the reference car (positive ahead), not a time delay.
    Defaults to zero for a file or to the host's offset. Nonzero offsets require forward travel.
    Missing ticks, uncovered stations, and displaced stations at rest return observation: null.
  describe [RIDE | --target SOCKET]
  stop --target SOCKET
`;

export type Result = { stdout: string } | { code: 1 | 2; error: string };
// Bun supports raw JSON numbers; unlike a string placeholder this cannot touch user strings.
const { rawJSON } = JSON as typeof JSON & { rawJSON(text: string): object };
const json = (value: unknown): Result => ({
    stdout: `${JSON.stringify(value, (_, item) => Object.is(item, -0) ? rawJSON("-0") : item)}\n`,
});
export const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export const failure = (error: unknown): Result => ({ code: 1, error: message(error) });
export const mutates = (verb: string) => verb === "apply" || verb === "undo";

function readOps(text: string): RideOp[] {
    const value: unknown = JSON.parse(text);
    checkJsonMembers(text, (_path, name) => { throw new Error(`ops: duplicate JSON member ${JSON.stringify(name)}`); });
    if (!Array.isArray(value) || value.length === 0) throw new Error("ops: expected a nonempty JSON list");
    return value;
}

export function parseOffset(text: string | undefined): number {
    if (!text?.trim() || !Number.isFinite(Number(text))) throw new Error("offset: expected finite meters");
    return Number(text);
}

function evaluate(document: SavedRideDocument) {
    const solved = solveRide(document);
    const { refusal } = solved;
    if (refusal && (!Number.isFinite(refusal.need) || !Number.isFinite(refusal.have))) {
        const quantity = refusal.lane === "forces" ? refusal.quantity : "energy";
        throw new Error(`${quantity}: nonfinite refusal values (need ${refusal.need}, have ${refusal.have})`);
    }
    return solved;
}

function solvedExtremes(trajectory: Trajectory, constants: SavedRideDocument["constants"]) {
    const valuesAt = (tick: number) => {
        const state = tickAt(trajectory, tick);
        const { normal, lateral } = feltForces(state, constants);
        return { height: state.position[1], speed: state.speed, normal, lateral };
    };
    const initial = valuesAt(0);
    const range = (value: number) => ({ min: { value, tick: 0 }, max: { value, tick: 0 } });
    const extremes = {
        height: range(initial.height), speed: range(initial.speed),
        normal: range(initial.normal), lateral: range(initial.lateral),
    };
    const quantities = ["height", "speed", "normal", "lateral"] as const;
    for (let tick = 1; tick <= trajectory.header.endTick; tick++) {
        const values = valuesAt(tick);
        for (const quantity of quantities) {
            const value = values[quantity];
            const bounds = extremes[quantity];
            if (value < bounds.min.value) bounds.min = { value, tick };
            if (value > bounds.max.value) bounds.max = { value, tick };
        }
    }
    return extremes;
}

async function replaceRide(file: string, bytes: string) {
    const { mode } = await stat(file);
    const staging = await mkdtemp(join(dirname(file), ".kexedit-"));
    try {
        const next = join(staging, "ride");
        await writeFile(next, bytes, { mode });
        await rename(next, file);
    } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
}

/** A file call uses a fresh session; a host keeps it across serialized requests. */
export function rideSession(file: string, document: SavedRideDocument, defaultOffset = 0) {
    const history: RideOp[][] = [];
    return async (verb: string, args: string[]): Promise<Result> => {
        try {
            switch (verb) {
                case "describe":
                    if (args.length === 0) return { stdout: usage };
                    break;
                case "get":
                    if (args.length === 0) return { stdout: saveKex(document) };
                    break;
                case "solve":
                    if (args.length === 0) {
                        try {
                            const { length, trajectory, refusal } = evaluate(document);
                            const { endReason, endTick } = trajectory.header;
                            return json({ length, endReason, endTick, endpoint: tickAt(trajectory, endTick),
                                refusal: refusal ?? null, extremes: solvedExtremes(trajectory, document.constants) });
                        } catch (error) {
                            return { code: 2, error: `evaluation error: ${message(error)}` };
                        }
                    }
                    break;
                case "observe": {
                    if (!(args.length === 1 || (args.length === 3 && args[1] === "--offset"))) break;
                    const tick = Number(args[0]);
                    if (!/^[0-9]+$/.test(args[0]) || !Number.isSafeInteger(tick)) {
                        throw new Error("observe tick: expected a nonnegative integer");
                    }
                    const offsetMeters = args.length === 3 ? parseOffset(args[2]) : defaultOffset;
                    let solved: ReturnType<typeof evaluate>;
                    try {
                        solved = evaluate(document);
                    } catch (error) {
                        return { code: 2, error: `evaluation error: ${message(error)}` };
                    }
                    const { trajectory, refusal, length } = solved;
                    const { endReason, endTick } = trajectory.header;
                    const observation = observeTrajectory(trajectory, offsetMeters)(tick);
                    return json({ length, endReason, endTick, refusal: refusal ?? null, tick, offsetMeters, observation });
                }
                case "capture": {
                    const [flag, output, replace] = args;
                    if (flag !== "--output" || !output || output.startsWith("--") ||
                        args.length > 3 || (args.length === 3 && replace !== "--replace")) break;
                    const { captureRide } = await import("./capture");
                    return json(await captureRide(document, file, output, replace === "--replace"));
                }
                case "sample": {
                    if (args.length !== 1) break;
                    const { length, lanes } = readPrescriptions(document);
                    const tick = Number(args[0]);
                    if (!/^[0-9]+$/.test(args[0]) || !Number.isSafeInteger(tick) || tick >= length) {
                        throw new Error(`sample tick: expected an integer in [0, ${length})`);
                    }
                    return json(Object.fromEntries(laneNames.map(lane => {
                        const region = lanes[lane].find(({ start, end }) => start <= tick && tick < end)!;
                        if (region.quantity === "free") return [lane, { quantity: "free" }];
                        const value = valueAt(region, tick);
                        if (region.quantity !== "speedMps") return [lane, { quantity: region.quantity, value }];
                        return [lane, { quantity: region.quantity, value, accelerationLimit: accelerationLimitAt(region, tick) }];
                    })));
                }
                case "apply":
                case "undo": {
                    if (args.length > 1 || (verb === "apply" && args.length !== 1)) break;
                    if (document.version !== 5) throw new Error(`${verb} requires a version 5 ride`);
                    const ops = args.length ? readOps(args[0]) : history.at(-1);
                    if (!ops) throw new Error("undo: no edit in history; file undo requires inverse ops");
                    const next = applyOps(document, ops);
                    const bytes = saveKex(next.document);
                    await replaceRide(file, bytes);
                    document = next.document;
                    if (verb === "apply") {
                        history.push(next.inverse);
                        return json(next.inverse);
                    }
                    history.pop();
                    return { stdout: bytes };
                }
            }
            throw new Error(usage.trimEnd());
        } catch (error) {
            return failure(error);
        }
    };
}
