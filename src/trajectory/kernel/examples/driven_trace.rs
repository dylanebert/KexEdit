//! Test-only bridge for sampled intents. Read rate, g, COM offset, rail offset
//! (zero if absent), friction, drag, mass and nine initial state fields, then
//! `rates|geometry|forces x y z driven TARGET LIMIT`
//! (or `... free`) per tick.
use kexedit_trajectory_kernel::{
    policy::{advance, Constants, Energy, Lane, Shape, Stop},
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
    let constants = Constants {
        g: read(),
        heart_to_com: read(),
        heart_to_rail: read(),
        friction: read(),
        drag: read(),
        mass: read(),
    };
    let mut state = State {
        position: [read(), read(), read()],
        rotation: [read(), read(), read(), read()],
        speed: read(),
        distance: read(),
    };
    state_row(state);
    for tick in 0.. {
        let Some(kind) = fields.next() else { break };
        let mut read = || number(fields.next());
        let vector = [read(), read(), read()];
        let shape = match kind {
            "rates" => Shape::Rates(vector),
            "geometry" => Shape::Geometry(vector),
            "forces" => {
                let [normal, lateral, roll] = vector;
                Shape::Forces {
                    normal,
                    lateral,
                    roll,
                }
            }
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
        match advance(&state, shape, energy, rate, constants, tick) {
            Ok((input, next)) => {
                let [x, y, z] = input.omega;
                println!("input {x} {y} {z} {}", input.a);
                state_row(next);
                state = next;
            }
            Err(Stop::Evaluation(error)) => {
                println!("error {}", error.diagnostic());
                break;
            }
            Err(Stop::Refused(refusal)) => {
                let (tick, need, have) = (refusal.tick, refusal.need, refusal.have);
                match &refusal.lane {
                    Lane::Forces(quantity) => println!(
                        "refusal {tick} unsatisfiable forces {need} {have} {}",
                        quantity.label()
                    ),
                    Lane::Energy => println!("refusal {tick} stalled energy {need} {have}"),
                }
                if let Some(error) = refusal.evaluation_error() {
                    println!("error {error}");
                }
                break;
            }
        }
    }
    Ok(())
}
