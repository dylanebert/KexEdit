import { link, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tickAt } from "../trajectory/trajectory";
import { editRollTransition, inspectRollTransition, undoRollTransition } from "./roll-transition";
import { createForceDrivenRide, createTargetTransition, deleteTargetTransition, inspectTargetTransition, moveTargetTransition, replaceSavedEnergy,
    resizeTargetTransition, setSavedKey, setSavedRate, setSavedSpanParameter, setTargetDestination, setTargetKey, setTargetShape,
    undoSavedEnergy, undoSavedKey, undoSavedRate, undoSavedSpanParameter, undoTargetTransition } from "./commands";
import { isParameter, isTargetShape, openEditableSavedRide, openRide, openSavedRide, type SavedRideDocument, saveRide, solveRide } from "./document";
import { isRevision, liveMutation, liveSnapshot } from "./live-client";
import { commitRetime, previewRetime, type RetimeAddress, undoRetime } from "./retime";

function numberArg(text: string, name: string): number {
    const value = Number(text);
    if (!text.trim() || !Number.isFinite(value)) throw new Error(`${name}: expected a finite number`);
    return value;
}

type Result = { stdout: string } | { evaluationError: string };

const createUsage = `  create force driven                     Write a new ride to stdout (no source file)
    --duration-ticks TICKS --position-m X Y Z --rotation-xyzw X Y Z W
    --initial-speed-mps SPEED --gravity-mps2 G --heart-to-com-m OFFSET
    --mass-kg MASS --friction COEFFICIENT --drag-kg-per-m COEFFICIENT
    --normal-g NORMAL --lateral-g LATERAL --roll-rad-per-s RATE
    --target-speed-mps SPEED --accel-limit-mps2 LIMIT
    All options are required. Rotation is a unit quaternion.`;

const rollUsage = `  roll create RIDE START END              Create a cubic transition in roll rate about local forward
  roll set RIDE START RAD/S               Set its absolute destination roll rate
  roll inspect RIDE START [TICK]          Show settings and prescribed roll rate (rad/s)
                                          TICK defaults to START; both endpoints are valid
  roll move RIDE START NEW_START          Move it without changing its duration
  roll resize RIDE START start|end TICK   Move one edge; keep the destination
  roll delete RIDE START                  Remove one transition without shifting others`;

const help = `usage: bun run kexedit COMMAND\n\n${createUsage}\n  retime preview RIDE DELTA SELECTOR...   List proposed moves; use target:START or roll:START\n  retime commit RIDE PLAN [--receipt NEW_FILE]\n                                          Apply the plan if the authored ride still matches\n  solve RIDE                              Evaluate motion through completion or refusal\n  energy replace RIDE free                Coast from tick zero (v3)\n  energy replace RIDE driven M/S M/S²     Drive toward a target speed with an acceleration limit (v3)\n  span set RIDE SPAN PARAMETER VALUE     Set one named force or geometry parameter (v4)\n  rates set RIDE SPAN pitch|yaw|roll RAD/S    Set one local body rate on a v3 span\n  key set RIDE SPAN PROPERTY TICK VALUE hold|linear\n  target create RIDE START END            Create a speed target with cubic ease-in-out\n  target set RIDE START M/S               Change its destination speed\n  target shape RIDE START linear          Use a constant rate of target change\n  target shape RIDE START cubic [BIAS]    Ease in and out; bias ranges from -1 (later) to +1 (earlier)\n  target shape RIDE START custom          Convert to a custom curve without changing its values\n  target key RIDE START TICK M/S          Set the prescribed speed between the two edges of a custom transition\n  target inspect RIDE START [TICK]        Show settings and prescribed speed (m/s) at TICK\n                                          TICK defaults to START; both endpoints are valid\n  target move RIDE START NEW_START        Move it without changing its duration\n  target resize RIDE START start|end TICK Move one edge; keep the destination\n  target delete RIDE START                Remove one transition without shifting others\n${rollUsage}\n  undo RIDE RECEIPT                       Reverse a recorded saved-file edit\n  live serve RIDE --handle NEW_FILE       Serve an in-memory copy on loopback (requires a build)\n  live snapshot HANDLE                    Read the document and its revision\n  live solve HANDLE                       Solve the current revision\n  live key set HANDLE --rev N SPAN PROPERTY TICK VALUE hold|linear\n  live target set HANDLE --rev N START M/S\n  live undo HANDLE --rev N                Undo the last shared edit\n\nKeep the session handle private: it grants read and edit access.\nFor a live edit or undo, use the revision you read. If stale, read the document again.\nTimes are ticks (100/s). Address an existing transition by its start tick. SPAN is a zero-based index.\nKey properties: normal and lateral (g), roll (rad/s), target (m/s), accel (m/s²).\nSaved-file edits write the new ride to stdout. Redirect to a different file, never the input.\nSaved energy, key, rate, span, target, and roll edits accept --receipt NEW_FILE. Undo does not issue a receipt.\n`;

function receiptArg(args: string[], count: number): string | undefined {
    return args.length === count + 2 && args[count] === "--receipt" ? args[count + 1] : undefined;
}

async function savedEdit({ document, undo }: { document: SavedRideDocument; undo: unknown }, receipt?: string): Promise<Result> {
    const stdout = saveRide(document);
    if (receipt) await writeFile(receipt, `${JSON.stringify(undo)}\n`, { flag: "wx" });
    return { stdout };
}

function createRide([shape, energy, ...args]: string[]): Result {
    if (shape !== "force" || energy !== "driven") throw new Error(createUsage);
    const options = new Map<string, number[]>();
    const arities = {
        "--duration-ticks": 1, "--position-m": 3, "--rotation-xyzw": 4, "--initial-speed-mps": 1,
        "--gravity-mps2": 1, "--heart-to-com-m": 1, "--mass-kg": 1, "--friction": 1, "--drag-kg-per-m": 1,
        "--normal-g": 1, "--lateral-g": 1, "--roll-rad-per-s": 1, "--target-speed-mps": 1, "--accel-limit-mps2": 1,
    };
    for (let i = 0; i < args.length;) {
        const option = args[i++];
        if (!Object.hasOwn(arities, option)) throw new Error(`create: unexpected argument ${option}`);
        if (options.has(option)) throw new Error(`create: duplicate option ${option}`);
        const count = arities[option as keyof typeof arities];
        const values = args.slice(i, i + count);
        if (values.length !== count || values.some(value => value.startsWith("--"))) {
            throw new Error(`${option}: expected ${count} numeric operand(s)`);
        }
        if (option === "--duration-ticks") {
            const text = values[0];
            if (!/^[0-9]+$/.test(text)) throw new Error(`${option}: expected a positive safe integer in decimal`);
            const ticks = Number(text);
            if (!Number.isSafeInteger(ticks) || ticks <= 0) {
                throw new Error(`${option}: expected a positive safe integer in decimal`);
            }
            options.set(option, [ticks]);
        } else {
            options.set(option, values.map(value => numberArg(value, option)));
        }
        i += count;
    }
    const read = (option: keyof typeof arities) => {
        const values = options.get(option);
        if (!values) throw new Error(`create: missing option ${option}`);
        return values;
    };
    const scalar = (option: keyof typeof arities) => read(option)[0];
    const [x, y, z] = read("--position-m");
    const [qx, qy, qz, qw] = read("--rotation-xyzw");
    return { stdout: saveRide(createForceDrivenRide({
        duration: scalar("--duration-ticks"),
        initial: { position: [x, y, z], rotation: [qx, qy, qz, qw], speed: scalar("--initial-speed-mps") },
        constants: { g: scalar("--gravity-mps2"), heartToCom: scalar("--heart-to-com-m"), mass: scalar("--mass-kg"),
            friction: scalar("--friction"), drag: scalar("--drag-kg-per-m") },
        parameters: { normal: scalar("--normal-g"), lateral: scalar("--lateral-g"), roll: scalar("--roll-rad-per-s"),
            target: scalar("--target-speed-mps"), accel: scalar("--accel-limit-mps2") },
    })) };
}

function rollTick(text: string, label: string): number {
    const value = Number(text);
    if (!/^[0-9]+$/.test(text) || !Number.isSafeInteger(value))
        throw new Error(`roll ${label}: expected a nonnegative safe integer in decimal`);
    return value;
}

function retimeAddress(text: string): RetimeAddress {
    const match = /^(target|roll):([0-9]+)$/.exec(text);
    const start = Number(match?.[2]);
    if (!match || !Number.isSafeInteger(start)) throw new Error("retime: expected target:START or roll:START in safe integer ticks");
    return { lane: match[1] === "target" ? "target" : "roll", start };
}

async function publishReceipt(path: string, receipt: unknown): Promise<void> {
    const staging = await mkdtemp(join(dirname(path), ".retime-"));
    try {
        const file = join(staging, "receipt.json");
        await writeFile(file, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
        // Publish only the complete receipt, without replacing any existing path.
        await link(file, path);
    } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
}

function receiptKind(value: unknown): unknown {
    return value !== null && typeof value === "object" && "kind" in value ? value.kind : undefined;
}

function checkEditMembers(text: string, label: string): void {
    // JSON.parse has checked the grammar. Walk the original tokens, where repeated names still exist.
    const objects: Set<string>[] = [];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "{") objects.push(new Set());
        else if (text[i] === "}") objects.pop();
        else if (text[i] === '"') {
            const start = i++;
            while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
            let next = i + 1;
            while (next < text.length && " \r\n\t".includes(text[next])) next++;
            if (text[next] !== ":") continue;
            const name: string = JSON.parse(text.slice(start, i + 1));
            const members = objects[objects.length - 1];
            if (members.has(name)) throw new Error(`${label}: duplicate JSON member ${JSON.stringify(name)}`);
            members.add(name);
        }
    }
}

async function readEditJson(path: string, label: "retime plan" | "receipt"): Promise<unknown> {
    const text = await Bun.file(path).text();
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error(`${label}: malformed JSON`);
    }
    checkEditMembers(text, label);
    return value;
}

async function run(argv: string[]): Promise<Result> {
    if (argv.length === 1 && argv[0] === "--help") return { stdout: help };
    if (argv.length === 5 && argv[0] === "live" && argv[1] === "serve" && argv[3] === "--handle") {
        const source = openRide(await Bun.file(argv[2]).text());
        const { serveLiveRide } = await import("./live-host");
        await serveLiveRide(source, argv[4]);
        return { stdout: "" };
    }
    if (argv[0] === "live") return runLive(argv.slice(1));
    const [verb, ...rest] = argv;
    if (verb === "create") return createRide(rest);
    const grouped = verb === "target" || verb === "roll" || verb === "key" || verb === "rates" || verb === "energy" || verb === "span" || verb === "retime";
    const action = grouped ? rest[0] : undefined;
    const [file, ...args] = grouped ? rest.slice(1) : rest;
    if (verb === "retime" && file) {
        if (action === "preview" && args.length >= 2) {
            if (!/^[+-]?[0-9]+$/.test(args[0])) throw new Error("retime: expected a signed decimal tick offset");
            const source = openSavedRide(await Bun.file(file).text());
            return { stdout: `${JSON.stringify(previewRetime(source, Number(args[0]), args.slice(1).map(retimeAddress)), null, 2)}\n` };
        }
        const receipt = receiptArg(args, 1);
        if (action === "commit" && (args.length === 1 || receipt)) {
            const source = openSavedRide(await Bun.file(file).text());
            const { document, undo } = commitRetime(source, await readEditJson(args[0], "retime plan"));
            const stdout = `${JSON.stringify(document, null, 2)}\n`;
            if (receipt) await publishReceipt(receipt, undo);
            return { stdout };
        }
    }
    if (verb === "solve" && file && args.length === 0) {
        const source = openSavedRide(await Bun.file(file).text());
        return solve(source);
    }
    if (verb === "energy" && action === "replace" && file) {
        const [kind, target, limit] = args;
        if (kind === "free" || kind === "driven") {
            const count = kind === "free" ? 1 : 3;
            const receipt = receiptArg(args, count);
            if (args.length === count || receipt) {
                const source = openEditableSavedRide(await Bun.file(file).text());
                const energy = kind === "free" ? { kind } :
                    { kind, target: numberArg(target, "target speed"), accel: numberArg(limit, "acceleration limit") };
                return savedEdit(replaceSavedEnergy(source, energy), receipt);
            }
        }
    }
    if (verb === "rates" && action === "set" && file) {
        const receipt = receiptArg(args, 3);
        if (args.length === 3 || receipt) {
            const [span, component, rate] = args;
            const source = openEditableSavedRide(await Bun.file(file).text());
            return savedEdit(setSavedRate(source, numberArg(span, "span"), component, numberArg(rate, "rate")), receipt);
        }
    }
    if (verb === "span" && action === "set" && file) {
        const receipt = receiptArg(args, 3);
        if (args.length === 3 || receipt) {
            const [span, parameter, value] = args;
            const source = openSavedRide(await Bun.file(file).text());
            return savedEdit(setSavedSpanParameter(source, numberArg(span, "span"), parameter, numberArg(value, "value")), receipt);
        }
    }
    if (verb === "key" && action === "set" && file) {
        const receipt = receiptArg(args, 5);
        if (args.length === 5 || receipt) {
            const command = keyArgs(args);
            const source = openRide(await Bun.file(file).text());
            return savedEdit(setSavedKey(source, command), receipt);
        }
    }
    if ((verb === "target" || verb === "roll") && action === "inspect" && file && (args.length === 1 || args.length === 2)) {
        const source = openRide(await Bun.file(file).text());
        const readTick = verb === "roll" ? rollTick : numberArg;
        const start = readTick(args[0], "start tick");
        const tick = args.length === 2 ? readTick(args[1], verb === "roll" ? "inspection tick" : "tick") : start;
        return json(verb === "roll" ? inspectRollTransition(source, start, tick) : inspectTargetTransition(source, start, tick));
    }
    if ((verb === "target" || verb === "roll") && file &&
        (action === "create" || action === "set" || action === "move" || action === "resize" || action === "delete" ||
            (verb === "target" && (action === "shape" || action === "key")))) {
        const hasBias = action === "shape" && args[2] !== undefined && args[2] !== "--receipt";
        const count = action === "delete" ? 1 : action === "resize" || action === "key" || hasBias ? 3 : 2;
        const receipt = receiptArg(args, count);
        if (args.length === count || receipt) {
            const edge = args[1];
            if (action === "resize" && edge !== "start" && edge !== "end") {
                throw new Error("edge: expected start or end");
            }
            const start = (verb === "roll" ? rollTick : numberArg)(args[0], "start tick");
            const source = openRide(await Bun.file(file).text());
            if (verb === "roll") {
                switch (action) {
                    case "create": return savedEdit(editRollTransition(source, { action, start, end: rollTick(args[1], "end tick") }), receipt);
                    case "set": return savedEdit(editRollTransition(source, { action, start, destination: numberArg(args[1], "roll rate") }), receipt);
                    case "move": return savedEdit(editRollTransition(source, { action, start, newStart: rollTick(args[1], "new start tick") }), receipt);
                    case "resize": return savedEdit(editRollTransition(source, { action, start, edge: edge === "start" ? "start" : "end",
                        tick: rollTick(args[2], "edge tick") }), receipt);
                    case "delete": return savedEdit(editRollTransition(source, { action, start }), receipt);
                }
            }
            const edit = () => {
                switch (action) {
                    case "delete":
                        return deleteTargetTransition(source, { start });
                    case "create":
                        return createTargetTransition(source, { start, end: numberArg(args[1], "end tick") });
                    case "set":
                        return setTargetDestination(source, { start, destination: numberArg(args[1], "destination") });
                    case "key":
                        return setTargetKey(source, { start, tick: numberArg(args[1], "tick"),
                            value: numberArg(args[2], "target speed") });
                    case "shape":
                        if (!isTargetShape(args[1])) throw new Error("shape: expected linear, cubic or custom");
                        return setTargetShape(source, { start, shape: args[1],
                            bias: hasBias ? numberArg(args[2], "bias") : undefined });
                    case "move":
                        return moveTargetTransition(source, { start, newStart: numberArg(args[1], "new start tick") });
                    case "resize":
                        return resizeTargetTransition(source, { start, edge: edge === "start" ? "left" : "right",
                            tick: numberArg(args[2], "edge tick") });
                }
            };
            return savedEdit(edit(), receipt);
        }
    }
    if (verb === "undo" && file && args.length === 1) {
        const source = openSavedRide(await Bun.file(file).text());
        if (source.version === 5) throw new Error("undo: no edit receipts for version 5 rides");
        const receipt = await readEditJson(args[0], "receipt");
        const kind = receiptKind(receipt);
        if (kind === "retime-batch") return { stdout: `${JSON.stringify(undoRetime(source, receipt), null, 2)}\n` };
        if (kind === "set-span-parameter") return { stdout: saveRide(undoSavedSpanParameter(source, receipt)) };
        if (source.version === 4) throw new Error("span receipt: expected a span parameter inverse for a version 4 ride");
        if (kind === "replace-energy") return { stdout: saveRide(undoSavedEnergy(source, receipt)) };
        if (kind === "set-rate") return { stdout: saveRide(undoSavedRate(source, receipt)) };
        if (source.version === 3) throw new Error("ride document version: body-rates documents are not supported here; expected version 1 or 2");
        if (kind === "edit-roll-transition") return { stdout: saveRide(undoRollTransition(source, receipt)) };
        return { stdout: saveRide(kind === "set-key" ? undoSavedKey(source, receipt) : undoTargetTransition(source, receipt)) };
    }
    throw new Error(help);
}

function keyArgs([span, property, tick, value, ease]: string[]) {
    if (!isParameter(property)) throw new Error("property: expected normal, lateral, roll, target or accel");
    if (ease !== "hold" && ease !== "linear") throw new Error("ease: expected hold or linear");
    return { span: numberArg(span, "span"), property,
        key: { tick: numberArg(tick, "tick"), value: numberArg(value, "value"), ease } } as const;
}

function json(value: object): Result {
    return { stdout: `${JSON.stringify(value)}\n` };
}

function solve(source: SavedRideDocument, revision?: number): Result {
    try {
        const { length, trajectory, refusal } = solveRide(source);
        if (refusal && (!Number.isFinite(refusal.need) || !Number.isFinite(refusal.have))) {
            const quantity = refusal.lane === "forces" ? refusal.quantity : "energy";
            throw new Error(`${quantity}: nonfinite refusal values (need ${refusal.need}, have ${refusal.have})`);
        }
        const { endReason, endTick } = trajectory.header;
        return json({ revision, length, endReason, endTick, endpoint: tickAt(trajectory, endTick), refusal: refusal ?? null });
    } catch (error) {
        const message = errorMessage(error);
        return { evaluationError: revision === undefined ? message : `revision ${revision}: ${message}` };
    }
}

async function runLive([verb, ...rest]: string[]): Promise<Result> {
    const grouped = verb === "key" || verb === "target";
    const action = grouped ? rest.shift() : undefined;
    const [handle, flag, rev, ...args] = rest;
    if (handle && rest.length === 1 && (verb === "snapshot" || verb === "solve")) {
        const snapshot = await liveSnapshot(handle);
        return verb === "snapshot" ? json(snapshot) : solve(snapshot.document, snapshot.revision);
    }
    if (handle && flag === "--rev" && rev !== undefined) {
        const revision = Number(rev);
        if (!/^[0-9]+$/.test(rev) || !isRevision(revision)) {
            throw new Error("revision: expected a nonnegative safe integer in decimal");
        }
        if (verb === "undo" && args.length === 0) {
            return json(await liveMutation(handle, { kind: "undo", revision }));
        }
        if (verb === "key" && action === "set" && args.length === 5) {
            return json(await liveMutation(handle, { kind: "set-key", revision, ...keyArgs(args) }));
        }
        if (verb === "target" && action === "set" && args.length === 2) {
            return json(await liveMutation(handle, { kind: "set-target-destination", revision,
                start: numberArg(args[0], "start tick"), destination: numberArg(args[1], "destination") }));
        }
    }
    throw new Error(help);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

try {
    const result = await run(Bun.argv.slice(2));
    if ("evaluationError" in result) {
        console.error(`evaluation error: ${result.evaluationError}`);
        process.exitCode = 2;
    } else {
        process.stdout.write(result.stdout);
    }
} catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
}
