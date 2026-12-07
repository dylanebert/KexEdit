<script lang="ts">
    import { createApp, runApp, shallotDark, type App } from "@dylanebert/shallot";
    import { attachCanvas } from "@dylanebert/shallot/rendering";
    import { getContext, onMount } from "svelte";
    import { assessWebGpu, blockCapability, type CapabilityOutcome } from "./capability";
    import { TRANSPORT_CONTEXT, type EditorTransport } from "./transport";
    import { EditorScene, editorWorld, liveRideStartup, projectRideDocument } from "./world";
    import type { RideDocument, SavedRideDocument } from "./authoring/document";
    import { pageSubject } from "./page-subject";

    let { onCapability, onReady, liveRide, onProject, onFailure }: {
        onCapability: (outcome: CapabilityOutcome) => void; onReady: () => void;
        liveRide?: () => RideDocument;
        onProject: (apply: ((document: SavedRideDocument) => void) | undefined) => void;
        onFailure?: () => void;
    } = $props();
    const transport = getContext<EditorTransport>(TRANSPORT_CONTEXT);
    let canvas: HTMLCanvasElement;

    onMount(() => {
        let disposed = false;
        let failed = false;
        const active = () => !disposed && !failed;
        let app: App | undefined;
        let closeLoading: (() => void) | undefined;
        let initial: RideDocument | undefined;
        const scene = editorWorld(new URLSearchParams(location.search).get("fixture") === "stalled",
            liveRide && (() => (initial = liveRide())));
        const stepped = pageSubject !== undefined;
        const firstFrame = { create: () => ({ waiting: false }) };
        const fail = (error: unknown) => {
            if (!active()) return;
            if (onFailure) {
                failed = true;
                onProject(undefined);
                onFailure();
                // A failure may have been reported from within the current world step.
                queueMicrotask(() => app?.dispose());
                return;
            }
            onCapability(blockCapability("Shallot failed to initialize. WebGPU may be unavailable."));
            console.error("KexEdit failed to boot Shallot", error);
        };
        void (async () => {
            const capability = await assessWebGpu();
            if (!active()) return;
            onCapability(capability);
            if (capability.status === "block") return;
            const loading = shallotDark({ container: document.body });
            const next = await (stepped ? createApp : runApp)({
                plugins: [scene, {
                    name: "KexEditHost", dependencies: [scene],
                    initialize(world) {
                        attachCanvas(world, world.resource(EditorScene).camera, canvas);
                        transport.bind(world);
                        if (liveRide) void world.gpu.device.lost.then(fail);
                        else onProject(document => projectRideDocument(world, document));
                    },
                    systems: [...(liveRide ? [liveRideStartup(() => {
                        const document = initial;
                        initial = undefined;
                        return document;
                    }, liveRide, onProject, active, fail)] : []), {
                        name: "KexEditFirstFrame", group: "draw", update(world) {
                            const state = world.resource(firstFrame);
                            if (!active() || state.waiting) return;
                            state.waiting = true;
                            world.onFrameSubmit(() => {
                                const fence = world.frameFence;
                                if (!fence) { fail(new Error("The editor's first frame has no GPU fence")); return; }
                                void fence.then(() => { if (active()) onReady(); }).catch(fail);
                            });
                        },
                    }],
                }],
                pixelRatio: 1,
                loading: liveRide ? {
                    ...loading,
                    show() {
                        const close = loading.show();
                        closeLoading = () => { closeLoading = undefined; close?.(); };
                        return () => closeLoading?.();
                    },
                    error(error) {
                        closeLoading?.();
                        fail(error);
                    },
                } : loading,
            });
            if (!active()) { next.dispose(); return; }
            app = next;
            if (pageSubject) pageSubject.app = next;
            if (stepped) next.world.step(0);
            await next.world.frameFence;
        })().catch(fail);
        return () => {
            disposed = true;
            onProject(undefined);
            app?.dispose();
            if (pageSubject && pageSubject.app === app) pageSubject.app = undefined;
        };
    });
</script>

<div class="view-surface" data-region="view-surface">
    <canvas bind:this={canvas} aria-label="KexEdit 3D view" data-region="canvas"></canvas>
</div>
