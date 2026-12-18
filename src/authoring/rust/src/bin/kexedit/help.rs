pub const TOP: &str = "Usage: kexedit <command> [arguments]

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
";

const COMMANDS: &[(&str, &str)] = &[
    (
        "solve",
        "Usage: kexedit solve <ride>
       kexedit solve --target <socket>

Show the verdict, last solved pose and extrema. Physical refusals exit 0.

Example: kexedit solve drop.kex
",
    ),
    (
        "sample",
        "Usage: kexedit sample <ride> <step>
       kexedit sample --target <socket> <step>

Read all four authored lanes without solving, even in an unsolved tail.
Step N runs from tick N to N+1 (10 ms); 0 <= N < length.
V5 shapes are evaluated at the step midpoint.

Example: kexedit sample drop.kex 324
",
    ),
    (
        "apply",
        "Usage: kexedit apply <ride> <ops> | kexedit apply --target <socket> <ops>

Edit a v5 ride in place and print inverse operations as JSON.
Use --ops-file <file> instead of inline JSON. A live host keeps its own history.

Pass a nonempty JSON list of ops on the ride, not the file revision.
Each op has a path \"p\" of member names and list indices, and one change:
  \"od\" + \"oi\" replace a member; \"oi\" adds an absent member; \"od\" removes one.
  \"li\" inserts a list item at an index; \"ld\" removes one.
A mismatched \"od\" or \"ld\" refuses the whole edit.

Shapes:
bezier takes params [c1, c2], absolute cubic controls in the transition's units;
linear, smoothstep, sineInOut, quadIn, quadOut, smootherstep take params null.

Example: kexedit apply drop.kex --ops-file edit.json > inverse.json
",
    ),
    (
        "observe",
        "Usage: kexedit observe <ride> <tick> [--offset <meters>]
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
",
    ),
    (
        "get",
        "Usage: kexedit get <ride> | kexedit get --target <socket>

Print canonical .kex JSON without changing the file. Accepts legacy .ride.json.

Example: kexedit get drop.kex > copy.kex
",
    ),
    (
        "undo",
        "Usage: kexedit undo <ride> <inverse> | kexedit undo --target <socket>

Atomically restore a v5 ride and print the restored document as JSON.
For a file, pass apply's inverse JSON inline or with --ops-file <file>.
For a host, undo its latest edit without passing operations.

Example: kexedit undo drop.kex --ops-file inverse.json
",
    ),
    (
        "host",
        "Usage: kexedit host <ride> --target <socket>
       kexedit host <ride> --target <socket> --view [--no-open] [--offset <m>]

Own the ride's writes and keep undo history for local clients until stopped.

--view     Print and open a private URL for a read-only browser view.
--no-open  Print the URL without opening a browser.
--offset   Set the view offset in meters. Live observe uses it by default.

Example: kexedit host drop.kex --target ride.sock --view --no-open --offset -1
",
    ),
    (
        "stop",
        "Usage: kexedit stop --target <socket>

Stop the host and release its socket and writer lock.

Example: kexedit stop --target ride.sock
",
    ),
    (
        "capture",
        "Usage: kexedit capture <ride> --output <file> [--replace]
       kexedit capture --target <socket> --output <file> [--replace]

Frame the solved path, save a PNG and print its path, size and camera as JSON.
Existing output is kept unless --replace is supplied. Requires the renderer.

Example: kexedit capture drop.kex --output drop.png
",
    ),
];

pub fn command(verb: &str) -> Option<&'static str> {
    COMMANDS
        .iter()
        .find(|&&(name, _)| name == verb)
        .map(|&(_, usage)| usage)
}

pub fn unknown(verb: &str) -> String {
    let hint = COMMANDS
        .iter()
        .find(|&&(name, _)| transposed(verb.as_bytes(), name.as_bytes()));
    match hint {
        Some((name, _)) => format!("Unknown command '{verb}'. Did you mean '{name}'?"),
        None => format!("Unknown command '{verb}'. Run kexedit --help for available commands."),
    }
}

fn transposed(actual: &[u8], known: &[u8]) -> bool {
    if actual.len() != known.len() {
        return false;
    }
    let Some(i) = actual.iter().zip(known).position(|(a, b)| a != b) else {
        return false;
    };
    i + 1 < actual.len()
        && actual[i] == known[i + 1]
        && actual[i + 1] == known[i]
        && actual[i + 2..] == known[i + 2..]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggests_only_one_adjacent_swap_of_a_known_verb() {
        for (typo, verb) in [("slove", "solve"), ("sapmle", "sample"), ("hsot", "host")] {
            assert_eq!(
                unknown(typo),
                format!("Unknown command '{typo}'. Did you mean '{verb}'?")
            );
        }
        for typo in [
            "solv", "sovleX", "svloe", "samplf", "solvf", "éolv", "sample",
        ] {
            assert_eq!(
                unknown(typo),
                format!("Unknown command '{typo}'. Run kexedit --help for available commands.")
            );
        }
    }
}
