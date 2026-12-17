//! Stage check adapter: layouts from TypeGPU, ticks and poses as binary32 words.
use kexedit_trajectory_kernel::spatial::prepare;
use std::io::{self, Read, Write};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let mut fields = input.split_whitespace();
    let [tick, pos, rot, dist, stride, position, w, rotation, capacity]: [usize; 9] =
        std::array::from_fn(|_| fields.next().unwrap().parse().unwrap());
    let spacing = fields.next().unwrap().parse().unwrap();
    let ticks: Vec<_> = fields.map(|x| f32::from_bits(x.parse().unwrap())).collect();
    assert_eq!(ticks.len() % tick, 0);
    let distance = |i| ticks[i * tick + dist];
    let prepared = prepare(ticks.len() / tick, distance, spacing, capacity).unwrap();
    let count = prepared.stations().len();
    let mut poses = vec![f32::NAN; count * stride];
    let frame = |i: usize| {
        let row = &ticks[i * tick..][..tick];
        (
            std::array::from_fn(|c| f64::from(row[pos + c])),
            std::array::from_fn(|c| f64::from(row[rot + c])),
        )
    };
    prepared.resample(frame, distance, |i, p, q| {
        let row = &mut poses[i * stride..][..stride];
        row[position..][..3].copy_from_slice(&p);
        row[w] = 0.0;
        row[rotation..][..4].copy_from_slice(&q);
    });
    let mut out = io::stdout().lock();
    write!(out, "{count} {spacing} {}", prepared.length()).unwrap();
    for value in poses {
        write!(out, " {}", value.to_bits()).unwrap();
    }
    writeln!(out).unwrap();
}
