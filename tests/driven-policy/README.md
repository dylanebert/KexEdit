# Driven policy checks

From the repository root:

```sh
timeout 5s bun test tests/driven-policy/reference.test.ts
timeout 15s bun test ./tests/driven-policy/native.check.ts
```

Both checks use the same independent fixtures: exact straight-line states and
accepted inputs, analytic helix states, and exact geometry diagnostics. The
reference check reads the unpacked TypeScript history. The native check builds a
release example with `policy-test` and traces the accepted f64 inputs and states.
The production WASM build does not enable that feature.

For the target-capture negative control, temporarily set the acceleration to zero
on intent index 1 in `src/trajectory/policies.ts:driven` when the gap would require
reduced acceleration. Run
`timeout 5s bun test oracle/rust-core/policy.test.ts -t 'off-grid driven target'`.
The `off-grid ramp` must fail at row 2 (expected Z −3.625, got −3.5), before
the deferred capture on intent index 2. Restore the reference after the check.
