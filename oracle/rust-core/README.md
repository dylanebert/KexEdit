# Rust core qualification

Reference: `bcadf86277e53c6a4e93072bcd96c33810129f5c`. The pinned corpus below does not require the Rust toolchain or exercise a browser or GPU. Run the separate release policy checks to qualify the Rust port.

From the repository root, run in this order. To reproduce the original reference-only result, run from the pinned revision.

```sh
timeout 10s bun test oracle/rust-core/perturb.test.ts
timeout 60s bun test oracle/rust-core src/authoring src/trajectory src/path \
  src/presentation.test.ts --path-ignore-patterns '**/*.gpu.test.ts'
```

The first test run proves the comparisons reject a wrong refusal tick, lost signed zero, changed canonical or packed byte, out-of-bound scalar, lost roll, and a change in quaternion magnitude that normalization alone would hide. Each perturbation must identify the case and field; a sign flip alone must pass the geometric comparison. The wider run adds real producers, authored inputs, both marches, publication and queries. The adapter corpus checks both RK4 convergence and [absolute endpoint bounds](convergence.md) on unpacked resolved-march boundaries. Pinned source-side smoke thresholds do not become cross-target tolerances.

## Motion source precision

The release motion check compares accepted binary64 inputs with the pin. To
prove that comparison detects rounding without changing the packed policy
prefix, run the isolated control on demand from the repository root:

```sh
timeout 5s bun test ./oracle/rust-core/motion-input-precision.control.ts
```

The control builds a mutant in a temporary directory and requires the first
mismatch at `input[0].omega[0]`. Routine kernel checks do not build the mutant.

## Release motion evaluation

```sh
timeout 10s bun test ./oracle/rust-core/motion-execution-stream.control.ts
timeout 60s bun test ./oracle/rust-core/motion-execution.check.ts ./oracle/rust-core/motion.test.ts
```

The on-demand mutation changes only a reserved word in the WASM execution
stream; the comparison must name WASM, the execution stream, and tick 1. The
release suite calls `motion::evaluate` in native and import-free WASM builds.
It checks both packed streams, accepted inputs, refusal, diagnostics, handle
presence and published paths against the [pins](../../docs/rust-core-inventory.md#motion-and-publication).
After each edit it compares the resumed result with a separate same-target
handle forced to march from tick zero. Both targets also run the shared analytic
motion cases. This check ends at publication; separate observation, placement and saved-ride release checks are mapped in the [release audit](../../docs/rust-core-audit.md).

The capacity control is separate and on demand:
`timeout 5s bun test ./oracle/rust-core/motion-execution-capacity.control.ts`.
Sizing from the solved prefix must reject an append the authored capacity
permits. To verify the unchanged browser artifact, run
`bun test ./oracle/rust-core/motion-source.check.ts`.

## Native packed policy prefix

`packed-reference.jsonl` records the header and every Float32 bit pattern from
`policies.run` at the pin, or the exact error for empty intents and Float32
packing overflow. To recapture, copy `capture-packed.ts` and
`packed-cases.ts` into `oracle/rust-core/` in a checkout of the pin with its
locked dependencies, then run `bun oracle/rust-core/capture-packed.ts` there.

Run `bash oracle/rust-core/check-packed.sh` from the repository root. The first
release build shifts attribution without changing the states and must report
`native changing: tick 1 lane omega` within 5 seconds. A second isolated build
swaps the distinct friction and drag header fields and must report a header
mismatch within 5 seconds. The candidate suite, `bun test ./oracle/rust-core/packed-native.check.ts`,
builds its own release producer and compares the header, native row layout
against the TypeGPU schema, and every packed word within 20 seconds. These fixtures do not qualify WASM
publication or browser execution capacity.

## Publication validation

`publication-validation-reference.jsonl` records exact `readTrajectory`
outcomes at the inventory pin. Copy `capture-publication-validation.ts` and
`packed-cases.ts` into the pinned checkout and run
`bun oracle/rust-core/capture-publication-validation.ts` to recapture. The
transport preserves raw Float32 words; unknown verdicts, negative/fractional
counts and values other than a Float32 stream are not Rust inputs.

Run `bash oracle/rust-core/check-publication-validation.sh` from the repository
root. A release publisher with stale end-tick metadata must report the exact
`endTick` diagnostic within 5 seconds. A second isolated mutation ignores the
first reserved lane and must fail the `[3, 0]` case while still rejecting
`[0, -2]`, also within 5 seconds. Then native and standalone WASM validate
the same malformed and valid prefixes in release, including each target's
slice limit and multiplication overflow without large allocations, under a
20-second limit.

Run the clean suites directly with
`bun test ./oracle/rust-core/{packed-native,publication-validation}.check.ts`.
They use Cargo's normal build cache and are excluded from ordinary Bun discovery.

## Native unique JSON reader

`json-envelope-reference.jsonl` records decoded values and duplicate or malformed
outcomes from the pin. Numbers are compared by binary64 bits and strings by
UTF-16 units. The value comparison sorts object members; duplicate cases check
which member wins in source order, and a separate Rust assertion checks stored
entry order.

To recapture, extract `src/authoring/json-members.ts` from the pin into a
temporary file and pass its path to `bun oracle/rust-core/capture-json-envelope.ts`.
For the precedence control, move the `let value` declaration and entire
`JSON.parse` try/catch block in a temporary copy of that file to just before
`return value`. Within 5 seconds, capture only `syntax-before-duplicate` by
passing it after the mutated file path. Comparing that line to the fixture must
fail: the mutation reports duplicate `root.x` instead of malformed JSON.

```sh
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml --test json_envelope
```

This checks the reader before file revision or motion version dispatch. It
neither runs WASM nor changes which decoder production consumers use.

## Native file envelope

`file-envelope-reference.jsonl` captures the pin at the entrance to each motion
schema: six legacy and six stamped files, plus successful and rejected edge
cases. The capture executes the pin's envelope and version switch with schema
readers replaced by field recorders. It compares the exact diagnostic or the
revision, selected motion version and all remaining decoded fields (using the
same number and string encoding as the unique JSON reader).

```sh
pin=$(mktemp -d)
git archive bcadf86277e53c6a4e93072bcd96c33810129f5c src/authoring | tar -x -C "$pin"
bun oracle/rust-core/capture-file-envelope.ts "$pin" > "$pin/file-envelope-reference.jsonl"
diff -u oracle/rust-core/file-envelope-reference.jsonl "$pin/file-envelope-reference.jsonl"
rm -rf "$pin"
```

For the negative control, move the `track` rejection in
`src/authoring/rust/src/envelope.rs` after the file revision check. The first
command must fail at `track-before-revision-and-version`: it reports an
unsupported file revision instead of rejecting Kex2D. Restore the check order,
rerun the first command, then run the whole suite:

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test json_envelope file_envelope_precedence -- --exact
timeout 15s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml --test json_envelope
```

This checks dispatch in the native test profile and asserts that removing the
stamp preserves source order.

## Release file envelope

With `wasm32-unknown-unknown` installed, run from the repository root:

```sh
timeout 10s bun test ./oracle/rust-core/envelope-targets.check.ts -t 'sign perturbation'
timeout 60s bun test ./oracle/rust-core/envelope-targets.check.ts
```

The first check feeds `-0` and then `0` to each release decoder. The comparison
against the pinned `-0` must reject the second reply and name the target and
`fields.sample`. The corpus adds malformed documents, escaped duplicates,
legacy and stamped files, and million-digit numbers in both preserved fields
and the motion version.

The driver reads fixture descriptions and decoder replies as JSON. It sends
original document bytes to native stdin and WASM linear memory without parsing
the document, and neither target falls back to a host decoder. The oracle
ends at schema selection; it does not qualify validation, canonical output,
or editing, and production callers still use the existing decoder.

## Release editable v5 documents

With `wasm32-unknown-unknown` installed, run from the repository root:

```sh
timeout 10s bun test ./oracle/rust-core/v5-targets.check.ts -t 'reply perturbation'
timeout 60s bun test ./oracle/rust-core/v5-targets.check.ts
```

The first check changes a validated signed-zero field and a canonical `.kex`
byte in each target's reply. The comparator must name the target and the field
or first differing byte offset. The full corpus checks the common-state and
lane-document cases, the numeric save fixture, and both first-drop file forms.
Each accepted document is compared against pinned fields and both canonical
outputs. Each target reopens its own output in both formats and repeats the
comparisons. Rejections must match the pinned UTF-16 diagnostic exactly.

Native reads the original UTF-8 bytes from stdin; standalone WASM reads them
from linear memory. The driver decodes fixture rows and reply metadata, but
neither parses the ride nor formats either output. Both writers' bytes follow
the reply header unchanged. The oracle does not exercise production callers,
other schemas, editing, or solving.

To recapture `v5-save-reference.jsonl`, run
`bun oracle/rust-core/capture-v5-save.ts /absolute/pin` with the reference
revision above and its dependencies installed. Do not capture from the candidate.

## Native sampled v6 documents

Capture `sampled-document-reference.jsonl` with
`bun oracle/rust-core/capture-sampled-document.ts /absolute/pin` from the
inventory revision above with its dependencies installed. The corpus compares
validated fields by binary64 bits and first diagnostics by UTF-16 units. It
includes independently segmented lanes, scalar and vector acceleration limits,
competing errors, and declared sample counts above the WASM index limit.

`coverage-gap` shifts the second pitch region's start from tick 2 to tick 3.
For a negative control, temporarily report `start` instead of `cursor` in the
reader's contiguous-coverage diagnostic. The first command must fail at
`lanes.pitch[1].start`, showing expected tick 2 versus reported tick 3. Restore
`cursor`, rerun the first command, then run the native authoring suite:

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test sampled_document coverage_gap_keeps_lane_region_and_tick -- --exact
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
```

For canonical saving, capture `sampled-save-reference.jsonl` before changing
Rust with `bun oracle/rust-core/capture-sampled-save.ts /absolute/pin`. It records
both outputs for every accepted sampled case and checks pinned reopens against
the recorded fields.

For the writer negative control, temporarily emit the first number as a scalar
when a multi-entry `PerTick` limit has identical bits throughout. The narrow
check must report `stamped-geometric-and-equal-vector`, byte offset 1332
(zero-based), expected `[` and got `-`. Restore the vector branch and run in order:

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test sampled_document equal_vector_keeps_canonical_bytes -- --exact
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
```

The wider suite compares stamped and unmarked bytes with the pin, reopens each
format and checks field bits and both resaves, and checks the shared writer
against the v5 corpus. These checks cover the native test profile, not release
WASM or motion resolution. Production callers still use the existing path.

## Release sampled v6 documents

With `wasm32-unknown-unknown` installed, run from the repository root:

```sh
timeout 10s bun test ./oracle/rust-core/v6-targets.check.ts -t 'reply perturbation'
timeout 60s bun test ./oracle/rust-core/v6-targets.check.ts
```

The first check replaces the first speed region's equal limit vector with a
scalar in each target's decoded reply. It also changes the vector's opening
byte in the stamped output. The comparator must name the target and
`fields.lanes.speed.0.accelerationLimit` or `.kex byte offset 1332`.

The corpus sends the original UTF-8 text through native stdin and standalone
WASM linear memory. The host parses fixture rows and reply headers only. Each
accepted reply must match the pinned fields by binary64 bits and both canonical
outputs byte for byte. Each target reopens its own raw bytes in both formats
and repeats those comparisons. Rejections match the pinned UTF-16 diagnostics,
including unsafe ticks, the maximum safe declared length, and a sample count
that would match the actual array length if truncated to 32 bits. These checks
do not exercise motion resolution or production callers.

## Native prescription regions

`region-cases.ts` supplies normalized lanes directly, without document parsing or
motion. `region-reference.json` records every intent or the exact diagnostic
from the pin above; the string `"-0"` encodes negative zero. To reproduce the
capture, run `bun oracle/rust-core/capture-regions.ts /absolute/pin/src/authoring/prescriptions.ts`
from this tree. Do not capture from the candidate.

For the negative control, in the reference worktree change `valueAt` to read
`region.values[tick]` instead of `region.values[tick - region.start]`. Run:

```sh
KEX_REGION_REFERENCE=/absolute/pin/src/authoring/prescriptions.ts \
  timeout 5s bun test ./oracle/rust-core/regions-reference.test.ts -t 'staggered seams'
```

It must fail at `tick 1.shape.normal: expected -0, got 2`. Restore the pin before
running the comparison:

```sh
KEX_REGION_REFERENCE=/absolute/pin/src/authoring/prescriptions.ts \
  timeout 15s bun test ./oracle/rust-core/regions-native.check.ts ./oracle/rust-core/regions-reference.test.ts
```

To test acceleration-limit signed zero, temporarily add `+ 0.0` only to
`accel.at(offset)` in the Rust resolver's driven intent. Run:

```sh
timeout 5s bun test ./oracle/rust-core/regions-native.check.ts -t 'staggered seams'
```

Apply the change separately to `Samples::PerTick` and `Samples::Scalar` limits.
The failures must name `tick 3.energy.accel` and `tick 8.energy.accel`,
respectively, with `expected -0, got 0`. Restore the resolver afterward.

The native driver compares every intent field, including signed zero, and checks
which error wins when several lanes are invalid. The reference prefix check
confirms that motion would refuse at tick zero, while resolution still reports
the missing speed prescription at tick two. This check does not run WASM or
compose the Rust resolver with the policy march.

## Release prescription regions and policy composition

With Rust and the `wasm32-unknown-unknown` target installed, run in order:

```sh
timeout 10s bun test ./oracle/rust-core/regions-targets.check.ts -t 'intent perturbation'
timeout 60s bun test ./oracle/rust-core/regions-targets.check.ts \
  ./oracle/rust-core/policy-targets.check.ts ./oracle/rust-core/execution.test.ts
```

Both release targets resolve the same normalized lanes against the pinned
intent and error corpus. The oracle ABI passes the Rust intents directly to
the Rust policy after resolution succeeds; TypeScript only transports inputs
and compares outputs. The negative controls change a per-tick limit at tick 3
and a scalar limit starting at tick 8 from `-0` to `0`. The full motion trace
still refuses at tick 0, but the intent comparison must name the target, tick
and `energy.accel`. The invalid suffix case reports a missing speed prescription
at tick 2 even though its valid prefix refuses at tick 0.

Composition checks compare traces to independent motion fixtures. The 256 MiB
capacity check separately exercises the shipped browser module, not the oracle
module. Neither check qualifies document parsing, browser rendering, or packed
publication of the composed Rust trace.

## Native legacy v1 document reader

`legacy-v1-cases.jsonl` feeds original JSON text to the native authoring reader.
The reference records authored double bits, list order, optional field presence,
and exact UTF-16 diagnostics. Cases include competing failures and a span seam
with different values on either side. The key at a span's end owns no tick, but
it can shape the preceding interval and must be preserved.

To recapture, extract `src` from `bcadf86277e53c6a4e93072bcd96c33810129f5c` and
make the repository's `node_modules` available to that tree. Run
`bun oracle/rust-core/capture-legacy-v1.ts /absolute/pin`.

Run the focused check first. For the negative control, change `time > end` to
`time >= end` in `src/authoring/rust/src/legacy_document.rs`: the focused check
must report rejection at `spans[0].normal[1].tick`. Restore the code before
checking the full native authoring suite.

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test legacy_document preserves_legal_end_key -- --exact
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
```

This check does not exercise sampling, saving, or WASM.

## Native legacy v2 document reader

`legacy-v2-cases.jsonl` feeds original text through the envelope and v2 reader.
The test compares both transition lists, authored double bits, member presence,
and exact UTF-16 diagnostics, including key and interpolation conflicts. Recapture
against the same pin with `bun oracle/rust-core/capture-legacy-v2.ts /absolute/pin`.

For the negative control, change `start <= previous_end` to `start < previous_end`
in a separate source tree and use a separate `CARGO_TARGET_DIR`. The focused
check must name `targetTransitions[1]` and report acceptance instead of the
expected rejection. Run the full authoring suite on the unmodified tree.

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test legacy_document rejects_shared_transition_endpoint -- --exact
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
```

These checks do not exercise sampling, saving, or WASM.

## Native legacy v3 and v4 document readers

`legacy-v3-v4-cases.jsonl` compares original file text against pinned authored
fields by binary64 bits and rejections by exact UTF-16 diagnostics. It covers
body rates, force–geometry–force handoffs, ride-wide free and driven energy,
and competing schema errors. A geometry span with free energy is accepted by
the reader; geometry's driven-cruise restriction belongs to motion evaluation.
Recapture with `bun oracle/rust-core/capture-legacy-v3-v4.ts /absolute/pin`.

In a separate source tree and with a separate `CARGO_TARGET_DIR`, return
`HandoffParameters::Forces` from the geometry branch while retaining the same
three numeric values. The focused check must report
`v4-handoffs: spans[1].definition: expected geometry, got forces`.
Then run the focused and full native checks on the unmodified candidate:

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test legacy_document preserves_handoff_definitions -- --exact
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
```

These checks validate documents only; they do not exercise motion, saving, or WASM.

## Native legacy v1–v4 saving

Capture `legacy-save-reference.jsonl` from the inventory pin before changing
Rust: `bun oracle/rust-core/capture-legacy-save.ts /absolute/pin`. It records
stamped and unmarked bytes for every accepted legacy document case and checks
both pinned reopens against the captured field bits and optional members.

For the negative control, in a separate source tree and `CARGO_TARGET_DIR`,
write `rollTransitions: []` when the v2 document has no roll list. The focused
check must report `v2/absent-roll Stamped` at zero-based byte offset 1138:
expected a newline, got a comma. Run the focused check and then the full suite
on the unmodified candidate:

```sh
timeout 5s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml \
  --test legacy_document absent_and_empty_roll_keep_distinct_bytes -- --exact
timeout 20s cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
```

The full suite compares both outputs with the pin, reopens each format and
checks its schema, file revision, exact authored fields, and both resaves. It
also runs the existing v5 and v6 writer corpora. This covers native tests only,
not release targets, motion evaluation, or production callers.

## Release legacy v1–v4 documents

With `wasm32-unknown-unknown` installed, run from the repository root:

```sh
timeout 10s bun test ./oracle/rust-core/legacy-document-targets.check.ts -t 'reply perturbation'
timeout 60s bun test ./oracle/rust-core/legacy-document-targets.check.ts
```

The focused check changes the legal end key's signed-zero field and one byte
in each of the target's two outputs. It requires the target and field path or
zero-based byte offset (497 for `.kex`, 485 for `.ride.json`). To check for a
WASM-only regression, normalize zero key values in the legacy span writer
only on WASM, in a separate source tree and `CARGO_TARGET_DIR`. The native
check should pass and WASM should fail at `.kex` offset 497.

The corpus sends the original v1–v4 text through native stdin and WASM linear
memory. The host decodes fixture rows and reply headers, not ride documents;
it forwards each writer's bytes unchanged to the same target to reopen. Each
accepted case and both reopens must match the pinned authored fields and both
canonical outputs. Rejected cases must match the pinned UTF-16 diagnostics.
This checks document compatibility, not editing, solving, or production callers.

## Release v5 edits

With `wasm32-unknown-unknown` installed, run from the repository root:

```sh
timeout 10s bun test ./oracle/rust-core/edit-targets.check.ts -t 'inverse perturbation'
timeout 60s bun test ./oracle/rust-core/edit-targets.check.ts
```

Both targets decode raw ride and op text, apply in memory, and return canonical
`.kex` text and the serialized inverse. The driver sends each target its own
edited text and inverse for undo. Refusals after opening a v5 ride must return
its unchanged canonical text, with neither edited text nor an inverse. The
batch pins come from `capture-edit-batches.ts`; `capture-edit-raw.ts` pins the
raw-input cases through the reference verb. Both capture against the inventory
pin, not the working tree.

The focused case changes only the inverse's signed zero and requires the
target and `inverse.0.oi.0` in the failure. A target-side control can disable
signed-zero serialization in `serialize_edit_inverse` on WASM only; use a
separate source tree and `CARGO_TARGET_DIR`. Native should pass and WASM should
fail on the same field, after matching the edited bytes.

The dispatch validates the selected ride schema before checking v5 eligibility
or reading operations. File replacement, history and production clients are
outside this qualification.

Malformed operation JSON is the only diagnostic exception to the pin. The
pin records rejection and unchanged bytes; both release targets must report
`ops: malformed JSON at line N, column M` using the Rust parser's location.
The fixtures specify exact locations, including column zero at EOF after a
newline. Malformed ride text and duplicate names still match the pin exactly.

## Native legacy key sampling

The [legacy key corpus](legacy-keys.md) compares the decoded-key sampler with
pinned values and independent interpolation formulas, without building regions.
The [legacy region corpus](legacy-regions.md) compares decoded v1–v4 regions
and resolved intents with the pin using an external native driver. Its release
checks also compose those decoded fields through the Rust policy on native and
WASM, and compare samples after a refusal.

## Release v5 shaped regions

The [shaped corpus](shaped-regions.md) qualifies decoded v5 sampling and Rust policy composition on release native and WASM, including intents after a physical refusal.

## Release default policies

From the repository root, with Rust and the `wasm32-unknown-unknown` target installed:

```sh
timeout 10s bun test ./oracle/rust-core/policy-targets.check.ts -t 'accepted-input perturbation'
timeout 60s bun test ./oracle/rust-core/policy-targets.check.ts \
  ./tests/driven-policy/reference.test.ts ./oracle/rust-core/execution.test.ts
```

Both release producers call the same Rust default policy. Bun calls the native shared library via FFI and instantiates the standalone test WASM module. Build, load and execution failures fail the oracle; neither target can fall back to TypeScript. The oracle compares the unpacked accepted inputs and states, verdict, refusal and diagnostic against the analytic and pinned [motion policy fixtures](../../tests/driven-policy/README.md), including the adjacent binary64 cases below, at and above the Coulomb threshold. The perturbation changes one accepted acceleration, not the verdict, and must report the target, tick and field.

The capacity check exercises the shipped browser module's shared-memory allocation in Bun: exact fit at 256 MiB and refusal of one additional pose slot. The policy test feature is not enabled in that module. These checks do not qualify browser rendering, document parsing or packed publication from the Rust policy.

## Release packed policy publication

Run `bash oracle/rust-core/check-publication-targets.sh` from the repository root
with Rust and `wasm32-unknown-unknown` installed. The 10-second check builds
isolated native and WASM release mutants that change only an interior packed
roll-rate lane. Both must match the full endpoint row and report the target,
tick and lane of the mismatch. The 60-second check uses the normal Cargo cache.

Bun calls the release native library via FFI and instantiates the release WASM
oracle directly. Both call `publication::publish` and copy its packed row bytes;
the host neither repacks the output nor falls back to TypeScript. The corpus
compares the complete header, refusal payload, TypeGPU layout and every lane
word against `publication-targets-reference.jsonl`. Independent driven-straight
and quarter-roll checks use closed forms. Entry, evaluation and publication
errors must leave row storage untouched, including overflow on an otherwise
publishable refusal. To recapture, copy `capture-publication-targets.ts`,
`publication-cases.ts` and `packed-cases.ts` to `oracle/rust-core/` at the inventory
pin and run `bun oracle/rust-core/capture-publication-targets.ts` there.

The corpus also runs the existing 256 MiB exact-fit and one-slot-over capacity
check on the shipped shared-memory browser module in Bun. It does not change
that module or qualify browser rendering, document-to-policy integration, or path
publication from the Rust policy.

## Resolved-input edits and restart

`restart-edit-reference.tsv` records the pinned `createRide` edit sequence.
Recapture with `bun oracle/rust-core/capture-restart-edits.ts /absolute/pin`
using a checkout of the inventory pin with dependencies installed. The
`march` cases record restart, initial speed, and the active input accelerations
read from packed ticks. The native test marches each recorded prefix.

```sh
timeout 5s cargo test --offline --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib execution::tests::full_precision_restart -- --exact
timeout 20s cargo test --offline --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib execution::tests
```

The sequence checks guard precedence, rejected direct edits, exact fit,
replacement shrink, and edits on either side of a chunk boundary. For nonempty
input, native `endTick` is `count - 1` (see the stale append exception below).
Extension keeps the caller's end reason. Failed replacements with a matching
endpoint clear the active rows but retain the prior endpoint and reason, as
at the pin; only rejected direct edits are required to preserve the rows.

For the rounded-checkpoint control, seed a nonzero restart from the packed
boundary tick's position, rotation, speed, and distance widened to f64. Run
`full_precision_restart` in a separate worktree with a separate Cargo target;
its first differing packed tick is 5 after restarting at tick 4. The native
sequence compares packed rows and f64 checkpoints against a fresh march after
each pass. It validates nonempty prefixes with the native trajectory reader.
### Release execution restart

From the repository root, with `wasm32-unknown-unknown` installed, run in order:

```sh
bash oracle/rust-core/check-execution-restart.sh rejected-edit
timeout 60s bun test ./oracle/rust-core/{execution-targets,publication-validation,motion-execution,path-targets}.check.ts
```

The first command gives the perturbation 10 seconds. It builds a temporary
kernel with its own Cargo target directories. An over-capacity edit at row zero
still rejects with unchanged bytes, but invalidates a clean chunk. Both targets
must report that the next march starts at chunk 0 and takes six steps instead
of starting at chunk 1 and taking two. Run the script without arguments for
the boundary control: forcing restart at chunk 2 instead of 1 must report tick
2048 as the first packed tick differing from fresh. A build error or timeout
does not count.

The release corpus calls Rust through native FFI and standalone WASM. In each
call Rust sets the resolved inputs, marches, edits, marches again, and compares
packed tick bits and all f64 checkpoint bits to a fresh march on that target.
Each edit must change the packed output first at its destination tick. The
transition counter observes actual calls to the integrator step: on the
5,000-row varying-acceleration fixture, row 3500 integrates 1,928 steps and
row 2047 integrates 3,976, versus 5,000 fresh. A full recomputation with the
right bytes and a plausible restart index still fails the work assertion.
The exact-fit append retains its stalled reason and publishes count 8 and
endTick 7; Bun passes the returned packed rows and metadata to `readTrajectory`.

The guard probes check exact diagnostics and precedence on a seeded publication,
retained bytes and generation, next restart and dirty range. A bad endpoint
leaves inputs active; an empty or oversized replacement with a matching endpoint
clears the active count but retains the last endpoint, reason and path. Both
release targets match the pin's immediate raw tick view: no ticks after failed
replacement, the full view after direct capacity refusal, and the old prefix
at the new count after valid shrink. Checkpoints and the published path are
untouched before march. An empty march clears checkpoints and a valid
replacement recovers. Reproduce the header and float-count capture with
`bun oracle/rust-core/capture-execution-views.ts /path/to/bcadf862`. Add
`lifecycle` to capture every visible word and the pending restart through first
set, exact-fit append, shrink/march/regrow, refusal, late restart and recovery.
The release check compares raw words exactly and repairs only the captured
stale append endpoint when comparing Rust metadata.

The overflow probe passes a finite `1e40` speed through direct path execution
at `1e40` Hz: one metre of travel publishes a path, the raw rows expose infinite
packed speeds, and the separate validator rejects tick 0. The logical layout
checks exercise the same sizing function as motion evaluation, at an exact
page-rounded limit and the next pose chunk, and at the last fitting stationary
authored length and first excess. They do not allocate the layout or establish
physical browser memory use. None of these checks measures wall-clock speedup.

## Resolved path passes

`path-pass-reference.tsv` captures `createRide` at the inventory pin, including
unpublished reads, missing initial state and rows, exact fit, one pose over,
retained publication, recovery and a stationary path. Recapture with
`bun oracle/rust-core/capture-path-pass.ts /absolute/pin`. The native test reads
this same sequence and compares diagnostics, generation, headers and packed
pose bytes. The overflow fixture also checks that the march reached the edited
endpoint even though publication was rejected.

```bash
bash oracle/rust-core/check-path-pass-retention.sh # isolated mutant, 5 s
timeout 20s bash -ec 'cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test && bun test ./oracle/rust-core/execution.test.ts'
```

`path-dirty-reference.tsv` captures first publication, edits on either side of
chunk 1's tick boundary, a repeated pass, shrink and regrowth, a separate march,
and failure and recovery. Recapture with
`bun oracle/rust-core/capture-path-dirty.ts /absolute/pin`. The native test
compares ranges and packed bytes with the capture, checks successful paths
against a fresh native solve, and compares successive publications pose by pose
(including removed poses). Run `bash oracle/rust-core/check-path-dirty.sh` first:
the isolated 5 s mutation omits removed chunks and must identify shrink's first
uncovered pose (pose 4). Then run the 20 s check above.

Publication discrepancies for release qualification (stage 3):

- After a separate march and after overflow recovery, the pin reports dirty
  ranges `[3, 4)` and `[2, 4)` respectively, missing changed pose 5 in chunk 1.
  Rust keeps the actual march restart (3 and 2) but reports `[1, 4)` in both
  cases, based on the earliest edit since the last successful publication.
- Two successive infinite packed distances make the travel delta NaN. The pin
  advances the generation, publishes a NaN count that `path()` cannot read,
  and reports NaN as the dirty end on the next successful pass. Rust returns
  `ride resample: invalid distance` and retains the readable generation, header,
  and bytes. The next success advances from the retained generation and uses
  its valid count for the dirty end.

Release qualification replays both sequences through Rust `PathExecution` in
native and standalone WASM builds. The test transport only dispatches operations
and returns metadata, diagnostics and pose bytes; it does not publish a path.
The checks compare the pin (with the exceptions above), verify retained reads,
and compare each successful publication with a fresh solve on the same target.

```bash
bash oracle/rust-core/check-path-release.sh # isolated retained-byte mutant, 10 s
timeout 60s bun test ./oracle/rust-core/path-targets.check.ts
```

The `read` cases replay `path-read-reference.tsv`, captured with
`bun oracle/rust-core/capture-path-read.ts /path/to/bcadf862`. The stationary
zero frame must publish before the validated read refuses; the raw read still
returns the same generation. The edge frames have packed norms that round to
`1 ± 1e-4`; their neighbors change just one binary32 component. A late yaw
edit leaves poses 0–2 readable and makes poses 3–4 invalid; the read reports
pose 3, and repairing the edit restores the original pose bytes in a new
generation. As a negative control, delegating `path()` directly to `raw_path()`
in an isolated kernel copy fails `zero-read` on both release targets.

The kernel tier selects the release suite explicitly; ordinary `bun test`
discovery excludes it. This does not qualify the shipped browser WASM or
integrated editing and rendering.

## Asset placement

`placement-reference.jsonl` records `stationsAtTicks` and `pathOffsetPose` at
`bcadf862`. With dependencies installed, replay the capture and compare bytes:

```bash
(set -o pipefail; bash oracle/rust-core/capture-placement.sh | cmp - oracle/rust-core/placement-reference.jsonl)
timeout 20s bun test ./oracle/rust-core/placement-native.check.ts
```

The capture script runs the fixture inputs in a disposable archive of the pin.
It adds only an export to the archived `stationsAtTicks`; neither function is
loaded from the candidate. The native example check compares the pin and
independent geometry.

For the backing-direction negative control, build `place_assets` in a disposable kernel copy with
`(0, s * directions[0])` changed to `(0, s)` in `sample_station`. Run the
filtered test against that executable; the backing rear axle must fail on
`analytic.position.z` (expected `-0.5`, got `0.5`).

```bash
KEXEDIT_PLACEMENT_NATIVE_BINARY=/absolute/path/to/mutant/place_assets \
  timeout 5s bun test ./oracle/rust-core/placement-native.check.ts -t 'backing rear axle'
```

The release suite passes packed poses, ticks and query inputs to the same Rust
query in a native shared library and a standalone WASM module instantiated
without imports. It checks traversal and station exactly, and compares position
and all three rotated axes with the pin and independent straight/helix geometry.
Quaternion sign is immaterial. The helix inputs are rounded analytic knots, so
the placement bound includes chord and packing error, not march or Hermite error.
This does not qualify the shipped browser WASM, editor integration or physical
train motion.

For a frame-only negative control, copy the kernel sources to a disposable
directory. In `placement.rs:place_asset`, replace only the returned `q` with
`[0.0, 0.0, core::f64::consts::FRAC_1_SQRT_2, core::f64::consts::FRAC_1_SQRT_2]`,
leaving the position and offset calculation intact. The isolated run must fail
at `wasm straight/short-final station 2.125 m analytic.up.x`: a quarter-roll
leaves the forward axis unchanged. Then run the full corpus on both clean targets:

```bash
KEXEDIT_PLACEMENT_MUTANT=/absolute/path/to/copied/kernel \
  timeout 10s bun test ./oracle/rust-core/placement-targets.check.ts
timeout 60s bun test ./oracle/rust-core/placement-targets.check.ts
```

## Release observations

The reference and displaced observation pins supply solved f32 prefixes to a
native release library and standalone release WASM with no host imports.
Both targets must preserve the prefix count, end tick and end reason, and
match nulls, query errors, and the first tick and value of each reference
extremum exactly. Readings use fixture-specific bounds against the pin and
independent geometry. The displaced pin does not report bank; the closed forms
check it, including the angle at an interior station under acceleration.
This checks queries on packed prefixes, not refusal payloads, document-to-solve
integration, CLI exit codes or the shipped editor WASM.

For the negative control, copy the kernel to a disposable directory and set
`current.speed = station_speed;` just before computing `ratio` in
`StationReader::read`. The first failure must name
`wasm accelerating-pitch tick 0 offset 0.625.normal analytic`.

```bash
KEXEDIT_OBSERVATION_MUTANT=/absolute/path/to/copied/kernel \
  timeout 10s bun test ./oracle/rust-core/observation-displaced.check.ts
timeout 60s bun test ./oracle/rust-core/observation-native.check.ts ./oracle/rust-core/observation-displaced.check.ts
```

## Reusing the cases

`adapter.ts` defaults to `reference.ts`. Set `KEX_ORACLE_ADAPTER` to the absolute path of a Bun-loadable shim and run `bun test oracle/rust-core` to use the same cases and expectations against another target. The shim supplies the calls exported by `reference.ts`; the cases own the inputs, comparison rules and bounds. The CLI callback returns stdout, stderr and exit code. Scene-free calls expose logical packed streams and publication metadata, not native addresses. Exact incremental bytes are compared against a fresh solve **on the same target**, not against the reference's scratch memory. The adapter interface does not make every assertion portable: the pinned byte-capacity layout and stale append metadata characterize the reference, and no Rust adapter runs the CLI assertions. The wider source suites still exercise the TypeScript route even when the adapter is overridden.

`canonical/` contains the pinned CLI's `get` output on the six legacy inputs in `src/authoring`. Both the legacy input and the canonical reopen must produce those bytes. Do not regenerate the goldens from a candidate. Numeric physics expectations are analytic and fixture-specific. Exact comparisons distinguish absent fields, signed zero, diagnostic text, counts, reason and tick. Bounded scalar and quaternion rules reject nonfinite values and have no default tolerance.

## Coverage and limits

| Inventory area | Adapter corpus | Additional pinned evidence in the wider run |
|---|---|---|
| Documents and verbs | Canonical versions 1–6, decoded duplicates, safe-integer limit, f32 validation, file edit/undo bytes and stale batch atomicity | Other malformed shapes and lane coverage, list/root ops, file/host agreement and failed writes |
| Sampling and verdicts | Seam matrix, both range ends, signed zero, free and driven, scalar and vector limits, exact endpoint and earliest tied extrema, finite physical refusal and nonfinite discriminant/lateral failure streams through saved rides | Other shapes, edits, extrema and legacy CLI solve dispatch |
| Policies and motion | Force floor/discriminant boundaries, lateral overflow branch, geometry cruise guard, stalled/unsatisfiable prefixes, both marches on a driven ramp, free-work balance, analytic circle, helix, quarter-roll, independent RK4 convergence | Loss and COM variants, long prefixes |
| Packed publication and edits | Exact fit/one-over ticks and poses, accepted append with readable metadata on alternate targets, pinned memory ceiling, initial-only vs zero-travel publication, failed pass retains front, shrinking dirty range, fresh byte equality | Other reader errors, reserved lanes, restart on long multi-chunk input and exact chunk boundary |
| Spatial queries | Stationary end ownership, reversing resampling, quarter-roll and helix knots/frames, helix chord allowance, final short placement interval, singleton wheelbase, truncated observation knot, changing-speed displaced observation, and stream classes | Interior cusp, quaternion sign flips, backing placement |

The right column is executable reference evidence, not a set of adapter cases. A future slice that depends on one of those contracts must route that assertion through its adapter before claiming portable coverage.

### Reference discrepancies

- Direct `editInputs` at the pin appends to an exact fit without advancing `endTick`. The pinned reader rejects the resulting `count: 8, endTick: 6` header. Alternate targets must publish `count: 8, endTick: 7` and pass `readTrajectory`, which requires `endTick === count - 1`. To reproduce the negative control, explicitly select the stale reference as an alternate adapter:

  ```sh
  KEX_ORACLE_ADAPTER="$PWD/oracle/rust-core/reference.ts" \
    timeout 5s bun test oracle/rust-core/execution.test.ts -t 'direct edit append fits exactly'
  ```

  This must fail with `exact-append trajectory.header.endTick: expected 7, got 6`.
- The lateral denominator cannot vanish in finite exact arithmetic after a nonzero speed passes the force floor and the discriminant is nonnegative: `v * across = |v| * (|v| + sqrt(D)) / 2`. The isolated reachable case uses finite inputs that overflow intermediates, producing a NaN `have` at the motion boundary. That is not a finite refusal payload and must not be serialized as a normal CLI verdict.
