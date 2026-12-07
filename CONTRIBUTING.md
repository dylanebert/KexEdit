# Contributing

For anyone changing KexEdit, person or agent. Each API's contract is the JSDoc beside it. This page holds what the tree, the CLI and a failing check do not say.

## Layout

KexEdit is a Vite and Svelte app using Shallot as a library. The project owns `index.html` and `vite.config.ts`; `View.svelte` imports the plugins it runs. The view pane owns the one canvas: `View.svelte` starts Shallot when it mounts and disposes the app when it unmounts. There is one canvas, one engine and no iframe.

`src/trajectory/ride.ts` evaluates motion without a scene. `src/ride.ts` attaches results to world entities, `src/playback.ts` advances transport and places the train, and `src/world.ts` composes the scene. Appearance and path drawing live in `src/presentation.ts` and `src/path/view.ts`; the UI bridge lives in `src/transport.ts`. Presentation reads motion outputs, never writes them.

`src/path/path.ts` defines the derived spatial artifact. Its frame is Shallot's: right-handed, `-Z` forward, `+Y` up, `+X` right. A rotation is a unit quaternion stored `(x, y, z, w)`; roll is derived, never stored. Strides and WGSL structs come from the typegpu schemas, never typed by hand. Check physics against analytic fixtures or independent integration, not the march's own arithmetic.

The ordinary editor contains the view and the timeline, including transport. Live editing is separate at `?live`.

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

To create a ride without a source file, give `create force driven` the starting pose, physical constants, and tick-zero prescriptions. This example points local forward upward and travels from `(1, 2, 3)` to `(1, 8, 3)` m in one second:

```bash
ride=$(mktemp)
bun run kexedit create force driven \
  --duration-ticks 100 --position-m 1 2 3 \
  --rotation-xyzw 0.7071067811865476 0 0 0.7071067811865476 \
  --initial-speed-mps 6 --gravity-mps2 9.81 --heart-to-com-m 0.5 \
  --mass-kg 500 --friction 0 --drag-kg-per-m 0 \
  --normal-g 0 --lateral-g 0 --roll-rad-per-s 0 \
  --target-speed-mps 6 --accel-limit-mps2 1 > "$ride" &&
bun run kexedit solve "$ride"
```

Creation validates the document without solving it. On a force/driven ride, `roll create` starts a transition at the incoming roll rate. `roll set` sets its destination in rad/s about local forward (−Z), not a bank angle. The destination holds until the next roll change or span boundary.

To compare the bundled horizontal straight with a copy that requests −1 g of normal force at tick 25:

```bash
bun run kexedit solve src/authoring/straight.ride.json
edited=$(mktemp)
bun run kexedit key set src/authoring/straight.ride.json 0 normal 25 -1 hold > "$edited"
bun run kexedit solve "$edited"
```

The original completes at tick 100 at `(0, 0, −6)` m. The edited ride retains its 100-tick authored length. Its solve result ends at tick 25 at `(0, 0, −1.5)` m and reports a refusal with a normal discriminant of −34.632.

`target create` upgrades v1 to v2 without changing its keys and sets the destination to the prescribed target at the start tick, not the solved speed. New transitions use cubic ease-in-out; saved v2 transitions with no shape still evaluate linearly. Resolution reads the start target anew, interpolates over `[start, end)`, and holds the destination from `end` until the next target key, transition, or span. Both bounds must be strictly inside one span, with no target key or other transition sharing a tick through the end. A legacy target interpolation may not cross the transition, including after a later key edit.

Cubic bias changes when the target approaches its destination, not when it arrives. Positive bias brings a braking target lower sooner; omit the bias or set it to zero for symmetric easing. `target inspect` samples the prescription without solving the ride.

An upstream edit changes the transition’s incoming target, not the speed stored at a custom key. Move the transition to shift all its keys by the same number of ticks. Resizing keeps each key at the same fraction of the transition’s duration. If any key would fall between ticks, the edit fails without rounding or merging keys.

Moving or resizing a transition preserves its destination and leaves neighboring edits at their authored ticks. A move can land inside another span, where it inherits the incoming target; its final bounds cannot touch or straddle a seam.

In a v3 ride, pitch, yaw, and roll are angular rates about local +X, +Y, and −Z, not changes to world angles. For example, `bun run kexedit rates set src/authoring/body-rates.ride.json 0 roll -3` prints a ride with roll set to −3 rad/s about the train’s forward axis.

`energy replace` changes the v3 speed prescription for the whole ride, not at a handoff tick. For example, `bun run kexedit energy replace src/authoring/body-rates.ride.json driven 6.5 1` keeps the starting speed and body rates and sets a target of 6.5 m/s with a 1 m/s² acceleration limit.

`bun run kexedit solve src/authoring/geometric-handoff.ride.json` runs a v4 ride with force, geometry, then force spans. Geometry prescribes rotation per meter, not per second; the return force acts on the pose reached by the geometry span. Use the parameter name from the selected span: `bun run kexedit span set src/authoring/geometric-handoff.ride.json 2 normalG -10` changes only the return force’s normal component. The edit is valid even though solving the resulting ride stops at tick 50.

To move several transitions by the same number of ticks, preview the explicit selection first. For example, `bun run kexedit retime preview src/authoring/retime.ride.json +12 target:34 roll:38 target:52 > plan.json` lists the proposed bounds and pin ticks. Unselected transitions and legacy keys stay put. Inspect `plan.json`, then run `bun run kexedit retime commit src/authoring/retime.ride.json plan.json --receipt shift.undo > shifted.ride.json`. If the authored ride changed since preview, generate and inspect a new plan.

Keep the receipt if you need to undo an edit after reopening the ride. Receipts match authored data, not file identity. For `key set`, the addressed key must still have the recorded value and ease in the same span. For a transition edit, `undo` checks the bounds, destination, and saved shape. For a deletion, it instead checks that the original transition still fits. Deleting the last transition leaves the ride at v2.

```bash
dir=$(mktemp -d)
original=src/authoring/straight.ride.json
bun run kexedit target create "$original" 25 50 > "$dir/created.ride.json"
bun run kexedit target set "$dir/created.ride.json" 25 7 --receipt "$dir/set.json" > "$dir/edited.ride.json"
bun run kexedit solve "$dir/edited.ride.json"
bun run kexedit undo "$dir/edited.ride.json" "$dir/set.json" > "$dir/restored.ride.json"
cmp "$dir/created.ride.json" "$dir/restored.ride.json"
```

`solve` prints JSON and exits 0 for completion or a physical refusal. File or argument errors exit 1; evaluation errors exit 2. Errors print a diagnostic to stderr instead of a solve result.

For a live ride, `live snapshot` reads the shared document rather than the source file. Pass that snapshot’s revision to an edit or undo. If a response is lost, read the current document before deciding whether another edit is needed: the host may already have committed the first one. Live undo uses shared history, not a saved-file receipt.

### Inspect a saved ride in the browser

Run `bun run dev`, open the printed URL in Chrome or Chromium, and wait for the view to appear. In DevTools Console on that page (no query string), run:

```js
await kexedit.openRide(await (await showOpenFilePicker())[0].getFile())
```

Choose `src/authoring/geometric-handoff.ride.json`. The command returns `{version: 4, length: 75, endReason: "complete", endTick: 75}`. It also accepts JSON text: `await kexedit.openRide(jsonText)`.

To reload a CLI edit, write the edit to a file and select it with the same command:

```bash
bun run kexedit span set src/authoring/geometric-handoff.ride.json 2 normalG -10 > handoff.ride.json
bun run kexedit solve handoff.ride.json
```

Choose `handoff.ride.json` again after each CLI edit, even if its name hasn't changed. A successful open pauses at tick zero without writing to the file. This edit returns `endReason: "unsatisfiable"` and `endTick: 50`; the timeline keeps all 75 authored ticks and marks the unsolved tail. Invalid input rejects in the console and leaves the current ride in place.

### Inspect the live normal-force edit

Run from the repository root in one shell:

```bash
bun run build
session=$(mktemp -d)
handle=$session/session.json
bun src/authoring/cli.ts live serve src/authoring/straight.ride.json --handle "$handle" &
host=$!
trap 'kill "$host" 2>/dev/null; wait "$host" 2>/dev/null; rm -rf "$session"' EXIT
while [ ! -s "$handle" ] && kill -0 "$host" 2>/dev/null; do sleep 0.1; done
bun -e 'console.log((await Bun.file(process.argv[1]).json()).origin + "/?live")' "$handle"
```

Open the printed URL in a WebGPU browser. In the picker, select `session.json` from the temporary session directory. The file grants edit access; do not record its contents. With the straight ride visible, run:

```bash
bun run kexedit live key set "$handle" --rev 0 0 normal 25 -1 hold
bun run kexedit live solve "$handle"
```

1. At revision 1, press End to scrub into the unsolved tail. The train holds at −1.5 m while the authored timeline still ends at tick 100.
2. Enter `-1` in **Normal force (g) · tick 0**, then click **Apply**. At revision 2 the train holds at its initial pose and the path clears. `live snapshot` shows both authored keys; `live solve` reports refusal at tick 0.
3. Run `bun run kexedit live undo "$handle" --rev 2`. The prefix returns at revision 3. Click **Undo** in the panel: revision 4 restores the full 6 m straight. The saved fixture is unchanged.
4. To inspect without a CLI edit, start a fresh session with the same fixture and use only **Apply** with `-1`, then **Undo**.

`bunx playwright test tests/live.e2e.ts --workers=1` replays these round trips on a built page using private, temporary handles and no browser recordings.

## Tests

- `bun run test` runs cheap and GPU checks using Shallot's testing timeouts
- Run cheap checks alone with `bun run test --path-ignore-patterns '**/*.gpu.test.ts'`, or Dawn checks with `bun test src/view.gpu.test.ts`; missing adapters fail rather than skip
- After `bunx playwright install chromium`, `bunx playwright test --workers=1` builds the page and checks stepped presentation, interaction and lifecycle
- `.github/workflows/test.yml` owns CI host setup and tier commands

## Shallot

`bun install --frozen-lockfile` reproduces the published dependencies in `package.json` and `bun.lock`. Links and packed tarballs are temporary local iteration tools, never committed dependencies. Vite runs the project's own config with `svelte()` and `shallot()`; do not add a second TypeGPU plugin or Shallot/typegpu-specific optimization or dedupe settings.
