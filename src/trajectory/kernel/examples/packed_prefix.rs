//! Native oracle transport; stdin contains one sampled policy case per line.

use kexedit_trajectory_kernel::policy::{Constants, Energy, Intent, Shape};
use kexedit_trajectory_kernel::publication::{publish, Row, Verdict, VERSION};
use kexedit_trajectory_kernel::State;
use std::io::{self, BufRead};
use std::mem::{offset_of, size_of, size_of_val, transmute};

fn number<'a>(words: &mut impl Iterator<Item = &'a str>) -> f64 {
    words.next().unwrap().parse().unwrap()
}

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut words = line.split_whitespace();
        let id = words.next().unwrap();
        let rate = number(&mut words);
        let g = number(&mut words);
        let heart_to_com = number(&mut words);
        let heart_to_rail = match words.next().unwrap() {
            "absent" => None,
            s => Some(s.parse().unwrap()),
        };
        let constants = Constants {
            g,
            heart_to_com,
            heart_to_rail,
            friction: number(&mut words),
            drag: number(&mut words),
            mass: number(&mut words),
        };
        let initial = State {
            position: std::array::from_fn(|_| number(&mut words)),
            rotation: std::array::from_fn(|_| number(&mut words)),
            speed: number(&mut words),
            distance: number(&mut words),
        };
        let mut intents = Vec::new();
        while let Some(shape) = words.next() {
            let [x, y, z] = std::array::from_fn(|_| number(&mut words));
            let shape = match shape {
                "rates" => Shape::Rates([x, y, z]),
                "forces" => Shape::Forces {
                    normal: x,
                    lateral: y,
                    roll: z,
                },
                _ => panic!("unexpected shape {shape}"),
            };
            let energy = match words.next().unwrap() {
                "free" => Energy::Free,
                "driven" => Energy::Driven {
                    target: number(&mut words),
                    accel: number(&mut words),
                },
                tag => panic!("unexpected energy {tag}"),
            };
            intents.push(Intent { shape, energy });
        }
        let publication = match publish(initial, &intents, rate, constants) {
            Ok(publication) => publication,
            Err(error) => {
                println!("{id} error {}", error.diagnostic());
                continue;
            }
        };
        let c = publication.constants;
        let verdict = match publication.verdict {
            Verdict::Complete => "complete",
            Verdict::Stalled(_) => "stalled",
            Verdict::Unsatisfiable(_) => "unsatisfiable",
        };
        println!(
            "{id} {VERSION} {} {} {verdict} {} {} {} {} {} {} {}",
            publication.rows.len(),
            publication.rate,
            publication.end_tick(),
            c.g,
            c.heart_to_com,
            c.heart_to_rail
                .map_or_else(|| "absent".into(), |v| v.to_string()),
            c.friction,
            c.drag,
            c.mass
        );
        let first = &publication.rows[0];
        print!("{}", size_of::<Row>());
        macro_rules! field_layout {
            ($($field:ident),+) => { $(
                print!(" {}:{}:{}", stringify!($field), offset_of!(Row, $field), size_of_val(&first.$field));
            )+ };
        }
        field_layout!(position, w, rotation, speed, distance, omega, a, reserved);
        println!();
        for row in publication.rows {
            const WORDS: usize = size_of::<Row>() / size_of::<f32>();
            // SAFETY: Row is repr(C) and consists exclusively of f32 scalars and
            // arrays with the same alignment; every word is initialized, with no padding.
            let bits: [u32; WORDS] = unsafe { transmute(row) };
            for value in bits {
                print!("{value} ");
            }
        }
        println!();
    }
}
