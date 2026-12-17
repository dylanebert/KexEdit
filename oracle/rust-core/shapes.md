# Stage 1: built-in shapes

`shape-reference.tsv` was captured with `bun oracle/rust-core/capture-shapes.ts /absolute/path/to/pinned/src/authoring/shape-definitions.ts` at inventory pin `bcadf86277e53c6a4e93072bcd96c33810129f5c`. The capture uses that pin's endpoint predicates without the lane/interval diagnostic wrapper. It addresses the shape boundary, not region ownership or decoded-document validation. The infinity endpoint is a synthetic guard probe; v5 validation does not admit it.

## Bounds fixed before comparison

At `u = 1/4, 3/4`, with endpoints −2 and 6 and absolute controls 10 and −4, the polynomial cases and endpoints are exact: inputs and all intermediates are dyadic with fewer than 53 significant bits. The independent interior answers use `−2 + 8p`, with `p` the closed-form easing polynomial, or the cubic Bernstein sum `−2(1−u)^3 + 30u(1−u)^2 − 12u²(1−u) + 6u³`. Pin and analytic comparisons there are exact, as are signed zero and diagnostics.

For sine the independent answers are `2 ∓ 2√2`. The bound is `2^-44` absolute on these two interior rows only: `πu` formation costs at most `2^-51` radians, cosine is 1-Lipschitz, and allowing up to `2^-51` absolute for each bounded-argument cosine implementation gives an output error of at most `4·2^-50` per implementation before the handful of rounded operations on magnitudes ≤ 8. Allowing `2^-48` further per implementation for interpolation and `2^-48` for the analytic value still puts either comparison below `2^-44`. The `1e-12` endpoint predicate is not a sample tolerance.

## Checks

1. Before porting, mutate a temporary copy of the pinned definition to interpolate each control from `from` to `to`, treating the stored controls as fractions. Capture that copy and diff the `bezier-quarter` row against `shape-reference.tsv`. With `timeout 5s`, the diff exited 1 in 0.067 s: expected `2.90625`, got `27.375`.
2. `timeout 15s cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --test shapes` passed in 0.303 s (native debug, warm build cache). It checks all 45 pinned rows, 14 independent interior values, and the inclusive endpoint tolerance (including NaN refusal).

The built-ins with finite inputs satisfy both endpoints for these fixtures. The synthetic nonfinite probe checks incoming refusal, not a separately reachable destination-only refusal. Region sampling, WASM and production callers are not exercised here.
