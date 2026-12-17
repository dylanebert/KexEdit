import { expect, test } from "bun:test";
import { openSavedRide, saveKex, solveRide } from "./document";

test.each(["straight", "retime", "body-rates", "geometric-handoff", "first-drop", "manual", "stalled", "unsatisfiable"])(
    "%s: native conversion keeps the solved prefix and verdict", async name => {
        const fixture = name === "unsatisfiable" ? "straight" : name;
        const source = openSavedRide(await Bun.file(`${import.meta.dir}/${fixture}.ride.json`).text());
        if (name === "unsatisfiable") source.initial.speed = 4;
        const before = solveRide(source);
        if (name === "unsatisfiable" || name === "stalled") expect(before.refusal?.reason).toBe(name);
        if (name === "straight") expect(before.trajectory.header.endReason).toBe("complete");
        const after = solveRide(openSavedRide(saveKex(source)));
        expect(after.refusal).toEqual(before.refusal);
        expect(after.trajectory).toEqual(before.trajectory);
    });
