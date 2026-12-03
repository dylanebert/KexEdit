<script lang="ts">
    let { message }: { message?: string } = $props();
</script>

<footer class="status-line" data-region="status" aria-label="Status">{#if message}<span role="status">{message}</span>{/if}</footer>
