/** An asynchronous open may commit only while its selection and view are current. */
export function createRideSelection() {
    let selection = 0;
    let disposed = false;
    const current = () => {
        const ticket = selection;
        return () => !disposed && selection === ticket;
    };
    return {
        current,
        async open<T, R>(prepare: (check: () => void) => Promise<T>, commit: (ready: T) => R): Promise<R> {
            ++selection;
            const active = current();
            const check = () => { if (!active()) throw new Error("Ride open was superseded"); };
            check();
            const ready = await prepare(check);
            check();
            return commit(ready);
        },
        dispose() { disposed = true; },
    };
}
