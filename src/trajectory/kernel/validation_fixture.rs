//! Decode trusted oracle fixture rows, not runtime input.

use super::{validate, Constants, Header};
use std::str::{FromStr, SplitWhitespace};

fn next<T: FromStr>(words: &mut SplitWhitespace<'_>) -> T {
    words.next().unwrap().parse().ok().unwrap()
}

pub(super) fn run(line: &str) -> String {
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
    validate(&header, &ticks).map_or_else(|error| error, |()| "ok".into())
}
