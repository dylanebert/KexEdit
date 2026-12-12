# Contributing

For anyone changing KexEdit, person or agent. Each API's contract is the JSDoc beside it. This page holds what the tree, the CLI and a failing check do not say.

## Layout

KexEdit is a Vite and Svelte app using Shallot as a library. The project owns `index.html` and `vite.config.ts`; `View.svelte` imports the plugins it runs. The view pane owns the one canvas: `View.svelte` starts Shallot when it mounts and disposes the app when it unmounts. There is one canvas, one engine and no iframe.

`src/trajectory/ride.ts` evaluates motion without a scene. `src/ride.ts` attaches results to world entities, `src/playback.ts` advances transport and places the train, and `src/world.ts` composes the scene. Appearance and path drawing live in `src/presentation.ts` and `src/path/view.ts`; the UI bridge lives in `src/transport.ts`. Presentation reads motion outputs, never writes them.

`src/path/path.ts` defines the derived spatial artifact. Its frame is Shallot's: right-handed, `-Z` forward, `+Y` up, `+X` right. A rotation is a unit quaternion stored `(x, y, z, w)`; roll is derived, never stored. Strides and WGSL structs come from the typegpu schemas, never typed by hand. Check physics against analytic fixtures or independent integration, not the march's own arithmetic.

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

`bun run kexedit describe` lists the verbs and their arguments. `get` prints the canonical document. `apply` and `undo` edit v5 rides in place; v1–v4 still open and solve. Copy a fixture before editing it:

```bash
dir=$(mktemp -d)
ride=$dir/ride.json
cp src/authoring/first-drop.ride.json "$ride"
ops='[{"p":["initialLanes","yaw","value"],"od":0,"oi":0.25}]'
bun run kexedit apply "$ride" "$ops" > "$dir/inverse.json"
bun run kexedit sample "$ride" 0
bun run kexedit undo "$ride" --ops-file "$dir/inverse.json"
```

`apply` prints the inverse op list; `undo` prints the restored document. Both accept op lists as JSON text or via `--ops-file` where an op list argument is required. An op with a mismatched old value refuses the whole edit. `sample` prints v5 lane prescriptions at a tick center in `[0, length)`, without solving. `solve` exits 0 for completion or a physical refusal and prints either verdict on stdout. Input or operation errors exit 1; solve evaluation errors exit 2. Failures print diagnostics on stderr instead of data.

To share a ride between CLI clients, start `bun run kexedit host "$ride" --target "$dir/ride.sock"` in one shell. In another, replace the ride path with `--target SOCKET`, for example `bun run kexedit get --target "$dir/ride.sock"`. The host writes the ride and keeps undo history in memory; host `undo` takes no inverse argument. It completes one operation before starting another. A client disconnect does not stop it. If a mutation reports `outcome_unknown`, read the current document before deciding what to do; the client does not resend it.

Stop with `bun run kexedit stop --target "$dir/ride.sock"`. The host creates an owner-only socket, refuses existing endpoints and excludes other KexEdit writers for its ride. Do not edit the file out of band while the host owns it. After forced termination, confirm the owner is gone before removing any leftover socket or `RIDE.kexedit-lock` directory.

### Watch a hosted ride in the browser

Build the editor, then start the host with a browser view (using `$ride` and `$dir` from above):

```bash
bun run build
bun run kexedit host "$ride" --target "$dir/ride.sock" --view
```

The host prints a private, single-use loopback URL and opens it in your default browser. Keep the URL private. The editor removes the token from the address bar and exchanges it for a session credential stored in that tab for the host's origin. Reloading the tab keeps the session. If you close the tab, restart the host to get a new URL. Add `--no-open` to print it without launching a browser. The editor follows committed CLI edits and undo without reloading and does not write to the ride. Without a host URL, the editor starts empty. Use `stop --target` as above to close both listeners.

### Capture the 3D view without a browser

Run `bun run kexedit capture "$ride" --output "$dir/drop.png"`, or replace `"$ride"` with `--target SOCKET`. Capture opens the editor's 3D view in Dawn and frames the solved path. It writes a PNG and prints its path, dimensions and camera pose as JSON. The timeline is not drawn; use `get` or `sample` to read its content. An existing output file is kept unless you pass `--replace`.

## Tests

- `bun run test` runs cheap and GPU checks using Shallot's testing timeouts
- Run cheap checks alone with `bun run test --path-ignore-patterns '**/*.gpu.test.ts'`, or Dawn checks with `bun test src/view.gpu.test.ts src/authoring/capture.gpu.test.ts`; missing adapters fail rather than skip
- After `bunx playwright install chromium`, `bunx playwright test --workers=1` builds the page and checks stepped presentation, interaction and lifecycle
- `.github/workflows/test.yml` owns CI host setup and tier commands

## Shallot

`bun install --frozen-lockfile` reproduces the published dependencies in `package.json` and `bun.lock`. Links and packed tarballs are temporary local iteration tools, never committed dependencies. Vite runs the project's own config with `svelte()` and `shallot()`; do not add a second TypeGPU plugin or Shallot/typegpu-specific optimization or dedupe settings.
