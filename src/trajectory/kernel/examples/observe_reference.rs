use kexedit_trajectory_kernel::observation::{at_tick, extrema, Observation, StationReader};
use kexedit_trajectory_kernel::policy::{ForceQuantity, Lane, Refusal};
use kexedit_trajectory_kernel::publication::{Row, Verdict};
use std::io::{self, Read};

fn print_observation(observation: Option<Observation>) {
    match observation {
        None => println!("null"),
        Some(o) => println!(
            "{} {} {} {} {} {}",
            o.lateral, o.normal, o.longitudinal, o.bank, o.roll_rad_per_second, o.speed_mps
        ),
    }
}

fn main() {
    let mut text = String::new();
    io::stdin().read_to_string(&mut text).unwrap();
    let mut words = text.split_whitespace();
    let first = words.next().unwrap();
    let displaced = first == "displaced";
    let reason = if displaced {
        words.next().unwrap()
    } else {
        first
    };
    let mut next = || words.next().unwrap().parse::<f64>().unwrap();
    let [g, count, queries] = std::array::from_fn(|_| next());
    let rate = if displaced { next() } else { 0.0 };
    let rows: Vec<_> = (0..count as usize)
        .map(|_| {
            let [x, y, z, w, qx, qy, qz, qw, speed, distance, pitch, yaw, roll, a, r0, r1] =
                std::array::from_fn(|_| next() as f32);
            Row {
                position: [x, y, z],
                w,
                rotation: [qx, qy, qz, qw],
                speed,
                distance,
                omega: [pitch, yaw, roll],
                a,
                reserved: [r0, r1],
            }
        })
        .collect();
    let tick = rows.len() - 1;
    let verdict = match reason {
        "complete" => Verdict::Complete,
        "stalled" => Verdict::Stalled(Refusal {
            tick,
            lane: Lane::Energy,
            need: 0.0,
            have: 0.0,
        }),
        "unsatisfiable" => Verdict::Unsatisfiable(Refusal {
            tick,
            lane: Lane::Forces(ForceQuantity::SpeedMagnitude),
            need: 5.0,
            have: f64::from(rows[tick].speed).abs(),
        }),
        _ => panic!("invalid end reason"),
    };
    for _ in 0..queries as usize {
        let tick = next();
        if displaced {
            match StationReader::new(&rows, &verdict, g, rate, next()) {
                Ok(reader) => print_observation(reader.read(tick)),
                Err(error) => println!("error: {}", error.message()),
            }
        } else {
            print_observation(at_tick(&rows, &verdict, g, tick));
        }
    }
    if !displaced {
        let e = extrema(&rows, g).unwrap();
        for r in [e.height, e.speed, e.normal, e.lateral] {
            println!(
                "{} {} {} {}",
                r.min.tick, r.min.value, r.max.tick, r.max.value
            );
        }
    }
    assert!(words.next().is_none());
}
