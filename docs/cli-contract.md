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
`PATH`). Put `--probe` before `--` for the exact sample and boundary controls
and, in native mode, rejection of `--json`. Use `--files` for file operations
without starting a Unix socket host.

Copy `src/authoring/first-drop.kex` to `drop.kex` and `live.kex` in a scratch
directory and run the examples there. Start `kexedit host live.kex --target ride.sock`
in another shell before the first live example. End with
`kexedit stop --target ride.sock`.

Help and results go to stdout. An unknown command or refused edit prints a
stderr diagnostic and exits 1. A physical refusal goes to stdout and exits 0;
a solve evaluation error goes to stderr and exits 2.

Native inspection prints the same text to a terminal or a pipe, for a file or
live target. `sample` starts with the input step number and gives each lane's
quantity, value and unit, or `free`. It does not solve: step N starts at tick N,
ends at N+1 (10 ms later), and exists for `0 <= N < length`, even in an unsolved
tail. V5 shapes are evaluated at the step midpoint.

`solve` and `observe` start with the solve verdict (`complete`, `stalled` or
`unsatisfiable`). `Ticks: end of length` gives the last solved tick and authored
length. Extrema give the minimum and maximum with their tick indices (`@N`).
Numbers round-trip, including `-0`, and may use decimal exponents.

The endpoint is the last good row, even after a refusal. Position and omega
are in x, y, z order; rotation is a unit quaternion in x, y, z, w order.
Omega gives pitch, yaw and roll rates about local +X, +Y and −Z. Acceleration
is signed along local forward (−Z). For a force refusal, `Need` states the
required comparison and `Have` reports the rejected value. An energy refusal
reports the speed check without a direction-independent inequality.
`observe` reports the requested boundary and offset even without a reading.
At zero offset, tick N reads the reference heart's state at the end of the
incoming step N−1, not step N's prescription. Tick 0 uses the initial state
and the first step's motion when one was solved; an immediate refusal has no
reading. The last solved boundary can be read even if there is no next input
step. `get`, `apply` and `undo` still print JSON. TypeScript readers can
use [the inspection parser](../scripts/native-inspection.ts).

```console
$ kexedit --help
Usage: kexedit <command> [arguments]

Inspect   solve    Evaluate motion and summarize the ride
          sample   Read an authored input step
          observe  Read speed, forces and roll rate at a solved tick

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
Ticks: 650 of 650
Signed distance [m]: 159.58270263671875
Height [m]: min -91.7587890625 @595 max 0 @0
Speed [m/s]: min 6.699999809265137 @0 max 42.95576095581055 @595
Normal [g]: min -0.5173187853334096 @276 max 4.597305746610901 @579
Lateral [g]: min 0 @0 max 0 @0
Position [m]: 0 -86.9980239868164 -105.8514633178711
Rotation [xyzw]: 0.19884876906871796 0 0 0.9800301790237427
Omega [rad/s]: 0.6182672381401062 0 0
End speed [m/s]: 41.85440444946289
End acceleration [m/s²]: -3.7955503463745117
```

```console
$ kexedit sample --help
Usage: kexedit sample <ride> <step>
       kexedit sample --target <socket> <step>

Read all four authored lanes without solving, even in an unsolved tail.
Step N runs from tick N to N+1 (10 ms); 0 <= N < length.
V5 shapes are evaluated at the step midpoint.

Example: kexedit sample drop.kex 324
```

```console
$ kexedit sample drop.kex 324
Input step: 324 (starts at tick 324)
Pitch: normalG -0.2553604450872734 g
Yaw: lateralG 0 g
Roll: rollRadPerSecond 0 rad/s
Speed: free
```

```console
$ kexedit observe --help
Usage: kexedit observe <ride> <tick> [--offset <meters>]
       kexedit observe --target <socket> <tick> [--offset <meters>]

Read speed, forces and roll rate, including at the last solved tick.
At zero offset, tick N uses the state and rates at the end of step N-1.
Tick 0 uses the initial state and first step's rates, if available.

--offset moves the reading along the path in meters (positive ahead).
Speed and forward acceleration stay at the requested tick. Loads use the
station's orientation. Angular rates, including the reported roll rate, are
scaled by tick speed / station speed. Nonzero offsets require forward travel
and a moving station on the solved path.
The default is zero for a file or the host's configured offset.

Example: kexedit observe drop.kex 325
```

Step 324 requests about −0.25536 g. The solver uses the starting speed and
orientation to choose the pitch rate, then holds that rate for 10 ms. At tick
325, the speed and orientation have changed, so the same rate gives about
−0.25922 g. Even at zero offset, the end load need not equal the input.

An offset changes the position on the train, not the time. For example, if
the train is moving at 6 m/s and a station was traversed at 9 m/s with a
roll rate of 1 rad/s, the reported rate there is 2/3 rad/s. Longitudinal g
can change with the slope even though forward acceleration stays the same.

`--offset` accepts signed decimals and unsigned binary, octal or hexadecimal integers (`0b`, `0o`, `0x`). Round
once to the nearest binary64 value, ties to even. Reject nonfinite results.
For large integers this can differ from Bun 1.4.5, even on whether a value
overflows.

```console
$ kexedit observe --target ride.sock 325
Verdict: complete
Ticks: 650 of 650
Observation: realized
Observation tick: 325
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

Edit a v5 ride in place and print inverse operations as JSON.
Use --ops-file <file> instead of inline JSON. A live host keeps its own history.

Pass a nonempty JSON list of ops on the ride, not the file revision.
Each op has a path "p" of member names and list indices, and one change:
  "od" + "oi" replace a member; "oi" adds an absent member; "od" removes one.
  "li" inserts a list item at an index; "ld" removes one.
A mismatched "od" or "ld" refuses the whole edit.

Shapes:
bezier takes params [c1, c2], absolute cubic controls in the transition's units;
linear, smoothstep, sineInOut, quadIn, quadOut, smootherstep take params null.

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
Ticks: 0 of 650
Refusal tick: 0
Refusal lane: forces
Refusal quantity: speed magnitude
Need [m/s]: >= 5
Have [m/s]: 0
Signed distance [m]: 0
Height [m]: min 0 @0 max 0 @0
Speed [m/s]: min 0 @0 max 0 @0
Normal [g]: min 1 @0 max 1 @0
Lateral [g]: min 0 @0 max 0 @0
Position [m]: 0 0 0
Rotation [xyzw]: 0 0 0 1
Omega [rad/s]: 0 0 0
End speed [m/s]: 0
End acceleration [m/s²]: 0
```

```console
$ kexedit observe drop.kex 0
Verdict: unsatisfiable
Ticks: 0 of 650
Refusal tick: 0
Refusal lane: forces
Refusal quantity: speed magnitude
Need [m/s]: >= 5
Have [m/s]: 0
Observation: unavailable
Observation tick: 0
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
