# Resolved-input release check

From the repository root, with Bun, native Rust and the WASM toolchain pinned in `src/trajectory/kernel/build.ts`:

```sh
timeout 10s bun test tests/resolved-march/perturb.test.ts
timeout 60s bash -c 'bun src/trajectory/kernel/build.ts &&
  git diff --exit-code -- src/trajectory/kernel.wasm.ts &&
  bun test --timeout 10000 ./tests/resolved-march/targets.check.ts'
```

The explicit `.check.ts` path keeps the Rust build out of ordinary Bun test discovery. Native runs Cargo’s release `march_trace` example, which serializes the states yielded by Rust `march`. WASM runs the browser kernel’s `march` export through `createRide`, with one tick per chunk to expose every unpacked f64 boundary. The check does not run the reference producer, policy resolution or resampling.

Both targets receive the same input rows and must match each other at each tick. They must also independently pass the closed-form and RK4 bounds, so agreement on a shared solver defect is not sufficient. The varying-intent check applies the [absolute error budget](../../oracle/rust-core/convergence.md) at every prefix: replace duration with elapsed prefix time, retaining the full-fixture speed cap and numerical reserve. The RK4 refinement and independent midpoint cross-check cover the same prefixes. Convergence order is checked at the endpoint separately for each target.
