# CLI contract examples

The native candidate implements the headless examples below. The shipped Bun
CLI still uses JSON for inspection. The process check reads these examples;
changing a prompt or its output changes the contract.

Run from the repository root. The reference mode checks the shipped command's
JSON operations without expecting the new text or `--json` switches:

```bash
timeout 30s bun tests/cli-contract.ts reference -- bun "$PWD/src/authoring/cli.ts"
```

On Unix, `bash checks.sh run native-cli` builds the native candidate and runs
its Rust tests and release process contract. To check an existing binary:

```bash
timeout 30s bun tests/cli-contract.ts native -- /absolute/path/to/kexedit
```

Supply an executable and any fixed arguments after `--`, not a shell command.
The check runs headlessly from a temporary working directory, so use absolute
paths for executables or arguments that name local files (or an executable on
`PATH`). Put `--probe` before `--` to check just one JSON sample and, in native
mode, top-level help. Use `--files` instead to exercise file operations without
starting a Unix socket host. A file-only pass does not qualify live sessions.

Copy `src/authoring/first-drop.kex` to `drop.kex` and `live.kex` in a scratch
directory and run the examples there. Start `kexedit host live.kex --target ride.sock`
in another shell before the first live example. End with
`kexedit stop --target ride.sock`.

Help and results go to stdout. An unknown command or refused edit prints a
stderr diagnostic and exits 1. A physical refusal goes to stdout and exits 0;
a solve evaluation error goes to stderr and exits 2.

```console
$ kexedit --help
Usage: kexedit <command> [arguments]

Inspect   solve    Evaluate motion and summarize the ride
          sample   Read prescribed motion at a tick
          observe  Read realized motion at a tick

Document  get      Print the ride as .kex JSON
          apply    Apply edits and print inverse operations
          undo     Reverse edits and print the restored ride

Session   host     Serve a ride locally
          stop     Stop a live host
          capture  Save a framed view as a PNG

Use --json with solve, sample or observe for full precision.
Run kexedit <command> --help for examples.
```

```console
$ kexedit slove
Unknown command 'slove'. Did you mean 'solve'?
```

```console
$ kexedit solve --help
Usage: kexedit solve <ride> [--json]
       kexedit solve --target <socket> [--json]

Show the solved prefix and extrema. A physical refusal is a result (exit 0).
--json  Include the full endpoint, extrema with ticks, and refusal details.

Example: kexedit solve drop.kex
```

```console
$ kexedit solve drop.kex
Complete · 650 ticks · 6.50 s · signed distance 159.58 m

                   Min      Max
Height          -91.76     0.00  m
Speed             6.70    42.96  m/s
Normal           -0.52     4.60  g
Lateral           0.00     0.00  g
```

```console
$ kexedit sample --help
Usage: kexedit sample <ride> <tick> [--json]
       kexedit sample --target <socket> <tick> [--json]

Read all four prescribed lanes without solving. Each tick is 10 ms.
--json  Return the four lanes keyed by name, with quantity and value where set.

Example: kexedit sample drop.kex 325
```

```console
$ kexedit sample drop.kex 325
Prescribed · tick 325 · 3.25 s
Pitch   Normal     -0.2441 g
Yaw     Lateral     0.0000 g
Roll    Roll rate   0.0000 rad/s
Speed   Free
```

```console
$ kexedit sample drop.kex 325 --json
{"pitch":{"quantity":"normalG","value":-0.24410337973945131},"yaw":{"quantity":"lateralG","value":0},"roll":{"quantity":"rollRadPerSecond","value":0},"speed":{"quantity":"free"}}
```

`observe --offset` takes meters. The native CLI accepts signed decimal values
and unsigned binary, octal or hexadecimal integers (`0b`, `0o`, `0x`). Round
once to the nearest binary64 value, ties to even. Reject nonfinite results.
For large integers this can differ from Bun 1.4.5, even on whether a value
overflows.

```console
$ kexedit observe --target ride.sock 325
Realized · tick 325 · 3.25 s
Normal        -0.2592 g
Lateral        0.0000 g
Longitudinal  -0.0002 g
Roll rate      0.0000 rad/s
Speed         23.7702 m/s
```

```console
$ kexedit apply --help
Usage: kexedit apply <ride> <ops> | kexedit apply --target <socket> <ops>

Edit a v5 ride in place. Save the inverse JSON from stdout to undo a file edit.
Use --ops-file <file> instead of inline JSON. A live host keeps its own history.

Example: kexedit apply drop.kex --ops-file edit.json > inverse.json
```

Save the first JSON line below as `edit.json`. Apply writes the inverse to stdout;
redirect it to `inverse.json` for file undo.

```console
$ cat edit.json
[{"p":["initial","speed"],"od":6.7,"oi":0}]
$ kexedit apply drop.kex --ops-file edit.json > inverse.json
$ cat inverse.json
[{"p":["initial","speed"],"od":0,"oi":6.7}]
```

```console
$ kexedit apply drop.kex --ops-file edit.json
Edit refused at initial.speed (op 0): expected 6.7, found 0.
No changes written. The requested speed is already set.
```

The first edit set the speed to zero. The rejected retry left it there.
Solving now reports a physical refusal (exit 0):

```console
$ kexedit solve drop.kex
Unsatisfiable at tick 0 · 0 of 650 steps solved
Forces require a speed magnitude of at least 5 m/s. Got 0 m/s.
```

```console
$ kexedit undo drop.kex --ops-file inverse.json > /dev/null
```

Run `kexedit solve drop.kex` again after undo to see the complete summary above.

Repeat the edit and undo on the separate hosted `live.kex` copy:

```console
$ kexedit apply --target ride.sock '[{"p":["initial","speed"],"od":6.7,"oi":0}]'
[{"p":["initial","speed"],"od":0,"oi":6.7}]
$ kexedit undo --target ride.sock > /dev/null
```
