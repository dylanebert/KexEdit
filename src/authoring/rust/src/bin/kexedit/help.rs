pub const TOP: &str = "Usage: kexedit <command> [arguments]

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
";

const COMMANDS: &[(&str, &str)] = &[
    ("describe", TOP),
    (
        "solve",
        "Usage: kexedit solve <ride> [--json]
       kexedit solve --target <socket> [--json]

Show the solved prefix and extrema. A physical refusal is a result (exit 0).
--json  Include the full endpoint, extrema with ticks, and refusal details.

Example: kexedit solve drop.kex
",
    ),
    (
        "sample",
        "Usage: kexedit sample <ride> <tick> [--json]
       kexedit sample --target <socket> <tick> [--json]

Read all four prescribed lanes without solving. Each tick is 10 ms.
--json  Return the four lanes keyed by name, with quantity and value where set.

Example: kexedit sample drop.kex 325
",
    ),
    (
        "apply",
        "Usage: kexedit apply <ride> <ops> | kexedit apply --target <socket> <ops>

Edit a v5 ride in place. Save the inverse JSON from stdout to undo a file edit.
Use --ops-file <file> instead of inline JSON. A live host keeps its own history.

Example: kexedit apply drop.kex --ops-file edit.json > inverse.json
",
    ),
    (
        "observe",
        "Usage: kexedit observe <ride> <tick> [--offset <meters>] [--json]
       kexedit observe --target <socket> <tick> [--offset <meters>] [--json]

Read realized motion at a solved tick. Positive offsets look ahead along the ride.
Without --offset, use the host's offset or zero for a file.
--json  Include the solve verdict and an observation, or null if unavailable.

Example: kexedit observe drop.kex 325 --offset 1
",
    ),
    (
        "get",
        "Usage: kexedit get <ride> | kexedit get --target <socket>

Example: kexedit get drop.kex > copy.kex
",
    ),
    (
        "undo",
        "Usage: kexedit undo <ride> <inverse> | kexedit undo --target <socket>

Example: kexedit undo drop.kex --ops-file inverse.json
",
    ),
    (
        "host",
        "Usage: kexedit host <ride> --target <socket>
       kexedit host <ride> --target <socket> --view [--no-open] [--offset <m>]

--view     Print and open a private URL for a read-only browser view.
--no-open  Print the URL without opening a browser.
--offset   Set the view offset in meters. Live observe uses it by default.

Example: kexedit host drop.kex --target ride.sock --view --no-open --offset -1
",
    ),
    (
        "stop",
        "Usage: kexedit stop --target <socket>

Example: kexedit stop --target ride.sock
",
    ),
    (
        "capture",
        "Usage: kexedit capture <ride> --output <file> [--replace]
       kexedit capture --target <socket> --output <file> [--replace]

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
