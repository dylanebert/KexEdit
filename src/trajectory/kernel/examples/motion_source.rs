//! Native test transport for the motion-only feature.

use kexedit_trajectory_kernel::{
    execution::EndReason,
    motion::{evaluate, evaluate_prefix, Source},
    path_execution::{PassResult, PathExecution},
    policy::{Constants, Energy, Intent, Lane, Shape},
    publication::{Row, Verdict, VERSION},
    Input, State,
};
use std::io::{self, Read};

fn number(word: &str) -> f64 {
    if word == "nan" {
        f64::NAN
    } else {
        f64::from_bits(u64::from_str_radix(word, 16).unwrap())
    }
}

fn words(values: impl IntoIterator<Item = f64>) -> String {
    values
        .into_iter()
        .map(|n| {
            if n.is_nan() {
                "nan".into()
            } else {
                format!("{:016x}", n.to_bits())
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn packed_ticks(rows: &[Row]) -> String {
    words(rows.iter().flat_map(|r| {
        r.position
            .into_iter()
            .chain([r.w])
            .chain(r.rotation)
            .chain([r.speed, r.distance])
            .chain(r.omega)
            .chain([r.a])
            .chain(r.reserved)
            .map(f64::from)
    }))
}

fn snapshot(ride: &PathExecution, pass: Option<PassResult>) {
    if let Some(pass) = pass {
        println!(
            "pass {} {} {} {}",
            pass.generation, pass.restart, pass.dirty.start, pass.dirty.end
        );
    }
    let t = ride.execution();
    let reason = match t.end_reason() {
        EndReason::Complete => "complete",
        EndReason::Stalled => "stalled",
        EndReason::Unsatisfiable => "unsatisfiable",
    };
    assert_eq!(t.end_tick(), t.count() - 1);
    println!(
        "ticks {VERSION} {} {reason} {}",
        t.count(),
        packed_ticks(t.ticks())
    );
    let path = ride.path().unwrap();
    let h = &path.header;
    println!(
        "path {} {} {} {} {}",
        path.generation,
        h.version,
        h.count,
        words([h.spacing, h.length]),
        words(path.poses.iter().flatten().copied().map(f64::from))
    );
}

fn main() {
    let mut source = String::new();
    io::stdin().read_to_string(&mut source).unwrap();
    let mut lines = source.lines();
    let mut header = lines.next().unwrap().split_whitespace();
    let mut read = || number(header.next().unwrap());
    let length = read();
    let rate = read();
    let g = read();
    let heart_to_com = read();
    let rail = header.next().unwrap();
    let mut read = || number(header.next().unwrap());
    let constants = Constants {
        g,
        heart_to_com,
        heart_to_rail: (rail != "absent").then(|| number(rail)),
        friction: read(),
        drag: read(),
        mass: read(),
    };
    let initial = State {
        position: std::array::from_fn(|_| read()),
        rotation: std::array::from_fn(|_| read()),
        speed: read(),
        distance: read(),
    };
    let spacing = header.next();
    let intents: Vec<_> = lines
        .by_ref()
        .take_while(|line| *line != "edits")
        .map(|line| {
            let mut fields = line.split_whitespace();
            let shape = fields.next().unwrap();
            let [x, y, z] = std::array::from_fn(|_| number(fields.next().unwrap()));
            let shape = match shape {
                "rates" => Shape::Rates([x, y, z]),
                "geometry" => Shape::Geometry([x, y, z]),
                "forces" => Shape::Forces {
                    normal: x,
                    lateral: y,
                    roll: z,
                },
                _ => unreachable!(),
            };
            let energy = match fields.next().unwrap() {
                "driven" => Energy::Driven {
                    target: number(fields.next().unwrap()),
                    accel: number(fields.next().unwrap()),
                },
                "free" => Energy::Free,
                _ => unreachable!(),
            };
            Intent { shape, energy }
        })
        .collect();
    let source = Source {
        length,
        rate,
        constants,
        initial,
        intents: &intents,
    };
    if let Some(spacing) = spacing {
        match evaluate(source, (spacing != "default").then(|| number(spacing))) {
            Err(error) => println!("error {}", error.diagnostic()),
            Ok(result) => match result.execution {
                None => println!("none"),
                Some(mut ride) => {
                    println!(
                        "inputs {}",
                        words(
                            ride.execution()
                                .inputs()
                                .iter()
                                .flat_map(|input| input.omega.into_iter().chain([input.a]))
                        )
                    );
                    snapshot(&ride, None);
                    for line in lines {
                        let mut fields = line.split_whitespace();
                        let from = fields.next().unwrap().parse().unwrap();
                        let count = fields.next().unwrap().parse().unwrap();
                        let omega = std::array::from_fn(|_| number(fields.next().unwrap()));
                        let a = number(fields.next().unwrap());
                        match ride
                            .execution_mut()
                            .edit_inputs(from, &vec![Input { omega, a }; count])
                            .and_then(|_| ride.pass())
                        {
                            Ok(pass) => snapshot(&ride, Some(pass)),
                            Err(error) => {
                                println!("edit error {error}");
                                snapshot(&ride, None);
                            }
                        }
                    }
                }
            },
        }
        return;
    }
    let result = evaluate_prefix(source);
    let prefix = match result {
        Ok(prefix) => prefix,
        Err(error) => {
            println!("error {}", error.diagnostic());
            return;
        }
    };
    let t = prefix.trajectory;
    let (reason, refusal) = match &t.verdict {
        Verdict::Complete => ("complete", None),
        Verdict::Stalled(refusal) => ("stalled", Some(refusal)),
        Verdict::Unsatisfiable(refusal) => ("unsatisfiable", Some(refusal)),
    };
    let c = t.constants;
    println!(
        "{} {VERSION} {} {} {} {reason} {} {} {}",
        prefix.length,
        t.rows.len(),
        words([t.rate]),
        t.end_tick(),
        words([c.g, c.heart_to_com]),
        c.heart_to_rail
            .map_or_else(|| "absent".into(), |r| words([r])),
        words([c.friction, c.drag, c.mass])
    );
    if let Some(r) = refusal {
        let lane = match &r.lane {
            Lane::Energy => "energy -".to_owned(),
            Lane::Forces(quantity) => format!("forces {}", quantity.label()),
        };
        println!("{} {lane} {}", r.tick, words([r.need, r.have]));
    } else {
        println!("none");
    }
    println!("{}", packed_ticks(&t.rows));
    for input in t.inputs {
        println!("{}", words(input.omega.into_iter().chain([input.a])));
    }
}
