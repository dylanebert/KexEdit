//! Test-only bridge for sampled driven intents. Read rate and nine initial state
//! fields, then `rates|geometry x y z driven TARGET LIMIT` (or `... free`) per tick.
use kexedit_trajectory_kernel::{
    policy::{advance, Energy, Shape},
    State,
};
use std::io::{self, Read};

fn state_row(state: State) {
    print!("state");
    for value in state
        .position
        .into_iter()
        .chain(state.rotation)
        .chain([state.speed, state.distance])
    {
        print!(" {value}");
    }
    println!();
}

fn main() -> io::Result<()> {
    let mut text = String::new();
    io::stdin().read_to_string(&mut text)?;
    let mut fields = text.split_whitespace();
    let number = |s: Option<&str>| s.unwrap().parse::<f64>().unwrap();
    let rate = number(fields.next());
    let mut read = || number(fields.next());
    let mut state = State {
        position: [read(), read(), read()],
        rotation: [read(), read(), read(), read()],
        speed: read(),
        distance: read(),
    };
    state_row(state);
    while let Some(kind) = fields.next() {
        let mut read = || number(fields.next());
        let vector = [read(), read(), read()];
        let shape = match kind {
            "rates" => Shape::Rates(vector),
            "geometry" => Shape::Geometry(vector),
            _ => panic!("unknown shape: {kind}"),
        };
        let energy = match fields.next().unwrap() {
            "driven" => Energy::Driven {
                target: number(fields.next()),
                accel: number(fields.next()),
            },
            "free" => Energy::Free,
            kind => panic!("unknown energy: {kind}"),
        };
        match advance(&state, shape, energy, rate) {
            Ok((input, next)) => {
                let [x, y, z] = input.omega;
                println!("input {x} {y} {z} {}", input.a);
                state_row(next);
                state = next;
            }
            Err(error) => {
                println!("error {}", error.diagnostic());
                break;
            }
        }
    }
    Ok(())
}
