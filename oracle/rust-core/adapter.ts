import type * as Reference from "./reference";

// The tests own the inputs, bounds and expected results. Only the calls that
// produce actual results go through this adapter. A native or WASM shim can
// implement the same calls without starting the editor.
type Ride = Omit<ReturnType<typeof Reference.createRide>, "memory">;
type Evaluation = Omit<ReturnType<typeof Reference.evaluateRide>, "ride"> & { ride: Ride | undefined };
type Adapter = Omit<typeof Reference, "createRide" | "evaluateRide"> & {
    createRide(...args: Parameters<typeof Reference.createRide>): Ride;
    evaluateRide(...args: Parameters<typeof Reference.evaluateRide>): Evaluation;
};

const target = process.env.KEX_ORACLE_ADAPTER;
export const adapter: Adapter = await import(target || "./reference");
export const pinnedAdapter = !target;
