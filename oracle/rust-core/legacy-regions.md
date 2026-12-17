# Decoded v1–v2 regions (native only)

The external native driver compiles `src/authoring/legacy_regions.rs` with
`legacy_keys.rs` and calls the shared prescription resolver. The kernel does
not import the compatibility utility. This check does not cover document
parsing in Rust, motion, or WASM.

`legacy-region-reference.tsv` was captured before the port from inventory pin
`bcadf86277e53c6a4e93072bcd96c33810129f5c`. From the repository root:

```sh
pin=$(mktemp -d)
git archive bcadf86277e53c6a4e93072bcd96c33810129f5c | tar -x -C "$pin"
ln -s "$PWD/node_modules" "$pin/node_modules"
# Deliberately red: target still holds at 12, but the first speed region ends too late.
timeout 5s bun oracle/rust-core/capture-legacy-regions.ts "$pin" --no-speed-split
# Verify the unmodified pin against the checked-in reference.
timeout 5s bun oracle/rust-core/capture-legacy-regions.ts "$pin" | diff - oracle/rust-core/legacy-region-reference.tsv
# Compare the native candidate, not a new capture.
timeout 20s bash oracle/rust-core/check-legacy-regions.sh
```

The control must report `v1-spans speed region at tick 0: expected first
boundary 3, got 6`. Target samples alone cannot reveal that omission. The v1
split at tick 8 is required even though both the limit values and target slope
are unchanged there. A key at the exclusive span end supplies an interpolation
endpoint but not a tick; the next span owns the seam.

The comparison is exact: region count and order, lane, quantity, bounds,
scalar versus per-tick representation, values and per-tick acceleration
limits, then every intent field at every owned tick. The fixtures use small
values and quarter-step linear, cubic and quartic transitions. The v1
acceleration ramp rises by 2 per tick; thirds in the interpolation progress
round to the exact integer samples with the stage 1 blend. Signed zero is
compared explicitly. V2 tests that a final linear key still holds before a
transition, a subsequent transition starts from the previous destination,
roll and speed have independent seams, and a limit edge on a transition edge
does not create an empty region. The limit at tick 12 splits a pinned quartic
without restarting its interpolation.
