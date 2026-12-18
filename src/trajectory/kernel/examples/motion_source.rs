//! Native and standalone WASM test transport for the motion-only feature.

use kexedit_trajectory_kernel::{
    execution::EndReason,
    motion::{evaluate, evaluate_prefix, Prefix, Source},
    path_execution::{PassResult, PathExecution},
    policy::{Constants, Energy, Intent, Lane, Shape},
    publication::{Row, Verdict, VERSION},
    Input, State,
};
use std::fmt::Write as _;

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

fn streams(ride: &PathExecution) -> [String; 2] {
    let t = ride.execution();
    let reason = match t.end_reason() {
        EndReason::Complete => "complete",
        EndReason::Stalled => "stalled",
        EndReason::Unsatisfiable => "unsatisfiable",
    };
    assert_eq!(t.end_tick(), t.count() - 1);
    let path = ride.path().unwrap();
    let h = &path.header;
    [
        format!(
            "{VERSION} {} {reason} {}",
            t.count(),
            packed_ticks(t.ticks())
        ),
        format!(
            "{} {} {} {}",
            h.version,
            h.count,
            words([h.spacing, h.length]),
            words(path.poses.iter().flatten().copied().map(f64::from))
        ),
    ]
}

fn write_pass(out: &mut String, pass: Result<PassResult, String>) {
    match pass {
        Ok(pass) => writeln!(
            out,
            "pass {} {} {} {}",
            pass.generation, pass.restart, pass.dirty.start, pass.dirty.end
        )
        .unwrap(),
        Err(error) => writeln!(out, "edit error {error}").unwrap(),
    }
}

fn write_streams(out: &mut String, ride: &PathExecution, [ticks, path]: [String; 2]) {
    writeln!(out, "ticks {ticks}").unwrap();
    writeln!(out, "path {} {path}", ride.path().unwrap().generation).unwrap();
}

fn run(source: &str) -> String {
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
    let source = || Source {
        length,
        rate,
        constants,
        initial,
        intents: &intents,
    };
    let mut out = String::new();
    let Some(spacing) = spacing else {
        match evaluate_prefix(source()) {
            Ok(prefix) => write_prefix(&mut out, prefix),
            Err(error) => writeln!(out, "error {}", error.diagnostic()).unwrap(),
        }
        return out;
    };
    let spacing = (spacing != "default").then(|| number(spacing));
    let mut lines = lines.peekable();
    let result = match evaluate(source(), spacing) {
        Ok(result) => result,
        Err(error) => return format!("error {}\n", error.diagnostic()),
    };
    write_prefix(&mut out, result.prefix);
    writeln!(out, "execution").unwrap();
    let Some(mut ride) = result.execution else {
        writeln!(out, "none").unwrap();
        return out;
    };
    writeln!(
        out,
        "inputs {}",
        words(
            ride.execution()
                .inputs()
                .iter()
                .flat_map(|input| input.omega.into_iter().chain([input.a]))
        )
    )
    .unwrap();
    write_streams(&mut out, &ride, streams(&ride));
    if lines.peek().is_none() {
        return out;
    }
    let mut fresh = evaluate(source(), spacing).unwrap().execution.unwrap();
    for line in lines {
        let mut fields = line.split_whitespace();
        let from = fields.next().unwrap().parse().unwrap();
        let count = fields.next().unwrap().parse().unwrap();
        let omega = std::array::from_fn(|_| number(fields.next().unwrap()));
        let a = number(fields.next().unwrap());
        let inputs = vec![Input { omega, a }; count];
        let pass = ride
            .execution_mut()
            .edit_inputs(from, &inputs)
            .and_then(|_| ride.pass());
        let fresh_pass = fresh
            .execution_mut()
            .edit_inputs(from, &inputs)
            .and_then(|_| {
                // Drop every checkpoint without changing inputs, limits or verdict.
                fresh.execution_mut().set_initial(initial);
                fresh.pass()
            });
        let resumed = streams(&ride);
        if pass.as_ref().err() != fresh_pass.as_ref().err()
            || fresh_pass.is_ok_and(|p| p.restart != 0)
            || resumed != streams(&fresh)
            || ride.path().unwrap().generation != fresh.path().unwrap().generation
        {
            writeln!(out, "fresh solve mismatch after edit at input {from}").unwrap();
        }
        write_pass(&mut out, pass);
        write_streams(&mut out, &ride, resumed);
    }
    out
}

fn write_prefix(out: &mut String, prefix: Prefix) {
    let t = prefix.trajectory;
    let (reason, refusal) = match &t.verdict {
        Verdict::Complete => ("complete", None),
        Verdict::Stalled(refusal) => ("stalled", Some(refusal)),
        Verdict::Unsatisfiable(refusal) => ("unsatisfiable", Some(refusal)),
    };
    let c = t.constants;
    writeln!(
        out,
        "{} {VERSION} {} {} {} {reason} {} {} {}",
        prefix.length,
        t.rows.len(),
        words([t.rate]),
        t.end_tick(),
        words([c.g, c.heart_to_com]),
        c.heart_to_rail
            .map_or_else(|| "absent".into(), |r| words([r])),
        words([c.friction, c.drag, c.mass])
    )
    .unwrap();
    if let Some(r) = refusal {
        let lane = match &r.lane {
            Lane::Energy => "energy -".to_owned(),
            Lane::Forces(quantity) => format!("forces {}", quantity.label()),
        };
        writeln!(out, "{} {lane} {}", r.tick, words([r.need, r.have])).unwrap();
    } else {
        writeln!(out, "none").unwrap();
    }
    writeln!(out, "{}", packed_ticks(&t.rows)).unwrap();
    for input in t.inputs {
        writeln!(out, "{}", words(input.omega.into_iter().chain([input.a]))).unwrap();
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    use std::io::{self, Read};
    let mut source = String::new();
    io::stdin().read_to_string(&mut source).unwrap();
    print!("{}", run(&source));
}

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(target_arch = "wasm32")]
mod standalone {
    use std::cell::RefCell;

    thread_local! {
        static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        static OUTPUT: RefCell<String> = const { RefCell::new(String::new()) };
    }

    #[no_mangle]
    extern "C" fn motion_input(len: u32) -> *mut u8 {
        INPUT.with_borrow_mut(|input| {
            input.resize(len as usize, 0);
            input.as_mut_ptr()
        })
    }

    #[no_mangle]
    extern "C" fn motion_run() -> u32 {
        let result = INPUT.with_borrow(|input| super::run(std::str::from_utf8(input).unwrap()));
        let len = result.len();
        OUTPUT.set(result);
        len as u32
    }

    #[no_mangle]
    extern "C" fn motion_output() -> *const u8 {
        OUTPUT.with_borrow(|output| output.as_ptr())
    }
}
