<script lang="ts">
    import Transport from "./Transport.svelte";
    import type { LaneSpan } from "./timeline/lanes";
    let { lanes }: { lanes: LaneSpan[][] } = $props();
</script>

<div class="timeline-track" data-region="timeline-track" aria-label="Timeline track">
    <Transport {lanes} />
</div>
