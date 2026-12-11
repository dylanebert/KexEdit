import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";

export function openFixture(page: Page, name = "first-drop") {
    return page.evaluate(text => window.kexedit!.openRide(text), readFileSync(`src/authoring/${name}.ride.json`, "utf8"));
}
