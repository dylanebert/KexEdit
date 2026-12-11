<script lang="ts">
    import { onDestroy } from "svelte";
    let { value, min, max, label, controls, onresize, ondrag } = $props<{
        value: number; min: number; max: number; label: string; controls: string;
        onresize: (value: number) => void; ondrag: (active: boolean) => void;
    }>();
    let element: HTMLDivElement;
    let drag = $state<{ id: number; start: number; value: number } | null>(null);
    function finish(event?: PointerEvent) {
        if (!drag || (event && event.pointerId !== drag.id)) return;
        const id = drag.id;
        drag = null;
        ondrag(false);
        if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    }
    function down(event: PointerEvent) {
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        element.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, start: event.clientX, value };
        ondrag(true);
    }
    function move(event: PointerEvent) {
        if (!drag || drag.id !== event.pointerId) return;
        onresize(drag.value + event.clientX - drag.start);
    }
    onDestroy(() => finish());
</script>

<svelte:window onblur={() => finish()} />
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div bind:this={element} class="splitter" class:dragging={drag !== null}
    role="separator" tabindex="-1" aria-label={label} aria-controls={controls}
    aria-orientation="vertical" aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
    aria-valuenow={Math.round(value)} aria-valuetext={`${Math.round(value)} pixels`}
    onpointerdown={down} onpointermove={move} onpointerup={finish}
    onpointercancel={finish} onlostpointercapture={finish}
></div>
