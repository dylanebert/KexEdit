use kexedit_trajectory_kernel::placement::sample_station;
use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let mut words = input.split_whitespace();
    let count: usize = words.next().unwrap().parse().unwrap();
    let mut next = || words.next().unwrap().parse::<f64>().unwrap();
    let (spacing, length) = (next(), next());
    let directions = [next(), next()];
    let poses: Vec<_> = (0..count)
        .map(|_| std::array::from_fn(|_| next() as f32))
        .collect();
    for word in words {
        let station = word.parse().unwrap();
        let ([x, y, z], [qx, qy, qz, qw]) =
            sample_station(&poses, spacing, length, station, directions);
        println!("{station} {x} {y} {z} {qx} {qy} {qz} {qw}");
    }
}
