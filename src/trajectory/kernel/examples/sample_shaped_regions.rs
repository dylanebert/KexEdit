//! Native oracle driver: reads decoded fields, never precomputed samples.

use kexedit_trajectory_kernel::policy::{Energy, Intent, Shape};
use kexedit_trajectory_kernel::shaped_regions::{build, AngularSamples, Lane, Seed, Transition};
use kexedit_trajectory_kernel::shapes::ShapeParams;
use std::io::{self, Read};

fn main() {
    let mut data = String::new();
    io::stdin().read_to_string(&mut data).unwrap();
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

    let regions = match build(length, seeds, &spans, energy) {
        Ok(regions) => regions,
        Err(error) => {
            println!("error {error}");
            return;
        }
    };
    let intents = regions.resolve().unwrap();
    let speed = regions.speed();
    println!("length {}", speed.end);
    for (lane, quantity, regions) in regions.angular() {
        let lane = lane.label();
        let quantity = quantity.label();
        for region in regions {
            let (start, end) = (region.start, region.end);
            print!("region {lane} {start} {end} {quantity}");
            match &region.prescription {
                AngularSamples::Hold(value) => println!(" hold {value:?}"),
                AngularSamples::Transition(values) => {
                    println!(" transition");
                    for (i, value) in values.iter().enumerate() {
                        println!("sample {lane} {} {value:?}", start + i);
                    }
                }
            }
        }
    }
    print!("region speed {} {} ", speed.start, speed.end);
    match speed.prescription {
        Energy::Free => println!("free"),
        Energy::Driven { target, accel } => println!("speedMps hold {target:?} {accel:?}"),
    }
    for (tick, Intent { shape, energy }) in intents.into_iter().enumerate() {
        let Shape::Forces {
            normal,
            lateral,
            roll,
        } = shape
        else {
            panic!("unexpected shape at tick {tick}");
        };
        print!("intent {tick} forces {normal:?} {lateral:?} {roll:?} ");
        match energy {
            Energy::Free => println!("free"),
            Energy::Driven { target, accel } => println!("driven {target:?} {accel:?}"),
        }
    }
}
