import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JSONReport, JSONReportSuite } from "playwright/types/testReporter";

const host = Bun.argv[2];
if (host !== "macos" && host !== "windows") throw new Error(`Unknown browser check host: ${host}`);
const required = new Map([
    ["editor.e2e.ts", [
        "built first drop renders on the granted device and accepts input",
        "built editor blocks readiness with missing adapter",
        "built editor blocks readiness with rejected device",
    ]],
]);
if (host === "macos") required.set("host-view.e2e.ts", ["host view follows apply, undo and playback (unisolated)"]);
const grep = [...required.values()].flat().map(title => `${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: @host-editor)?$`).join("|");

// Chromium also creates a Unix socket in its temporary directory.
const temp = host === "macos" ? "/tmp" : tmpdir();
const dir = await mkdtemp(join(temp, "kex-browser-"));
try {
    const report = join(dir, "report.json");
    const code = await Bun.spawn([process.execPath, "x", "playwright", "test", "--workers=1",
        "--reporter=list,json", "--grep", grep, ...required.keys()], {
        env: { ...process.env, TMPDIR: temp, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
        stdout: "inherit", stderr: "inherit",
    }).exited;
    if (code !== 0) process.exitCode = code;
    else {
        const { suites }: JSONReport = await Bun.file(report).json();
        const specs = (suites: JSONReportSuite[]): JSONReportSuite["specs"] =>
            suites.flatMap(suite => [...suite.specs, ...specs(suite.suites ?? [])]);
        const observed = specs(suites);
        const unverified = [...required].flatMap(([file, titles]) => titles.flatMap(title => {
            const matches = observed.filter(spec => spec.file.split(/[/\\]/).at(-1) === file && spec.title === title);
            const test = matches[0]?.tests[0];
            return matches.length === 1 && matches[0].tests.length === 1 && test?.expectedStatus === "passed" &&
                test.results.at(-1)?.status === "passed" ? [] : [`${file}: ${title}`];
        }));
        if (unverified.length) throw new Error(`Required browser subjects did not pass:\n${unverified.join("\n")}`);
    }
} finally {
    await rm(dir, { recursive: true, force: true });
}
