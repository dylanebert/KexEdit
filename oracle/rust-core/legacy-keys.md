# Legacy key sampling (native only)

The sampler accepts decoded, ordered keys for one span. It does not derive
transition keys, validate documents, build regions, or run motion. It lives in
`src/authoring/legacy_keys.rs`; the native test imports it directly rather than
through the shared kernel. The span
caller owns `[start, end)` and may supply an end-only interpolation key.

`legacy-key-reference.tsv` was captured before the Rust port from
`bcadf86277e53c6a4e93072bcd96c33810129f5c`. The capture script extracts the
private sampler and its helpers directly from that revision. From the repo root:

```sh
# Deliberately red: returns the key's value instead of an interior pin's.
timeout 5s bun oracle/rust-core/capture-legacy-keys.ts --wrong-pin
# Regenerate the reference to stdout (do not capture from Rust).
timeout 5s bun oracle/rust-core/capture-legacy-keys.ts
# Compare native values and diagnostics with the reference and closed forms.
timeout 15s cargo test --locked --release --manifest-path src/trajectory/kernel/Cargo.toml \
  --features policy-test --test legacy_keys
```

The negative control must fail with `pins tick 6: expected -0, got 0`.
For the cursor handoff control, delete `self.pin = 0` when advancing keys in
`src/authoring/legacy_keys.rs` and run the same native test without `--release`
under `timeout 5s`. It must fail at `consecutive pinned keys tick 6`:
expected `-0`, got `+0`. Restore the reset before the release comparison.

## Independent expectations

`legacy-key-cases.tsv` records the analytic value and absolute rounding budget
for each sample. Zero budgets compare bits, including signed zero. Coefficients,
values and fractions in the ordinary exact cases are small dyadics, so the
intermediate operations in the blends remain representable. The large-tick
case subtracts integer ticks before forming a dyadic ratio. The opposite
extremes case cancels equal half magnitudes; computing the difference first
would overflow. In the pinned overflow case the chord equals `-MAX`, and the
seed correction is `2·MAX·(1/256 − 1/32)`, enough to overflow the final sum.
The exact pin following it still returns `-MAX`.

- Linear uses the integer tick's fraction of the interval; cubic progresses
  by `3u² − 2u³`. At `u = 1/4`, smooth progress is `5/32` and bias ±1 adds
  `±27/256`.
- For the unpinned quartic at `u = 1/4`, the Bernstein weights scaled by 256
  are `[81, 108, 54, 12, 1]`. Dotting these with the authored controls gives
  74.5 for a span going from 0 to 256.
- For the pinned case the seed is `u⁴`. The pin chord values at ticks 4, 7, 9
  are 0, 6, 14. Subtract the average of the fourth powers at the enclosing
  endpoints from the fourth power at the sample and multiply by 16. The
  corrections are `−7/16`, `−151/256`, and `−295/256`, respectively. A
  chord-only implementation can pass every exact pin but fails these samples.
- For consecutive pinned keys, tick 3 advances past the first key's only pin.
  It has chord 10 and correction `16·(81/256 − 17/32) = −55/16`.
  Tick 4 owns the second key's exact value, 16. Tick 6 must hit the second
  key's `−0` pin with the reset cursor. Tick 7 has chord 16 and the same
  `−55/16` correction as tick 3.
- The non-dyadic case has exact value `8/27` (`7/27` smooth plus `1/27` bias).
  With binary64 unit roundoff `e = 2^-53`, the rounded `u = 1/3` differs by at
  most `e/3`. The cubic-plus-bias derivative is bounded by 2 in `[0,1]`.
  Near `u = 1/3` (`1/4 < u < 1/2`), the square's rounding contributes at
  most `3e/4` after scaling; the subtraction's error is at most `2e`, scaled
  by `u² < 1/4`. The smoothstep product rounds below 1. On the bias side, the rounding in
  `1−u`, the product, square and multiplication by `3/4` contributes less
  than `4e` in total, since the product is at most `1/4`. The sum rounds
  below 1, and the decimal analytic value is within `e` of the exact rational.
  `16e = 2^-49` covers these errors; the pinned-vs-native bound is twice that
  for two independently rounded results.
