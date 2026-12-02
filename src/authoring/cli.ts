import { writeFile } from "node:fs/promises";
import { tickAt } from "../trajectory/trajectory";
import { createTargetTransition, moveTargetTransition, resizeTargetTransition, setKey, setTargetDestination,
    undoTargetTransition } from "./commands";
import { isParameter, openRide, saveRide, solveRide } from "./document";

function numberArg(text: string, name: string): number {
    const value = Number(text);
    if (!text.trim() || !Number.isFinite(value)) throw new Error(`${name}: expected a finite number`);
    return value;
}

type Result = { stdout: string } | { evaluationError: string };

const help = `usage: bun run kexedit COMMAND\n\n  solve RIDE                              Evaluate motion through completion or refusal\n  key set RIDE SPAN PROPERTY TICK VALUE hold|linear\n  target create RIDE START END            Start a linear speed-target transition\n  target set RIDE START M/S               Change its destination speed\n  target move RIDE START NEW_START        Move it without changing its duration\n  target resize RIDE START start|end TICK Move one edge; keep the destination\n  undo RIDE RECEIPT                       Reverse a recorded target edit\n\nSTART selects a transition by its first tick (100 ticks/s). SPAN is a zero-based index.\nKey properties: normal and lateral (g), roll (rad/s), target (m/s), accel (m/s²).\nEdits print the new ride; they do not overwrite RIDE. Never redirect onto the input.\nAppend --receipt NEW_FILE to a target edit to record its undo.\n`;

async function run(argv: string[]): Promise<Result> {
    if (argv.length === 1 && argv[0] === "--help") return { stdout: help };
    let [verb, file, ...args] = argv;
    if (verb === "target" || verb === "key") {
        const actions: Record<string, string> = verb === "key" ? { set: "set-key" } : {
            create: "create-target-transition", set: "set-target-destination",
            move: "move-target-transition", resize: "resize-target-transition",
        };
        if (!Object.hasOwn(actions, file)) throw new Error(help);
        verb = actions[file];
        [file, ...args] = args;
        if (verb === "resize-target-transition") {
            if (args[1] !== "start" && args[1] !== "end") throw new Error("edge: expected start or end");
            args[1] = args[1] === "start" ? "left" : "right";
        }
    } else if (verb === "undo") verb = "undo-target-transition";
    if (verb === "solve" && file && args.length === 0) {
        const source = openRide(await Bun.file(file).text());
        try {
            const { length, trajectory, refusal } = solveRide(source);
            if (refusal && (!Number.isFinite(refusal.need) || !Number.isFinite(refusal.have))) {
                const quantity = refusal.lane === "forces" ? refusal.quantity : "energy";
                throw new Error(`${quantity}: nonfinite refusal values (need ${refusal.need}, have ${refusal.have})`);
            }
            const { endReason, endTick } = trajectory.header;
            return { stdout: `${JSON.stringify({ length, endReason, endTick, endpoint: tickAt(trajectory, endTick),
                refusal: refusal ?? null })}\n` };
        } catch (error) {
            return { evaluationError: errorMessage(error) };
        }
    }
    if (verb === "set-key" && file && args.length === 5) {
        const [span, property, tick, value, ease] = args;
        if (!isParameter(property)) throw new Error("property: expected normal, lateral, roll, target or accel");
        if (ease !== "hold" && ease !== "linear") throw new Error("ease: expected hold or linear");
        const command = { span: numberArg(span, "span"), property,
            key: { tick: numberArg(tick, "tick"), value: numberArg(value, "value"), ease } } as const;
        const source = openRide(await Bun.file(file).text());
        return { stdout: saveRide(setKey(source, command).document) };
    }
    if (file && (verb === "create-target-transition" || verb === "set-target-destination" ||
        verb === "move-target-transition" || verb === "resize-target-transition")) {
        const count = verb === "resize-target-transition" ? 3 : 2;
        const receipt = args[count] === "--receipt" && args.length === count + 2 ? args[count + 1] : undefined;
        if (args.length === count || receipt) {
            const start = numberArg(args[0], "start tick");
            const source = openRide(await Bun.file(file).text());
            const edit = () => {
                switch (verb) {
                    case "create-target-transition":
                        return createTargetTransition(source, { start, end: numberArg(args[1], "end tick") });
                    case "set-target-destination":
                        return setTargetDestination(source, { start, destination: numberArg(args[1], "destination") });
                    case "move-target-transition":
                        return moveTargetTransition(source, { start, newStart: numberArg(args[1], "new start tick") });
                    case "resize-target-transition": {
                        const edge = args[1];
                        if (edge !== "left" && edge !== "right") throw new Error("edge: expected left or right");
                        return resizeTargetTransition(source, { start, edge, tick: numberArg(args[2], "edge tick") });
                    }
                }
            };
            const { document, undo } = edit();
            const stdout = saveRide(document);
            if (receipt) await writeFile(receipt, `${JSON.stringify(undo)}\n`, { flag: "wx" });
            return { stdout };
        }
    }
    if (verb === "undo-target-transition" && file && args.length === 1) {
        const source = openRide(await Bun.file(file).text());
        const text = await Bun.file(args[0]).text();
        let receipt: unknown;
        try {
            receipt = JSON.parse(text);
        } catch {
            throw new Error("target transition receipt: malformed JSON");
        }
        return { stdout: saveRide(undoTargetTransition(source, receipt)) };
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
