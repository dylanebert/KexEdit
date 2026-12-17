//! Native oracle transport for malformed packed prefixes.

use kexedit_trajectory_kernel::policy::Constants;
use kexedit_trajectory_kernel::publication::{validate, Header};
use std::io::{self, BufRead};
use std::str::{FromStr, SplitWhitespace};

fn next<T: FromStr>(words: &mut SplitWhitespace<'_>) -> T {
    words.next().unwrap().parse().ok().unwrap()
}

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut words = line.split_whitespace();
        let version = next(&mut words);
        let count = next(&mut words);
        let rate = next(&mut words);
        let end_tick = next(&mut words);
        let g = next(&mut words);
        let heart_to_com = next(&mut words);
        let mass = next(&mut words);
        let heart_to_rail = match words.next().unwrap() {
            "absent" => None,
            value => Some(value.parse().unwrap()),
        };
        let constants = Constants {
            g,
            heart_to_com,
            mass,
            heart_to_rail,
            friction: next(&mut words),
            drag: next(&mut words),
        };
        let ticks: Vec<f32> = words
            .map(|word| f32::from_bits(word.parse().unwrap()))
            .collect();
        let header = Header {
            version,
            count,
            rate,
            end_tick,
            constants,
        };
        match validate(&header, &ticks) {
            Ok(()) => println!("ok"),
            Err(diagnostic) => println!("{diagnostic}"),
        }
    }
}
