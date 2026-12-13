<script lang="ts">
    import { Pause, Play, Video } from "@lucide/svelte";
    import { getContext } from "svelte";
    import { TRANSPORT_CONTEXT, type EditorTransport, type TransportSnapshot } from "./transport";
    import { accelerationTitle, curvePreview, laneRows, type LaneSpan } from "./timeline/lanes";
    const transport = getContext<EditorTransport>(TRANSPORT_CONTEXT);
    let selectedSpan = $state.raw<LaneSpan>();
    let showingObservations = $state(false);
    let lanePress: { pointerId: number; x: number; y: number; moved: boolean } | undefined;
    const laneClickSlop = 4;

    function trackLanePress(event: PointerEvent): void {
        if (lanePress?.pointerId === event.pointerId &&
            Math.hypot(event.clientX - lanePress.x, event.clientY - lanePress.y) > laneClickSlop) {
            lanePress.moved = true;
        }
    }
    import {
        frameAll,
        panByPixels,
        pixelToTime,
        timeToPixel,
        timelineDomainEnd,
        updateDomain,
        visibleTicks,
        wheelZoomRatio,
        zoomAtPixel,
        type TimelineViewport,
    } from "./timeline/viewport";

    type Gesture = {
        mode: "scrub" | "pan";
        pointerId: number;
        startClientX: number;
        startView: TimelineViewport;
        middle: boolean;
    };

    let snapshot = $state.raw<TransportSnapshot | null>(transport.snapshot());
    let viewport = $state<TimelineViewport | null>(null);
    let viewMode = $state<"fit" | "manual">("fit");
    let surfaceWidth = $state(0);
    let surfaceElement = $state<HTMLDivElement | null>(null);
    let gesture = $state<Gesture | null>(null);
    let spaceHeld = $state(false);
    let spaceChordUsed = $state(false);
    let suppressMiddleAuxclick = $state(false);

    $effect(() =>
        transport.subscribe((next) => {
            snapshot = next;
            if (!next) {
                viewport = null;
                viewMode = "fit";
            }
        }),
    );

    $effect(() => {
        const next = snapshot;
        if (!next) return;
        const duration = next.length / next.headerRate;
        const minSpan = Math.min(duration, 1 / next.headerRate);
        if (!viewport || (viewMode === "fit" && (viewport.duration !== duration || viewport.minSpan !== minSpan))) {
            viewport = frameAll(duration, next.headerRate);
        } else if (viewMode === "manual" && (viewport.duration !== duration || viewport.minSpan !== minSpan)) {
            viewport = updateDomain(viewport, duration, next.headerRate);
        }
    });

    $effect(() => {
        const surface = surfaceElement;
        if (!surface) return;
        const resize = new ResizeObserver(([entry]) => {
            surfaceWidth = entry?.contentRect.width ?? surface.getBoundingClientRect().width;
        });
        resize.observe(surface);
        surfaceWidth = surface.getBoundingClientRect().width;
        return () => resize.disconnect();
    });

    $effect(() => {
        const surface = surfaceElement;
        if (!surface) return;
        const onWheel = (event: WheelEvent): void => {
            if (gesture || !viewport) return;
            const width = surface.getBoundingClientRect().width || surfaceWidth;
            if (!(width > 0)) return;
            const bounds = surface.getBoundingClientRect();
            const pixel = Math.min(width, Math.max(0, event.clientX - bounds.left));
            if (event.shiftKey) {
                const dominant = Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
                if (dominant === 0) return;
                const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
                viewport = panByPixels(viewport, width, dominant * unit);
                viewMode = "manual";
                event.preventDefault();
                return;
            }
            if (event.deltaY !== 0) {
                viewport = zoomAtPixel(
                    viewport,
                    width,
                    pixel,
                    wheelZoomRatio(event.deltaY, event.deltaMode, event.ctrlKey || event.metaKey),
                );
                viewMode = "manual";
                event.preventDefault();
            }
        };
        surface.addEventListener("wheel", onWheel, { passive: false });
        return () => surface.removeEventListener("wheel", onWheel);
    });

    const format = (value: number): string => value.toFixed(2).replace(/\.00$/, "");
    const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
    const ticks = $derived(viewport && surfaceWidth > 0 ? visibleTicks(viewport, surfaceWidth) : []);

    function widthForSurface(): number {
        return surfaceElement?.getBoundingClientRect().width || surfaceWidth;
    }

    function rulerPixel(event: PointerEvent): number {
        const bounds = surfaceElement?.getBoundingClientRect();
        return bounds ? clamp(event.clientX - bounds.left, 0, widthForSurface()) : 0;
    }

    function scrubAt(event: PointerEvent): void {
        if (!snapshot || !viewport) return;
        const width = widthForSurface();
        if (!(width > 0)) return;
        const duration = snapshot.length / snapshot.headerRate;
        const seconds = clamp(pixelToTime(viewport, width, rulerPixel(event)), 0, duration);
        transport.scrub(seconds * snapshot.headerRate);
    }

    function handlePointerDown(event: PointerEvent): void {
        const surface = surfaceElement;
        if (!surface || !viewport) return;
        if (event.button === 1) {
            gesture = { mode: "pan", pointerId: event.pointerId, startClientX: event.clientX, startView: viewport, middle: true };
            viewMode = "manual";
            suppressMiddleAuxclick = false;
            event.preventDefault();
            surface.setPointerCapture(event.pointerId);
            return;
        }
        if (event.button !== 0) return;
        if (spaceHeld) {
            spaceChordUsed = true;
            gesture = { mode: "pan", pointerId: event.pointerId, startClientX: event.clientX, startView: viewport, middle: false };
            viewMode = "manual";
            event.preventDefault();
            surface.setPointerCapture(event.pointerId);
            return;
        }
        const target = event.target instanceof Element ? event.target.closest('[data-region="ruler"]') : null;
        if (!target) return;
        gesture = { mode: "scrub", pointerId: event.pointerId, startClientX: event.clientX, startView: viewport, middle: false };
        event.preventDefault();
        surface.setPointerCapture(event.pointerId);
        scrubAt(event);
    }

    function handlePointerMove(event: PointerEvent): void {
        if (!gesture || gesture.pointerId !== event.pointerId || !viewport) return;
        if (gesture.mode === "pan") {
            viewport = panByPixels(gesture.startView, widthForSurface(), gesture.startClientX - event.clientX);
        } else {
            scrubAt(event);
        }
    }

    function endGesture(event?: PointerEvent): void {
        if (!gesture) return;
        const current = gesture;
        if (event && current.pointerId !== event.pointerId) return;
        if (current.middle) suppressMiddleAuxclick = true;
        if (surfaceElement?.hasPointerCapture(current.pointerId)) surfaceElement.releasePointerCapture(current.pointerId);
        gesture = null;
    }

    function handleAuxClick(event: MouseEvent): void {
        if (event.button === 1 && suppressMiddleAuxclick) {
            event.preventDefault();
            suppressMiddleAuxclick = false;
        }
    }

    function isIgnoredKeyTarget({ target, key }: KeyboardEvent): boolean {
        // Keep native button activation without blocking editor navigation.
        return target instanceof HTMLElement && (
            target.matches('input, textarea, select, [role="separator"]') || target.isContentEditable ||
            (key === " " && target.closest("button") !== null)
        );
    }

    function toggleObservations(): void {
        if (!snapshot?.observations) return;
        showingObservations = !showingObservations;
        selectedSpan = undefined;
    }

    function handleKeydown(event: KeyboardEvent): void {
        if (isIgnoredKeyTarget(event) || !snapshot) return;
        const shortcut = event.key.toLowerCase();
        if ((shortcut === "r" || shortcut === "o") && !event.repeat && !event.isComposing &&
            !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            if (shortcut === "r" && snapshot.riderView !== undefined) {
                event.preventDefault();
                transport.toggleRiderView();
            } else if (shortcut === "o" && snapshot.observations) {
                event.preventDefault();
                toggleObservations();
            }
            return;
        }
        if (event.key === " ") {
            event.preventDefault();
            if (event.repeat) return;
            spaceHeld = true;
            if (gesture) spaceChordUsed = true;
            return;
        }
        if (event.code === "KeyF" && !event.ctrlKey && !event.metaKey && !event.altKey && viewport) {
            event.preventDefault();
            viewport = frameAll(viewport.duration, snapshot.headerRate);
            viewMode = "fit";
            return;
        }
        if (event.key === "Home") {
            event.preventDefault();
            transport.scrub(0);
        } else if (event.key === "End") {
            event.preventDefault();
            transport.scrub(snapshot.length);
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const direction = event.key === "ArrowLeft" ? -1 : 1;
            transport.scrub(snapshot.playhead + direction * (event.shiftKey ? snapshot.headerRate : 1));
        }
    }

    function handleKeyup(event: KeyboardEvent): void {
        if (event.key !== " " || isIgnoredKeyTarget(event) || !spaceHeld) return;
        event.preventDefault();
        const used = spaceChordUsed;
        spaceHeld = false;
        spaceChordUsed = false;
        if (!used) transport.togglePlaying();
    }

    function handleBlur(): void {
        spaceHeld = false;
        spaceChordUsed = false;
        endGesture();
    }

    function position(seconds: number): number {
        return viewport && surfaceWidth > 0 ? timeToPixel(viewport, surfaceWidth, seconds) : 0;
    }

    function inspectAcceleration(event: PointerEvent, span: LaneSpan, rate: number) {
        const width = widthForSurface();
        if (!viewport || !(width > 0) || !(event.currentTarget instanceof HTMLElement)) return;
        const title = accelerationTitle(span, pixelToTime(viewport, width, rulerPixel(event)) * rate);
        if (title !== undefined && event.currentTarget.title !== title) event.currentTarget.title = title;
    }

    function intervalStyle(start: number, end: number): string | null {
        if (!viewport || !(surfaceWidth > 0)) return null;
        const visibleStart = Math.max(start, viewport.start);
        const visibleEnd = Math.min(end, viewport.start + viewport.span);
        if (visibleEnd <= visibleStart) return null;
        return `left: ${position(visibleStart)}px; width: ${position(visibleEnd) - position(visibleStart)}px`;
    }
</script>

<svelte:window onkeydown={handleKeydown} onkeyup={handleKeyup} onblur={handleBlur}
    onpointermove={trackLanePress} onpointerup={trackLanePress} />

<div class="transport" data-region="transport" data-playing={snapshot?.playing ?? false}>
    <div class="timeline-frame transport-controls" data-region="transport-controls">
        <div class="timeline-gutter timeline-mode">
            <button class="transport-button" type="button" tabindex="-1" disabled={!snapshot?.observations}
                aria-label="Observed motion" aria-pressed={showingObservations} aria-keyshortcuts="O" title="Observed motion (O)"
                onclick={toggleObservations}>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M2 13l4-5 4 2 4-7" fill="none" stroke="currentColor"
                        stroke-width="2" stroke-dasharray="0 3" stroke-linecap="round" />
                </svg>
            </button>
            <button class="transport-button" type="button" tabindex="-1" disabled={snapshot?.riderView === undefined}
                aria-label="Rider view" aria-pressed={snapshot?.riderView ?? false} aria-keyshortcuts="R" title="Rider view (R)"
                onclick={() => transport.toggleRiderView()}>
                <Video size={16} aria-hidden="true" />
            </button>
        </div>
        <div class="transport-control-viewport">
            <div class="transport-playback" role="group" aria-label="Playback controls">
                <button
                    class="transport-button transport-play"
                    type="button"
                    data-action="play-pause"
                    disabled={!snapshot}
                    tabindex="-1"
                    aria-label={snapshot?.playing ? "Pause" : "Play"}
                    aria-keyshortcuts="Space"
                    title={snapshot?.playing ? "Pause (Space)" : "Play (Space)"}
                    onclick={() => transport.togglePlaying()}
                >
                    {#if snapshot?.playing}
                        <Pause size={15} fill="currentColor" strokeWidth={0} />
                    {:else}
                        <Play size={15} fill="currentColor" strokeWidth={0} />
                    {/if}
                </button>
            </div>
            <output
                class="transport-readout"
                data-readout="time"
                aria-label={snapshot ? `Time: ${format(snapshot.playhead / snapshot.headerRate)} / ${format(snapshot.length / snapshot.headerRate)} seconds` : "Time: 0 / 0 seconds"}
            >
                <span class="transport-time-current">{snapshot ? format(snapshot.playhead / snapshot.headerRate) : "0"}</span>
                <span class="transport-time-total">/ {snapshot ? format(snapshot.length / snapshot.headerRate) : "0"} s</span>
            </output>
        </div>
    </div>

    <div class="timeline-frame timeline-frame-body">
        <div class="timeline-gutter timeline-labels">
            <div class="timeline-ruler" aria-hidden="true"></div>
            <div class="timeline-lanes">
                {#each laneRows as [, label]}
                    <div class="timeline-lane timeline-lane-label">{label}</div>
                {/each}
            </div>
        </div>
        <div
            class="timeline-surface"
            role="group"
            aria-label="Timeline viewport"
            data-region="timeline-surface"
            data-gesture={gesture?.mode === "pan" ? "pan" : undefined}
            data-view-start={viewport?.start ?? 0}
            data-view-end={viewport ? viewport.start + viewport.span : 0}
            data-view-span={viewport?.span ?? 0}
            bind:this={surfaceElement}
            onpointerdown={handlePointerDown}
            onpointermove={handlePointerMove}
            onpointerup={endGesture}
            onpointercancel={endGesture}
            onauxclick={handleAuxClick}
        >
        {#if snapshot && viewport && intervalStyle(viewport.duration, timelineDomainEnd(viewport.duration))}
            <div
                class="timeline-post-end"
                data-region="post-end"
                style={intervalStyle(viewport.duration, timelineDomainEnd(viewport.duration)) ?? ""}
            ></div>
        {/if}
        <div
            class="timeline-ruler"
            data-region="ruler"
            role="slider"
            tabindex="-1"
            aria-label="Timeline playhead"
            aria-disabled={!snapshot}
            aria-valuemin="0"
            aria-valuemax={snapshot?.length ?? 0}
            aria-valuenow={snapshot?.playhead ?? 0}
            aria-valuetext={snapshot ? `Time: ${format(snapshot.playhead / snapshot.headerRate)} seconds` : "Time: 0 seconds"}
            title="Scroll zoom · Shift scroll pan · F frame all"
        >
            <div class="timeline-ticks" aria-hidden="true">
                {#each ticks as tick (tick.seconds)}
                    <span
                        class="timeline-tick"
                        data-tick-level={tick.major ? "major" : "minor"}
                        data-tick-seconds={tick.seconds}
                        style={`left: ${position(tick.seconds)}px`}
                    >
                        {#if tick.major}
                            <span class="timeline-tick-label">{tick.label}</span>
                        {/if}
                    </span>
                {/each}
            </div>
        </div>

        <div
            class="timeline-lanes"
            data-region="reserved-lanes"
            role="presentation"
            onpointerdown={(event) => {
                if (event.button === 0 && event.isPrimary) {
                    lanePress = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
                }
            }}
            onclick={(event) => {
                const stationary = event instanceof PointerEvent && lanePress?.pointerId === event.pointerId && !lanePress.moved;
                lanePress = undefined;
                if (stationary && event.target instanceof Element && !event.target.closest('button.timeline-span')) {
                    selectedSpan = undefined;
                }
            }}
        >
            {#each laneRows as [, label], lane}
                <div class="timeline-lane" data-region="timeline-lane" data-lane={lane}>
                    {#if showingObservations}
                        {@const trace = snapshot?.observations?.traces?.[lane]}
                        {#if snapshot && viewport && trace?.path}
                            <svg class="timeline-trace" data-quantity={trace.quantity}
                                viewBox={`${viewport.start * snapshot.headerRate} 0 ${viewport.span * snapshot.headerRate} 1`}
                                preserveAspectRatio="none" role="img" aria-label={`${label}, observed`}>
                                <path d={trace.path} vector-effect="non-scaling-stroke" />
                            </svg>
                        {/if}
                    {/if}
                    {#each (showingObservations ? [] : snapshot?.lanes[lane] ?? []) as span (span)}
                        {@const rate = snapshot?.headerRate ?? 1}
                        {@const style = snapshot && intervalStyle(span.start / rate, span.end / rate)}
                        {#if style && span.kind === "hold"}
                            <span class="timeline-span" data-kind="hold" data-quantity={span.quantity} {style}
                                data-start={span.start} data-end={span.end}
                                class:clipped-start={!!viewport && span.start < viewport.start * rate}
                                style:--value-y={span.y} aria-hidden={span.accelerationLimit === undefined}
                                title={accelerationTitle(span)}
                                onpointermove={span.accelerationLimit === undefined ? undefined : event => inspectAcceleration(event, span, rate)}></span>
                        {:else if style && span.kind === "free"}
                            <span class="timeline-span" data-kind="free" data-quantity="free" {style}
                                data-start={span.start} data-end={span.end}>Free</span>
                        {:else if style && viewport && "curve" in span}
                            {@const start = Math.max(span.start, viewport.start * rate)}
                            {@const end = Math.min(span.end, (viewport.start + viewport.span) * rate)}
                            {@const preview = curvePreview(span)}
                            <button
                                class="timeline-span"
                                type="button"
                                tabindex="-1"
                                data-kind={span.kind}
                                data-quantity={span.quantity}
                                data-start={span.start} data-end={span.end}
                                aria-label={`${label} ${span.kind === "transition" ? "transition" : "samples"}`}
                                title={accelerationTitle(span)}
                                onpointermove={span.accelerationLimit === undefined ? undefined : event => inspectAcceleration(event, span, rate)}
                                class:clipped-start={start > span.start}
                                class:clipped-end={end < span.end}
                                aria-pressed={selectedSpan === span}
                                {style}
                                onclick={() => {
                                    selectedSpan = span;
                                }}
                            >
                                <span class="timeline-span-header" aria-hidden="true"></span>
                                <svg class="timeline-span-curve" viewBox={`${start} 0 ${end - start} 1`}
                                    preserveAspectRatio="none" aria-hidden="true">
                                    <path d={preview.area} />
                                    <polyline points={preview.points} vector-effect="non-scaling-stroke" />
                                </svg>
                            </button>
                        {/if}
                    {/each}
                </div>
            {/each}
            {#if showingObservations && snapshot?.observations?.error}
                <div class="timeline-trace-error" role="status">{snapshot.observations.error}</div>
            {/if}
            <div class="timeline-lanes-grid" aria-hidden="true">
                {#each ticks as tick (tick.seconds)}
                    <span
                        class="timeline-grid-line"
                        data-tick-level={tick.major ? "major" : "minor"}
                        data-tick-seconds={tick.seconds}
                        style={`left: ${position(tick.seconds)}px`}
                    ></span>
                {/each}
            </div>
        </div>

        {#if snapshot && viewport && intervalStyle(0, snapshot.endReason === "complete" ? viewport.duration : snapshot.endTick / snapshot.headerRate)}
            <div
                class="timeline-state timeline-state-solved"
                data-state="solved"
                style={intervalStyle(0, snapshot.endReason === "complete" ? viewport.duration : snapshot.endTick / snapshot.headerRate) ?? ""}
            ></div>
        {/if}
        {#if snapshot && viewport && snapshot.endReason !== "complete" && intervalStyle(snapshot.endTick / snapshot.headerRate, viewport.duration)}
            <div
                class="timeline-state timeline-state-unsolved"
                data-state="unsolved"
                data-region="dead-tail"
                style={intervalStyle(snapshot.endTick / snapshot.headerRate, viewport.duration) ?? ""}
            ></div>
            <div
                class="timeline-state timeline-state-offending"
                data-state="offending"
                data-region="end-mark"
                style={`left: ${position(snapshot.endTick / snapshot.headerRate)}px`}
            ></div>
        {/if}
        {#if snapshot && viewport}
            <div
                class="timeline-playhead"
                data-region="playhead"
                style={`left: ${position(snapshot.playhead / snapshot.headerRate)}px`}
                aria-hidden="true"
            >
                <span class="timeline-playhead-head"></span>
                <span class="timeline-playhead-line" data-region="playhead-line"></span>
            </div>
        {/if}
        </div>
    </div>
</div>
