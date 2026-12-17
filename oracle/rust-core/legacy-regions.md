# Decoded v1–v4 regions

The external native driver compiles `src/authoring/legacy_regions.rs` with
`legacy_keys.rs` and calls the shared prescription resolver. The kernel does
not import the compatibility utility. The v3/v4 check also exercises single
policy steps, not a composed march. Neither check covers Rust document parsing,
packed publication or WASM.

## V1 and v2 keys and transitions

The original rows in `legacy-region-reference.tsv` were captured before the
port from inventory pin `bcadf86277e53c6a4e93072bcd96c33810129f5c`. The release
stage added the overflow diagnostic from the same pin. From the repository root:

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

## V3 body rates and V4 handoffs

`legacy-span-reference.tsv` was captured from the same pin before mapping
v3/v4 in Rust. Using the unpacked `pin` from above:

```sh
# Deliberately red: no values change, but the geometry unit tags do.
timeout 5s bun oracle/rust-core/capture-legacy-spans.ts "$pin" --swap-units
# Compare the unmodified pin, then the native candidate, to the frozen reference.
set -o pipefail
timeout 5s bun oracle/rust-core/capture-legacy-spans.ts "$pin" | diff - oracle/rust-core/legacy-span-reference.tsv
timeout 15s bash oracle/rust-core/check-legacy-regions.sh
```

The unit control must report `v4-both-seams pitch tick 2: expected
pitchRadPerMeter, got pitchRadPerSecond`. The same swap in the Rust geometry
mapping must fail on the pitch region `[2,5)` before policy runs.

The comparison requires exact quantities, half-open bounds, scalar samples
(including signed zero), and one ride-wide speed region with the authored
energy. Every tick's intent is checked, including forces to geometry at tick
2 and geometry to forces at tick 5. Roll keeps the same number across both
seams but changes units. At the policy boundary, body rates are independent of
speed; the geometry values produce `[2,-1,4]` rad/s at 16 m/s and
`[1,-0.5,2]` rad/s at 8 m/s, exactly. The same resolved geometry is rejected
by the policy when off target or free, not by region building or resolution.

## Release native and WASM

Bun loads the release cdylib by FFI and instantiates the release
`wasm32-unknown-unknown` module. The oracle crate owns the legacy field
transport and imports the outer authoring code; the shared kernel imports
neither. The host sends decoded keys, transitions, constant spans, energy and
initial motion fields, never sampled regions or intents. Each target builds
and resolves the entire ride, then marches those Rust intents. Build, load or
execution failures fail the check; there is no TypeScript sampler or policy
fallback.

The release checks compare every region and intent exactly, including signed
zero, and require the exact v2 sampling-overflow and v4 free-geometry policy
diagnostics. The pinned motion rows include every accepted input and state,
plus verdict and structured refusal. Capture from the unpacked pin:

```sh
{
  bun oracle/rust-core/capture-legacy-regions.ts "$pin" --motion &&
  bun oracle/rust-core/capture-legacy-spans.ts "$pin" --motion
} | diff - oracle/rust-core/legacy-motion-reference.jsonl
```

The fixed motion parity bounds allow binary64 rounding and different trig
implementations over at most 26 ticks: `2^-36` absolute for scalar components
and `2^-40` for quaternion chord error without normalization. They are not
physical accuracy bounds. Independent controls also check exact accepted v3
rates and v4 cruise conversion, and one accepted reverse tick at `+1 m/s²`,
with signed distance `(-5 - 4.99)/200` m within `2^-53`. That ride refuses at
tick 1. All 26 intents must still resolve. Doubling the authored roll
transition destination changes the interior tick-3 sample and intent from
`0.3125` to `0.625` without changing the refused trace.

```sh
timeout 10s bun test ./oracle/rust-core/legacy-targets.check.ts -t 'interior perturbation'
timeout 60s bash -c 'bash oracle/rust-core/check-legacy-regions.sh &&
  bun test ./oracle/rust-core/legacy-targets.check.ts ./oracle/rust-core/shaped-targets.check.ts \
    ./oracle/rust-core/regions-targets.check.ts ./oracle/rust-core/policy-targets.check.ts \
    ./oracle/rust-core/execution.test.ts'
```

This qualifies the oracle release targets, not legacy dispatch in production.
It does not qualify saved-document parsing, edits, undo, packed publication
or queries from the legacy Rust trace, or browser execution.
