// Deterministic solve boundaries for the process and host checks. Not packaged.
import { writeFileSync } from "node:fs";
import { followRide } from "./follow";

const [, , , target, directory, mode] = process.argv;
let count = 0;
await followRide(target, async document => {
    const step = ++count;
    writeFileSync(`${directory}/solve-${step}`, "");
    if (mode === "busy") {
        for (;;) { /* Simulate a solver that cannot return to the event loop. */ }
    }
    while (!await Bun.file(`${directory}/release-${step}`).exists()) await Bun.sleep(5);
    return JSON.parse(document).initialLanes.yaw.value;
});
