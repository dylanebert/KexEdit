//! Test bridge: read dt, nine initial state fields, then four fields per input.
//! Print one row of nine round-trippable f64 values per tick, including tick zero.
use kexedit_trajectory_kernel::{march, Input, State};
use std::io::{self, Read, Write};

fn main() -> io::Result<()> {
    let mut text = String::new();
    io::stdin().read_to_string(&mut text)?;
    let mut fields = text.split_whitespace().map(|s| s.parse::<f64>().unwrap());
    let dt = fields.next().unwrap();
    let mut read = || fields.next().unwrap();
    let initial = State {
        position: [read(), read(), read()],
        rotation: [read(), read(), read(), read()],
        speed: read(),
        distance: read(),
    };
    let rows = fields.collect::<Vec<_>>();
    let mut chunks = rows.chunks_exact(4);
    let inputs = chunks
        .by_ref()
        .map(|r| Input {
            omega: [r[0], r[1], r[2]],
            a: r[3],
        })
        .collect::<Vec<_>>();
    assert!(chunks.remainder().is_empty(), "partial input row");
    let mut out = io::BufWriter::new(io::stdout().lock());
    for state in march(initial, &inputs, dt) {
        for value in state
            .position
            .into_iter()
            .chain(state.rotation)
            .chain([state.speed, state.distance])
        {
            write!(out, "{value} ")?;
        }
        writeln!(out)?;
    }
    out.flush()
}
