//! Text transport shared by the native debug and release target oracles.
use super::policy::{Energy, Intent, Shape};
use super::shaped_regions::{build, AngularSamples, Lane, Seed, ShapedRegions, Transition};
use super::shapes::ShapeParams;
use core::fmt::Write;

pub fn decode(data: &str) -> Result<ShapedRegions, super::shaped_regions::Error<'_>> {
    let mut input = data.split_whitespace();
    let mut token = || input.next().expect("missing field");
    let length = token().parse().unwrap();
    let seeds = core::array::from_fn(|_| match token() {
        "none" => None,
        quantity => Some(Seed {
            quantity,
            value: token().parse().unwrap(),
        }),
    });
    let energy = match token() {
        "free" => Energy::Free,
        "driven" => Energy::Driven {
            target: token().parse().unwrap(),
            accel: token().parse().unwrap(),
        },
        other => panic!("unknown energy {other}"),
    };
    let spans: Vec<_> = (0..token().parse::<usize>().unwrap())
        .map(|_| Transition {
            lane: match token() {
                "pitch" => Lane::Pitch,
                "yaw" => Lane::Yaw,
                "roll" => Lane::Roll,
                "speed" => Lane::Speed,
                other => panic!("unknown lane {other}"),
            },
            start: token().parse().unwrap(),
            end: token().parse().unwrap(),
            to: token().parse().unwrap(),
            shape: token(),
            params: match token() {
                "null" => ShapeParams::Null,
                "pair" => ShapeParams::Pair([token().parse().unwrap(), token().parse().unwrap()]),
                other => panic!("unknown shape parameter encoding {other}"),
            },
        })
        .collect();
    assert!(input.next().is_none(), "excess input");

    build(length, seeds, &spans, energy)
}

pub fn render(regions: &ShapedRegions, intents: &[Intent]) -> String {
    let mut out = String::new();
    let speed = regions.speed();
    writeln!(out, "length {}", speed.end).unwrap();
    for (lane, quantity, regions) in regions.angular() {
        let lane = lane.label();
        let quantity = quantity.label();
        for region in regions {
            let (start, end) = (region.start, region.end);
            write!(out, "region {lane} {start} {end} {quantity}").unwrap();
            match &region.prescription {
                AngularSamples::Hold(value) => writeln!(out, " hold {value:?}").unwrap(),
                AngularSamples::Transition(values) => {
                    writeln!(out, " transition").unwrap();
                    for (i, value) in values.iter().enumerate() {
                        writeln!(out, "sample {lane} {} {value:?}", start + i).unwrap();
                    }
                }
            }
        }
    }
    write!(out, "region speed {} {} ", speed.start, speed.end).unwrap();
    match speed.prescription {
        Energy::Free => writeln!(out, "free").unwrap(),
        Energy::Driven { target, accel } => {
            writeln!(out, "speedMps hold {target:?} {accel:?}").unwrap()
        }
    }
    for (tick, Intent { shape, energy }) in intents.iter().copied().enumerate() {
        let Shape::Forces {
            normal,
            lateral,
            roll,
        } = shape
        else {
            panic!("unexpected shape at tick {tick}");
        };
        write!(out, "intent {tick} forces {normal:?} {lateral:?} {roll:?} ").unwrap();
        match energy {
            Energy::Free => writeln!(out, "free").unwrap(),
            Energy::Driven { target, accel } => {
                writeln!(out, "driven {target:?} {accel:?}").unwrap()
            }
        }
    }
    out
}
