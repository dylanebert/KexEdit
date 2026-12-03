<script lang="ts">
    import type { LiveSnapshot } from "./authoring/live-document";
    import type { BrowserMutation } from "./live-browser";

    let { snapshot, writable, message, mutate }: {
        snapshot: LiveSnapshot;
        writable: boolean;
        message: string;
        mutate: (edit: BrowserMutation) => Promise<void>;
    } = $props();

    // Edit only the first span's existing start key, which that span owns.
    const key = $derived(snapshot.document.spans[0]!.normal[0]!);
    let draft = $state<{ revision: number; tick: number; ease: "hold" | "linear"; text: string }>();
    const value = $derived(draft?.text.trim() ? Number(draft.text) : NaN);

    function begin() {
        if (writable && !draft) {
            draft = { revision: snapshot.revision, tick: key.tick, ease: key.ease, text: String(key.value) };
        }
    }

    function apply() {
        if (!writable || !draft || !Number.isFinite(value)) return;
        const { revision, tick, ease } = draft;
        const edit: BrowserMutation = { kind: "set-key", revision, span: 0, property: "normal", key: { tick, ease, value } };
        draft = undefined;
        void mutate(edit);
    }

    function undo() {
        if (!writable) return;
        draft = undefined;
        void mutate({ kind: "undo", revision: snapshot.revision });
    }
</script>

<div class="normal-edit">
    <label>
        Normal force (g) · tick {draft?.tick ?? key.tick}
        <input type="text" inputmode="decimal" value={draft?.text ?? String(key.value)} disabled={!writable}
            onfocus={begin} oninput={(event) => { begin(); if (draft) draft.text = event.currentTarget.value; }} />
    </label>
    <div>
        <button type="button" disabled={!writable || !Number.isFinite(value)} onclick={apply}>Apply</button>
        <button type="button" disabled={!writable} onclick={undo}>Undo</button>
    </div>
    <small>Revision {snapshot.revision}{draft && draft.revision !== snapshot.revision ? ` · editing revision ${draft.revision}` : ""}</small>
    <div role="status">{message}</div>
</div>

<style>
    .normal-edit { display: grid; gap: 0.5rem; padding: 0.75rem; }
    input { display: block; width: 100%; }
</style>
