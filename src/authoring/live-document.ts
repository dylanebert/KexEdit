import { setKey, setTargetDestination, setTargetShape, type SetKey, type SetTargetDestination } from "./commands";
import { type RideDocument, validateRide } from "./document";

export type LiveEdit =
    | ({ kind: "set-key" } & SetKey)
    | ({ kind: "set-target-destination" } & SetTargetDestination)
    | ({ kind: "set-target-shape" } & Parameters<typeof setTargetShape>[1]);

export interface LiveSnapshot {
    revision: number;
    document: RideDocument;
}

type EditResult =
    | { status: "committed"; revision: number; observerErrors: unknown[] }
    | { status: "stale" | "busy" | "unchanged" | "empty"; revision: number }
    | { status: "invalid"; revision: number; error: unknown };

function apply(document: RideDocument, edit: LiveEdit): RideDocument {
    switch (edit.kind) {
        case "set-key": return setKey(document, edit).document;
        case "set-target-destination": return setTargetDestination(document, edit).document;
        case "set-target-shape": return setTargetShape(document, edit).document;
        default: throw new Error("unknown live edit");
    }
}

/** Own one authored ride and its shared undo history. Solve detached snapshots with solveRide;
 * a physical refusal is not an authoring error and does not veto a commit.
 */
export function createLiveDocument(initial: RideDocument) {
    let document = validateRide(structuredClone(initial));
    let revision = 0;
    let busy = false;
    const history: RideDocument[] = [];
    const observers = new Set<(snapshot: LiveSnapshot) => void>();

    function snapshot(): LiveSnapshot {
        return { revision, document: structuredClone(document) };
    }

    function change(expectedRevision: number, nextDocument?: () => RideDocument): EditResult {
        if (expectedRevision !== revision) return { status: "stale", revision };
        if (busy) return { status: "busy", revision };
        busy = true;
        try {
            if (!nextDocument) {
                const previous = history.pop();
                if (!previous) return { status: "empty", revision };
                document = previous;
            } else {
                let next: RideDocument;
                try {
                    next = nextDocument();
                } catch (error) {
                    return { status: "invalid", revision, error };
                }
                // Commands return validated documents in canonical member order.
                if (JSON.stringify(next) === JSON.stringify(document)) return { status: "unchanged", revision };
                history.push(document);
                document = next;
            }
            revision++;
            const observerErrors: unknown[] = [];
            for (const observer of [...observers]) {
                try {
                    observer(snapshot());
                } catch (error) {
                    observerErrors.push(error);
                }
            }
            return { status: "committed", revision, observerErrors };
        } finally {
            busy = false;
        }
    }

    return {
        snapshot,
        /** Observe future commits synchronously. Reentrant writes cannot interrupt notification. */
        subscribe(observer: (snapshot: LiveSnapshot) => void) {
            observers.add(observer);
            return () => { observers.delete(observer); };
        },
        edit(expectedRevision: number, edit: LiveEdit) {
            return change(expectedRevision, () => apply(document, edit));
        },
        undo(expectedRevision: number) {
            return change(expectedRevision);
        },
    };
}
