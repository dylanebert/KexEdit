// Used only by the capture commands, never by the target checks.
export async function motionCapture(root: string) {
    const { run, policy } = await import(`${root}/src/trajectory/policies.ts`) as typeof import("../../src/trajectory/policies");
    return (name: string, { initial, intents, rate, constants }: ReturnType<typeof import("../../src/authoring/document").resolveRide>) => {
        let prefix: Parameters<typeof policy>[0] | undefined;
        try {
            const { history, refusal } = run(initial, intents, rate, constants, (history, intent) => {
                prefix = history;
                return policy(history, intent);
            });
            console.log(JSON.stringify({ name, verdict: refusal?.reason ?? "complete", refusal, inputs: history.inputs, states: history.states }));
        } catch (error) {
            if (!prefix || !(error instanceof Error) || error.message !== "geometry: only driven forward cruise is supported") throw error;
            console.log(JSON.stringify({ name, verdict: "evaluation-error", diagnostic: error.message, inputs: prefix.inputs, states: prefix.states }));
        }
    };
}
