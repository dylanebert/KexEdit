# Contributing

For anyone changing KexEdit, person or agent. Each API's contract is the JSDoc beside it. This page holds what the tree, the CLI and a failing check do not say.

## Layout

KexEdit is a Vite and Svelte app using Shallot as a library. The project owns `index.html` and `vite.config.ts`; `View.svelte` imports the plugins it runs. The view pane owns the one canvas: `View.svelte` starts Shallot when it mounts and disposes the app when it unmounts. There is one canvas, one engine and no iframe.

`src/trajectory/ride.ts` evaluates motion without a scene. `src/ride.ts` attaches results to world entities, `src/playback.ts` advances transport and places the train, and `src/world.ts` composes the scene. Appearance and path drawing live in `src/presentation.ts` and `src/path/view.ts`; the UI bridge lives in `src/transport.ts`. Presentation reads motion outputs, never writes them.

`src/path/path.ts` defines the derived spatial artifact. Its frame is Shallot's: right-handed, `-Z` forward, `+Y` up, `+X` right. A rotation is a unit quaternion stored `(x, y, z, w)`; roll is derived, never stored. Strides and WGSL structs come from the typegpu schemas, never typed by hand. Check physics against analytic fixtures or independent integration, not the march's own arithmetic.

Layout is view right, context panel left, timeline bottom, one reserved status line.

Chrome and canvas are not page content: no text selection, tap highlight, drag, long-press callout or keyboard focus. Passive chrome uses the default cursor. Editor bindings own keyboard access. Enabled text fields, including readonly fields, retain focus and selection; other copyable content, such as diagnostics, retains selection.

## Commands

```bash
bun run dev             # vite
bun run build           # vite build
bun run test            # cheap and headless GPU tiers
bun check               # TypeScript
bun run typecheck       # Svelte diagnostics
bun src/trajectory/headless.example.ts # scene-free motion
```

Solve the saved straight, then solve a copy with a −1 g normal-force key at tick 25. `set-key` takes a zero-based span index and writes the edited ride to stdout.

```bash
bun src/authoring/cli.ts solve src/authoring/straight.ride.json
edited=$(mktemp)
bun src/authoring/cli.ts set-key src/authoring/straight.ride.json 0 normal 25 -1 hold > "$edited"
bun src/authoring/cli.ts solve "$edited"
```

The original completes at tick 100 at `(0, 0, −6)` m. The edited ride retains its 100-tick authored length. Its solve result ends at tick 25 at `(0, 0, −1.5)` m and reports a refusal with a normal discriminant of −34.632.

To author a driven-target transition, run `create-target-transition FILE START_TICK END_TICK`, then `set-target-destination FILE START_TICK DESTINATION`, through the same CLI. Both write a saved ride to stdout. Creation upgrades v1 to v2 without changing its keys and sets the destination to the prescribed target at the start tick, not the solved speed. Resolution reads the start target anew, interpolates over `[start, end)`, and holds the destination from `end` until the next target key, transition, or span. Both bounds must be strictly inside one span, with no target key or other transition sharing a tick through the end. A legacy target interpolation may not cross the transition, including after a later key edit.

Move a transition by giving its current start and its new start; its width stays fixed. Resize it by giving its current start, `left` or `right`, and the new tick for that edge. Both preserve the destination and leave other authored material alone. Placement is checked only at the final bounds: a move can enter another span and take its incoming target there, but cannot touch or straddle a seam.

To undo a saved transition edit, ask the edit command to write an inverse to a new file with `--receipt`. The document still goes to stdout. Apply the receipt to the saved document with `undo-target-transition`; it checks the post-edit bounds and destination and rejects a restore that conflicts with later edits. Receipts are caller-owned: the CLI neither tracks history nor consumes them.

```bash
dir=$(mktemp -d)
original=src/authoring/straight.ride.json
bun src/authoring/cli.ts create-target-transition "$original" 25 50 --receipt "$dir/create.json" > "$dir/created.ride.json"
bun src/authoring/cli.ts set-target-destination "$dir/created.ride.json" 25 7 --receipt "$dir/destination.json" > "$dir/edited.ride.json"
bun src/authoring/cli.ts move-target-transition "$dir/edited.ride.json" 25 40 --receipt "$dir/move.json" > "$dir/moved.ride.json"
bun src/authoring/cli.ts resize-target-transition "$dir/moved.ride.json" 40 left 45 --receipt "$dir/resize.json" > "$dir/resized.ride.json"
bun src/authoring/cli.ts undo-target-transition "$dir/resized.ride.json" "$dir/resize.json" > "$dir/unresized.ride.json"
bun src/authoring/cli.ts undo-target-transition "$dir/unresized.ride.json" "$dir/move.json" > "$dir/unmoved.ride.json"
bun src/authoring/cli.ts undo-target-transition "$dir/unmoved.ride.json" "$dir/destination.json" > "$dir/restored.ride.json"
bun src/authoring/cli.ts undo-target-transition "$dir/restored.ride.json" "$dir/create.json" > "$dir/original.ride.json"
cmp "$original" "$dir/original.ride.json"
```

`solve` prints JSON and exits 0 for completion or a physical refusal. File or argument errors exit 1; evaluation errors exit 2. Errors print a diagnostic to stderr instead of a solve result.

## Tests

- `bun run test` runs cheap and GPU checks using Shallot's testing timeouts
- Run cheap checks alone with `bun run test --path-ignore-patterns '**/*.gpu.test.ts'`, or Dawn checks with `bun test src/view.gpu.test.ts`; missing adapters fail rather than skip
- After `bunx playwright install chromium`, `bunx playwright test --workers=1` builds the page and checks stepped presentation, interaction and lifecycle
- `.github/workflows/test.yml` owns CI host setup and tier commands

## Shallot

`bun install --frozen-lockfile` reproduces the published dependencies in `package.json` and `bun.lock`. Links and packed tarballs are temporary local iteration tools, never committed dependencies. Vite runs the project's own config with `svelte()` and `shallot()`; do not add a second TypeGPU plugin or Shallot/typegpu-specific optimization or dedupe settings.
