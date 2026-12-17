import { test } from "bun:test";
import { run } from "../../src/trajectory/policies";
import { diagnostic } from "../../oracle/rust-core/compare";
import { cases, constants, rate, verify } from "./cases";

for (const fixture of cases) test(`reference: ${fixture.id}`, () => {
    const runCase = () => run(fixture.initial, fixture.intents, rate, constants).history;
    verify(`reference ${fixture.id}`, fixture, "diagnostic" in fixture
        ? { diagnostic: diagnostic(runCase) ?? "<accepted>" } : runCase());
});
