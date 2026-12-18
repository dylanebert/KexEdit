import { expect, test } from "bun:test";
import { requireHostAdapter } from "./headless-device";

test("accepts the hosted macOS Dawn paravirtual adapter only as real", () => {
    const identity = "apple apple-paravirtual-device Metal driver on macOS Version 15.8.3 (Build 24H241)";
    expect(() => requireHostAdapter("paravirtual", { class: "real", identity })).not.toThrow();
    expect(() => requireHostAdapter("paravirtual", { class: "fallback", identity })).toThrow();
});

test("host guards distinguish paravirtual Mac, WARP and SwiftShader", () => {
    const mac = { class: "real", identity: "apple 0x0000 Apple Paravirtual device" };
    const warp = { class: "fallback", identity: "microsoft warp 0x008c Microsoft Basic Render Driver" };
    const swift = { class: "fallback", identity: "google swiftshader" };
    for (const [expected, adapter] of [["paravirtual", mac], ["warp", warp], ["swiftshader", swift]] as const) {
        expect(() => requireHostAdapter(expected, adapter)).not.toThrow();
        for (const wrong of [mac, warp, swift].filter(candidate => candidate !== adapter)) {
            expect(() => requireHostAdapter(expected, wrong)).toThrow(`Expected ${expected} rendering adapter`);
        }
    }
    expect(() => requireHostAdapter("paravirtual", { class: "real", identity: "Apple M4" })).toThrow();
    expect(() => requireHostAdapter("paravirtual", { ...mac, class: "fallback" })).toThrow();
});
