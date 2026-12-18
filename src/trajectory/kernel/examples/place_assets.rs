use kexedit_trajectory_kernel::placement::{place_asset, TickStations};
use std::io::{self, Read};

fn main() {
    let mut text = String::new();
    io::stdin().read_to_string(&mut text).unwrap();
    let mut words = text.split_whitespace();
    let mut next = || words.next().unwrap().parse::<f64>().unwrap();
    let [count, spacing, length, ticks, stride, distance, queries] =
        std::array::from_fn(|_| next());
    let poses: Vec<_> = (0..count as usize)
        .map(|_| std::array::from_fn(|_| next() as f32))
        .collect();
    let rows: Vec<_> = (0..ticks as usize * stride as usize)
        .map(|_| next() as f32)
        .collect();
    let traversal = TickStations::from_distances(ticks as usize, |i| {
        rows[i * stride as usize + distance as usize]
    });
    print!(
        "{} {} {}",
        traversal.order, traversal.directions[0], traversal.directions[1]
    );
    for s in &traversal.stations {
        print!(" {s}");
    }
    println!();
    for _ in 0..queries as usize {
        let tick = next() as usize;
        let station = traversal.station(tick, next());
        let wheelbase = next();
        let offset = std::array::from_fn(|_| next());
        let ([x, y, z], [qx, qy, qz, qw]) = place_asset(
            &poses,
            spacing,
            length,
            station,
            wheelbase,
            offset,
            traversal.directions,
        );
        println!("{station} {x} {y} {z} {qx} {qy} {qz} {qw}");
    }
}
