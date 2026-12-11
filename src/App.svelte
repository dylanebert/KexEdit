<script module lang="ts">
    import type { TransportSnapshot } from "./transport";
    import type { SavedRideDocument } from "./authoring/document";

    declare global {
        interface Window {
            kexedit?: {
                openRide(source: string | File): Promise<
                    Pick<TransportSnapshot, "length" | "endReason" | "endTick"> & { version: SavedRideDocument["version"] }
                >;
            };
        }
    }
</script>

<script lang="ts">
    import type { CapabilityOutcome } from "./capability";
    import { onMount, setContext } from "svelte";
    import Splitter from "./Splitter.svelte";
    import { createTransport, TRANSPORT_CONTEXT } from "./transport";
    const transport = createTransport();
    setContext(TRANSPORT_CONTEXT, transport);
    import Panel from "./Panel.svelte";
    import Status from "./Status.svelte";
    import Timeline from "./Timeline.svelte";
    import View from "./View.svelte";
    import { followLiveRide, liveBearer, mutateLiveRide, type BrowserMutation } from "./live-browser";
    import type { LiveSnapshot } from "./authoring/live-document";
    import { openSavedRide } from "./authoring/document";
    import { savedRidePage, savedRideRoute } from "./authoring/saved-ride-route";
    import LiveNormal from "./LiveNormal.svelte";
    import { projectLanes, type LaneSpan } from "./timeline/lanes";
    import type { projectRideDocument } from "./world";

    let lanes = $state.raw<LaneSpan[][]>([]);

    const live = new URLSearchParams(location.search).has("live");
    const liveMessages = {
        choose: "Choose the handle file created by live serve.",
        "wrong-handle": "Choose the handle created by live serve for this address.",
        connecting: "Connecting to the live session…",
        connected: "Live session connected.",
        disconnected: "Live session disconnected. Reconnecting…",
        unauthorized: "The live session rejected this handle.",
        "invalid-feed": "Cannot display the live ride. Updates stopped.",
        "presentation-failed": "Live view stopped. After reloading, choose the session handle again.",
    };
    let liveStatus = $state<keyof typeof liveMessages>("choose");
    let hasRide = $state(false);
    const presentationFailed = $derived(liveStatus === "presentation-failed");
    let latest = $state.raw<LiveSnapshot>();
    let project: ((document: SavedRideDocument) => ReturnType<typeof projectRideDocument>) | undefined;
    let stopLive: (() => void) | undefined;
    let bearer: string | undefined;
    const lifetime = new AbortController();
    let selection = 0;
    let shellReady = $state(false);
    let writing = $state(false);
    let awaitingRevision = $state(0);
    let editMessage = $state("");
    let savedVerdict = $state<Awaited<ReturnType<typeof openRide>>>();
    let savedError = $state("");
    /** Open saved JSON text or a File read-only, and return the projected ride's verdict. */
    async function openRide(source: string | File) {
        if (!shellReady || !project) throw new Error("KexEdit view is not ready");
        const selected = ++selection;
        const text = typeof source === "string" ? source : await source.text();
        if (!project || selected !== selection) throw new Error("Ride open was superseded");
        const document = openSavedRide(text);
        const samples = project(document);
        lanes = document.version === 5 && samples ? projectLanes(document, samples) : [];
        transport.setPlaying(false);
        transport.scrub(0);
        const { length, endReason, endTick } = transport.snapshot()!;
        const verdict = { version: document.version, length, endReason, endTick };
        savedVerdict = verdict;
        return verdict;
    }

    async function viewReady() {
        shellReady = true;
        if (`${location.pathname}${location.search}` !== savedRidePage) return;
        const selected = selection;
        try {
            const response = await fetch(savedRideRoute, { signal: lifetime.signal });
            if (!response.ok) throw new Error("Cannot read the saved ride");
            const text = await response.text();
            if (selected === selection) await openRide(text);
        } catch {
            if (!lifetime.signal.aborted) savedError = "Cannot open the saved ride. Check the file and reload.";
        }
    }
    const writable = $derived(shellReady && liveStatus === "connected" && !writing &&
        latest !== undefined && latest.revision >= awaitingRevision);

    function connect(token: string) {
        stopLive?.();
        stopLive = followLiveRide(token, frame => {
            if (latest && frame.revision < latest.revision) throw new Error("Live revision went backwards");
            if (frame.revision === latest?.revision) return;
            project?.(frame.document);
            latest = frame;
            hasRide = true;
        }, status => { liveStatus = status; });
    }

    function closeLive() {
        stopLive?.();
        bearer = undefined;
        lifetime.abort();
    }

    async function mutate(edit: BrowserMutation) {
        if (!writable || !bearer) return;
        writing = true;
        editMessage = "";
        const result = await mutateLiveRide(bearer, edit, lifetime.signal);
        if (!bearer || lifetime.signal.aborted) return;
        if (result) {
            awaitingRevision = result.revision;
            editMessage = {
                committed: edit.kind === "undo" ? "Undone." : "Normal force updated.",
                stale: "Ride changed. Edit not applied; review the current value.",
                busy: "Ride is busy. No change applied.",
                invalid: "Edit rejected.",
                unchanged: "No change.",
                empty: "Nothing to undo.",
            }[result.status];
        } else {
            editMessage = "Edit outcome unknown. Review the refreshed ride before editing again.";
            // Reopen the feed for a fresh full snapshot, even if the old feed was healthy.
            if (liveStatus !== "invalid-feed" && liveStatus !== "unauthorized") connect(bearer);
        }
        writing = false;
    }

    async function selectHandle(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const file = input.files?.[0];
        input.value = "";
        if (!file || hasRide) return;
        const selected = ++selection;
        stopLive?.();
        stopLive = undefined;
        liveStatus = "connecting";
        let token: string | undefined;
        try { if (file.size <= 4096) token = liveBearer(await file.text(), location.origin); }
        catch { /* Do not report file details. */ }
        if (selection !== selected) return;
        if (!token) { liveStatus = "wrong-handle"; return; }
        bearer = token;
        connect(token);
    }

    let shell: HTMLElement;
    let width = $state(1280);
    let contextWidth = $state(256);
    let dragging = $state(false);
    const contextMax = $derived(Math.max(192, Math.min(480, width - 400)));
    const resizeContext = (value: number) => contextWidth = Math.min(contextMax, Math.max(192, value));
    onMount(() => {
        const controls = { openRide };
        if (!live) window.kexedit = controls;
        const textContent = (target: EventTarget | null) => target instanceof HTMLElement &&
            (target.isContentEditable || target.matches('textarea:not(:disabled), input:not(:disabled):is(:not([type]), [type="text"], [type="search"], [type="email"], [type="url"], [type="tel"], [type="password"], [type="number"])'));
        const preventFocus = (event: PointerEvent) => {
            if (event.target instanceof Element && !textContent(event.target) &&
                event.target.closest('button, input, select, [tabindex], canvas')) {
                event.preventDefault();
                if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            }
        };
        const releaseFocus = (event: FocusEvent) => {
            if (event.target instanceof HTMLElement && !textContent(event.target)) event.target.blur();
        };
        shell.addEventListener('pointerdown', preventFocus, true);
        shell.addEventListener('focusin', releaseFocus);
        const observer = new ResizeObserver(([entry]) => {
            width = entry!.contentRect.width;
            resizeContext(contextWidth);
        });
        if (live) observer.observe(shell);
        return () => {
            ++selection;
            if (window.kexedit === controls) delete window.kexedit;
            closeLive();
            project = undefined;
            observer.disconnect();
            shell.removeEventListener('pointerdown', preventFocus, true);
            shell.removeEventListener('focusin', releaseFocus);
        };
    });

    let entranceArmed = $state(false);
    let capability = $state<CapabilityOutcome | null>(null);

    // Reveal the layout first. The first RAF records a visible, splash-free frame; the second
    // RAF arms the compositor entrance after that frame has painted.
    $effect(() => {
        if (!shellReady) return;
        let cleanupArm = () => {};
        const visibleFrame = requestAnimationFrame(() => {
            const armFrame = requestAnimationFrame(() => {
                entranceArmed = true;
            });
            cleanupArm = () => cancelAnimationFrame(armFrame);
        });
        return () => {
            cancelAnimationFrame(visibleFrame);
            cleanupArm();
        };
    });
</script>

<svelte:head>
    <meta name="theme-color" content="#1d2021" />
</svelte:head>

<main
    bind:this={shell}
    style:--shell-context-width={`${contextWidth}px`}
    data-resizing={dragging ? "vertical" : undefined}
    class:live-shell={live}
    class={`shell${shellReady ? "" : " shell-booting"}${entranceArmed ? " shell-entrance-armed" : ""}`}
    data-region="shell"
    data-shell-ready={shellReady}
    data-ride-version={savedVerdict?.version}
    data-ride-length={savedVerdict?.length}
    data-ride-end-tick={savedVerdict?.endTick}
    data-capability={capability?.status ?? "checking"}
    aria-hidden={!shellReady || presentationFailed}
    inert={presentationFailed}
>
    {#if live}
        <Panel title="Context" region="context">
            {#if latest}
                <LiveNormal snapshot={latest} {writable} message={editMessage} {mutate} />
            {/if}
        </Panel>
    {/if}
    <Panel title="View" region="view">
        {#if !live || hasRide}
            <View
                liveRide={live ? () => latest!.document : undefined}
                onProject={(apply) => (project = apply)}
                onFailure={live ? () => { closeLive(); liveStatus = "presentation-failed"; } : undefined}
                onCapability={(outcome) => { capability = outcome; if (outcome.status === "block") closeLive(); }}
                onReady={viewReady}
            />
        {/if}
    </Panel>
    <Panel title="Timeline" region="timeline">
        <Timeline {lanes} />
    </Panel>
    {#if live}
        <Splitter value={contextWidth} min={192} max={contextMax}
            label="Context width" controls="pane-context" onresize={resizeContext}
            ondrag={(active) => dragging = active} />
        <Status message={shellReady && !presentationFailed ? liveMessages[liveStatus] : undefined} />
    {/if}
</main>

{#if live && (!shellReady || presentationFailed) && capability?.status !== "block"}
    <div class="startup-capability">
        <div class="startup-capability-card">
            <h1>Live session</h1>
            {#if !hasRide}
                <label>Session handle <input type="file" onchange={selectHandle} /></label>
            {/if}
            <p role="status">{liveMessages[liveStatus]}</p>
            {#if presentationFailed}
                <button type="button" onclick={() => location.reload()}>Reload page</button>
            {/if}
        </div>
    </div>
{/if}

{#if savedError}
    <div class="startup-capability" role="alert">
        <div class="startup-capability-card"><p>{savedError}</p></div>
    </div>
{/if}

{#if capability?.status === "block"}
    <div class="startup-capability" data-region="capability-block" role="alert" aria-live="assertive">
        <div class="startup-capability-card">
            <p class="startup-capability-kicker">KexEdit cannot start</p>
            <h1>WebGPU is required</h1>
            <p>{capability.reason}</p>
        </div>
    </div>
{/if}
