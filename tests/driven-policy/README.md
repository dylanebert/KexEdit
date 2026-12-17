# Native motion policy checks

From the repository root:

```sh
timeout 5s bun test tests/driven-policy/reference.test.ts
timeout 20s bun test ./tests/driven-policy/native.check.ts ./tests/driven-policy/reference.test.ts \
  ./oracle/rust-core/policy.test.ts ./oracle/rust-core/documents.test.ts ./src/trajectory/policies.test.ts
```

The reference and native checks share independent fixtures for accepted inputs
and states, including straight motion, helices and force-driven circular arcs.
They also compare exact force refusals and geometry diagnostics. The reference
check reads the unpacked TypeScript history; the native check builds a release
example with `policy-test`. The production WASM build does not enable that feature.
The pinned document oracle checks that nonfinite refusal payloads are evaluation
errors, not serialized physical verdicts.

For the target-capture negative control, temporarily set the acceleration to zero
on intent index 1 in `src/trajectory/policies.ts:driven` when the gap would require
reduced acceleration. Run
`timeout 5s bun test oracle/rust-core/policy.test.ts -t 'off-grid driven target'`.
The `off-grid ramp` must fail at row 2 (expected Z −3.625, got −3.5), before
the deferred capture on intent index 2. Restore the reference after the check.

For the force negative control, temporarily report `tick + 1` in the Rust
force refusal and run:

```sh
timeout 5s bun test ./tests/driven-policy/native.check.ts -t 'force refusal after accepted prefix'
```

It must fail at `refusal.tick` with `expected 1, got 2`. Restore the tick before
the wider check.

`free-prefix.json` records unpacked histories and refusals from `policies.run`
at reference pin `bcadf86277e53c6a4e93072bcd96c33810129f5c`, captured before the
Rust port. `"-0"` preserves signed zero. The banking cases also check independent
per-tick and cumulative work; matching the pin alone does not prove energy balance.

For the free-motion negative control, temporarily replace `const C = g * offset`
with `const C = 0` in `src/trajectory/policies.ts:freeRoll` and run:

```sh
timeout 5s bun test ./tests/driven-policy/reference.test.ts -t 'banking work with rail -1.5'
```

The first tick must fail at `work balance` with a discrepancy of about
0.0468 J/kg. Restore the reference before running the wider check.

The Coulomb threshold cases pin the Bun/Linux result at the threshold and
at its adjacent binary64 friction values. The lower neighbor must still
advance with positive speed. Run those cases alone with:

```sh
timeout 5s bun test ./tests/driven-policy/native.check.ts ./tests/driven-policy/reference.test.ts -t 'Coulomb threshold'
```

This pins a host result, not a guarantee that every JavaScript engine rounds
`Math.hypot` identically.
