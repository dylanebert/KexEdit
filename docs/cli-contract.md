# CLI contract examples

The native candidate implements the headless examples below. The shipped Bun
CLI still uses JSON for inspection. The process check reads these examples;
changing a prompt or its output changes the contract.

Run from the repository root. The reference mode checks the shipped command's
JSON results against the same expected values, without expecting native text:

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
`PATH`). Put `--probe` before `--` to check one exact sample and, in native
mode, rejection of `--json`. Use `--files` instead to exercise file operations
without starting a Unix socket host.

Copy `src/authoring/first-drop.kex` to `drop.kex` and `live.kex` in a scratch
directory and run the examples there. Start `kexedit host live.kex --target ride.sock`
in another shell before the first live example. End with
`kexedit stop --target ride.sock`.

Help and results go to stdout. An unknown command or refused edit prints a
stderr diagnostic and exits 1. A physical refusal goes to stdout and exits 0;
a solve evaluation error goes to stderr and exits 2.

Native inspection prints the same text to a terminal or a pipe, for a file or
live target. The first line is `Verdict: prescribed` for `sample`, or the solve
verdict (`complete`, `stalled` or `unsatisfiable`) for `solve` and `observe`.
Numeric fields use `Field [unit]: number`. Extrema append `at tick N` to the
value. Numbers round-trip without losing precision or the sign of `-0`; large
or small numbers may use decimal exponents. Each tick is 10 ms.

The solve endpoint is the last good row, even after a refusal. Rotation is a
unit quaternion in x, y, z, w order. Omega x, y and z are pitch, yaw and roll
rates about local +X, +Y and −Z, respectively. Acceleration is signed along
local forward (−Z), and distance is signed.
`observe` also reports the requested tick and offset when no station is
available. `get`, `apply` and `undo` still print JSON. TypeScript readers can
use [the inspection parser](../scripts/native-inspection.ts).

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

solve, sample and observe print full-precision text.
Run kexedit <command> --help for examples.
```

```console
$ kexedit slove
Unknown command 'slove'. Did you mean 'solve'?
```

```console
$ kexedit solve --help
Usage: kexedit solve <ride>
       kexedit solve --target <socket>

Show the verdict, last solved pose and extrema. Physical refusals exit 0.

Example: kexedit solve drop.kex
```

```console
$ kexedit solve drop.kex
Verdict: complete
Length [tick]: 650
End [tick]: 650
End position x [m]: 0
End position y [m]: -86.9980239868164
End position z [m]: -105.8514633178711
End rotation x [1]: 0.19884876906871796
End rotation y [1]: 0
End rotation z [1]: 0
End rotation w [1]: 0.9800301790237427
End omega x [rad/s]: 0.6182672381401062
End omega y [rad/s]: 0
End omega z [rad/s]: 0
End speed [m/s]: 41.85440444946289
End distance [m]: 159.58270263671875
End acceleration [m/s²]: -3.7955503463745117
Height min [m]: -91.7587890625 at tick 595
Height max [m]: 0 at tick 0
Speed min [m/s]: 6.699999809265137 at tick 0
Speed max [m/s]: 42.95576095581055 at tick 595
Normal min [g]: -0.5173187853334096 at tick 276
Normal max [g]: 4.597305746610901 at tick 579
Lateral min [g]: 0 at tick 0
Lateral max [g]: 0 at tick 0
```

```console
$ kexedit sample --help
Usage: kexedit sample <ride> <tick>
       kexedit sample --target <socket> <tick>

Read the four prescribed lanes without solving. Each tick is 10 ms.

Example: kexedit sample drop.kex 325
```

```console
$ kexedit sample drop.kex 325
Verdict: prescribed
Tick [tick]: 325
Pitch: normalG
Pitch [g]: -0.24410337973945131
Yaw: lateralG
Yaw [g]: 0
Roll: rollRadPerSecond
Roll [rad/s]: 0
Speed: free
```

```console
$ kexedit observe --help
Usage: kexedit observe <ride> <tick> [--offset <meters>]
       kexedit observe --target <socket> <tick> [--offset <meters>]

Show the solve verdict and realized motion, if available at the requested tick.
Positive offsets look ahead. Defaults to the host's offset or zero for a file.

Example: kexedit observe drop.kex 325 --offset 1
```

`observe --offset` takes meters. The native CLI accepts signed decimal values
and unsigned binary, octal or hexadecimal integers (`0b`, `0o`, `0x`). Round
once to the nearest binary64 value, ties to even. Reject nonfinite results.
For large integers this can differ from Bun 1.4.5, even on whether a value
overflows.

```console
$ kexedit observe --target ride.sock 325
Verdict: complete
Length [tick]: 650
End [tick]: 650
Observation: realized
Tick [tick]: 325
Offset [m]: 0
Normal [g]: -0.25922087270271854
Lateral [g]: 0
Longitudinal [g]: -0.00021868705852265844
Roll rate [rad/s]: 0
Speed [m/s]: 23.770206451416016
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
Verdict: unsatisfiable
Length [tick]: 650
End [tick]: 0
Refusal [tick]: 0
Refusal lane: forces
Refusal quantity: speed magnitude
Need [m/s]: 5
Have [m/s]: 0
End position x [m]: 0
End position y [m]: 0
End position z [m]: 0
End rotation x [1]: 0
End rotation y [1]: 0
End rotation z [1]: 0
End rotation w [1]: 1
End omega x [rad/s]: 0
End omega y [rad/s]: 0
End omega z [rad/s]: 0
End speed [m/s]: 0
End distance [m]: 0
End acceleration [m/s²]: 0
Height min [m]: 0 at tick 0
Height max [m]: 0 at tick 0
Speed min [m/s]: 0 at tick 0
Speed max [m/s]: 0 at tick 0
Normal min [g]: 1 at tick 0
Normal max [g]: 1 at tick 0
Lateral min [g]: 0 at tick 0
Lateral max [g]: 0 at tick 0
```

```console
$ kexedit observe drop.kex 0
Verdict: unsatisfiable
Length [tick]: 650
End [tick]: 0
Refusal [tick]: 0
Refusal lane: forces
Refusal quantity: speed magnitude
Need [m/s]: 5
Have [m/s]: 0
Observation: unavailable
Tick [tick]: 0
Offset [m]: 0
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
