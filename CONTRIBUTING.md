# Contributing

For anyone changing KexEdit, person or agent. Each API's contract is the JSDoc beside it. This page holds what the tree, the CLI and a failing check do not say.

## Layout

KexEdit is a Vite and Svelte app using Shallot as a library. The project owns `index.html` and `vite.config.ts`; `View.svelte` imports the plugins it runs. The view pane owns the one canvas: `View.svelte` starts Shallot when it mounts and disposes the app when it unmounts. There is one canvas, one engine and no iframe.

The viewer and headless capture use `src/authoring/view-wasm.ts` to read the Rust solver’s publication from unshared WASM memory. The native CLI calls the same Rust core directly. `src/ride.ts` attaches results to world entities, `src/playback.ts` advances transport, and `src/world.ts` composes the scene. Car placement and path drawing live in `src/presentation.ts` and `src/path/view.ts`; the UI bridge lives in `src/transport.ts`. Presentation reads motion outputs, never writes them. Tune `DEFAULT_TRAIN_DISPLAY` or pass a `TrainDisplay` as the third argument to `editorWorld` to change the editor's car count, dimensions, gaps, wheelbases or local offsets without changing the saved ride.

`src/path/path.ts` defines the derived spatial artifact. Its frame is Shallot's: right-handed, `-Z` forward, `+Y` up, `+X` right. A rotation is a unit quaternion stored `(x, y, z, w)`; roll is derived, never stored. Strides and WGSL structs come from the typegpu schemas, never typed by hand. Check physics against analytic fixtures or independent integration, not the march's own arithmetic.

Chrome and canvas are not page content: no text selection, tap highlight, drag, long-press callout or keyboard focus. Passive chrome uses the default cursor. Editor bindings own keyboard access. Enabled text fields, including readonly fields, retain focus and selection; other copyable content, such as diagnostics, retains selection.

## Native CLI

The [executable examples](docs/cli-contract.md) specify the native CLI. `solve`, `sample` and `observe` print one full-precision text result for both people and scripts. Keep the same format for files and live targets, terminals and pipes. `get`, `apply` and `undo` print reusable JSON documents or operations.

From the checkout, build with `bash scripts/build-native-cli.sh` and run `scripts/kexedit-native.sh --help`. Rebuild after Rust changes. To run from another directory, use the launcher’s absolute path. Ride and output paths are relative to the caller.

`bun run kexedit` asks Cargo to refresh the binary before each invocation. Use `bun run --silent kexedit` to suppress Bun’s script echo. Only `capture` and `host --view` need Bun on `PATH` when using the launcher directly. For those commands, install the project dependencies and build the [viewer](#commands) (`build:view` for capture, `build` for hosting).

## Commands

Install Cargo and the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`). `dev` and `build` compile the viewer module at startup. Run `bun run build:view` after Rust changes or before direct capture and GPU tests on a fresh checkout.

```bash
bun run dev             # vite
bun run build           # vite build
bun run test            # cheap and headless GPU tiers
bun check               # TypeScript
bun run typecheck       # Svelte diagnostics
bun src/trajectory/headless.example.ts # scene-free motion
```

Use `bun run kexedit --help` to list commands and `bun run kexedit apply --help` for edit syntax. `"kex": 1` identifies the file revision; `version` identifies the motion schema. Versions 1–6 open and solve. To import a legacy `.ride.json` without changing it, redirect `get` to a new `.kex` file. Only v5 rides are editable. Copy a fixture before editing it:

```bash
dir=$(mktemp -d)
ride=$dir/ride.kex
cp src/authoring/first-drop.kex "$ride"
ops='[{"p":["initialLanes","yaw","value"],"od":0,"oi":0.25}]'
bun run kexedit apply "$ride" "$ops" > "$dir/inverse.json"
bun run kexedit sample "$ride" 0
bun run kexedit undo "$ride" --ops-file "$dir/inverse.json"
```

`apply` prints the inverse op list; `undo` prints the restored document. An op with a mismatched old value refuses the whole edit. `sample` reads the inputs for a step without solving. `observe` reads the motion arriving at a tick. See the [paired example](docs/cli-contract.md) for timing, offsets and exit codes.

To share a ride between CLI clients, start `bun run kexedit host "$ride" --target "$dir/ride.sock"` in one shell. In another, replace the ride path with `--target SOCKET`, for example `bun run kexedit get --target "$dir/ride.sock"`. The host writes the ride and keeps undo history in memory; host `undo` takes no inverse argument. It completes one operation before starting another. A client disconnect does not stop it. If a mutation reports `outcome_unknown`, read the current document before deciding what to do; the client does not resend it.

Stop with `bun run kexedit stop --target "$dir/ride.sock"`. The host creates an owner-only socket, refuses existing endpoints and excludes other KexEdit writers for its ride. Do not edit the file out of band while the host owns it. After forced termination, confirm the owner is gone before removing any leftover socket or `RIDE.kexedit-lock` directory.

### Save manual samples

A v6 document contains `version`, `initial`, `constants`, `length`, and `lanes`. Each of `lanes.pitch`, `yaw`, `roll`, and `speed` is an ordered list of regions that covers `[0, length)` without gaps or overlaps. Write one region per authored interval, with `start`, `end`, `quantity`, and one entry in `values` per tick at 100 Hz. For example, a two-tick pitch-rate region is `{"start":0,"end":2,"quantity":"pitchRadPerSecond","values":[0.1,0.2]}`. Rates use local +X, +Y, and −Z for pitch, yaw, and roll, respectively. Use the qualified force, body-rate, or geometric quantity combination. A `speedMps` region gives target speeds and requires `accelerationLimit` in m/s² (one number or one per tick). A `free` region has only `start`, `end`, and `quantity`: it prescribes free motion, not zero speed. Edit v6 samples in the saved JSON and use `get`, `sample`, or `solve` to check the result. A host can serve v6 rides read-only; stop it before editing the file.

Speed and distance refer to the heartline. For free motion, set `constants.heartToRail` to the signed offset in meters from the heart to the rail midpoint along local +Y (e.g. `-1.2` for rails 1.2 m below the heart). Rolling loss then uses rail midpoint travel. Omit it to retain heartline travel. `heartToCom` sets the center of mass independently.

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

- `bun run test` builds the native CLI and viewer WASM, then runs cheap and GPU checks. Raw `bun test` does not build either artifact. Use `bash checks.sh run gpu` to build and run just the GPU tier
- `bash checks.sh run native-presentation` checks the native host’s HTTP guards, GPU capture and browser follow. When `gpu` or `browser` runs in the same invocation, that tier covers the corresponding presentation check
- Run cheap checks alone with `bun run test --path-ignore-patterns '**/*.gpu.test.ts'`, or Dawn checks with `bun test src/view.gpu.test.ts src/authoring/capture.gpu.test.ts`; missing adapters fail rather than skip
- After `bunx playwright install chromium`, `bunx playwright test --workers=1` builds the native CLI and editor, then checks stepped presentation, interaction and lifecycle
- Run `bash pre-land.sh BASE` to check the committed changes since the merge base with the branch you intend to land on. With no argument it uses the configured upstream; with no usable base it runs all tiers.
- Rust checks need Cargo and `wasm32-unknown-unknown` for the default toolchain. The kernel tier also needs the nightly in `src/trajectory/kernel/nightly` with `rust-src` and the WASM target. It compares the shipped WASM to a release build without regenerating it.
- Compare `bash checks.sh plan BASE HEAD` with `bash checks.sh plan --hosted BASE HEAD`. For affected changes, CI adds native file checks and built Chromium interaction on macOS and Windows. macOS also checks Unix sessions, live browser updates and PNG capture. Windows file tests invoke the `.exe` directly, not the Bash launcher
- Check the adapter and granted capabilities in the rendering job’s log. Dawn capture and Chromium can use different devices on the same runner. Headless checks do not establish real Safari behavior or physical display quality
- Changes confined to `checks-plan.sh` or its tests run the selector contracts. Kernel Rust changes compare the shipped bytes and run native and WASM release oracles, including saved rides. The `view-wasm` tier checks the release binding and scene ownership. The browser smoke check for the older shared kernel verifies its ABI separately from opening a ride in the editor. Changes to trajectory or path code used by the editor run the project typechecks, application and CLI contracts, Dawn, and the full browser interaction suite. The train fixture helper is used only by Bun tests, so its changes run the application tier alone.

## Releases

`main` carries the next unpublished version in `package.json`. A push of the matching `v<version>` tag runs the full checks and packages the Blender extension for Linux x64 before creating a GitHub Release. `-next.N` releases are prereleases and never Latest; stable releases are Latest. Advance the version on `main` after publishing. The release attaches `kexedit_path.zip` and `SHA256SUMS`; it does not publish to npm or package the editor separately.

To rehearse on GitHub, run the `release` workflow manually on the candidate ref. It runs the same qualification and packaging as a tag push but uploads only a workflow artifact, even when dispatched on a tag. A selective `test` run does not qualify a release.

`bash checks.sh run blender-package` checks the zip contents, extension manifest, file follower and checksum without launching Blender. It requires Linux x64, Cargo, Python 3.11 or newer, `zip` and `unzip`. On other hosts, local pre-land defers this tier to Ubuntu CI.

For a local release rehearsal on Linux x64, install the project dependencies and test prerequisites, then run `bash tests/release-mode.sh && bash pre-land.sh --full`. The full run includes `blender-package` and discards its temporary artifacts.

For in-Blender checks of the packaged extension, see [Blender build and check](blender/README.md#build-and-check-from-the-repository-root).

## Shallot

`bun install --frozen-lockfile` reproduces the published dependencies in `package.json` and `bun.lock`. Links and packed tarballs are temporary local iteration tools, never committed dependencies. Vite runs the project's own config with `svelte()` and `shallot()`; do not add a second TypeGPU plugin or Shallot/typegpu-specific optimization or dedupe settings.
