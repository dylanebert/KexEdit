//! Native oracle driver for normalized regions; stdin/stdout are test transport only.

use kexedit_trajectory_kernel::policy::{Energy, Intent, Shape};
use kexedit_trajectory_kernel::prescriptions::{resolve, Lanes, Quantity, Region, Samples, Speed};
use std::io::{self, Read};
use std::str::SplitWhitespace;

fn token<'a>(input: &mut SplitWhitespace<'a>) -> &'a str {
    input.next().unwrap()
}

fn number<T: std::str::FromStr>(input: &mut SplitWhitespace<'_>) -> T {
    token(input).parse().ok().unwrap()
}

// A scalar is encoded as one float preceded by `scalar`; otherwise the tag
// is the sample count. Own the samples until the resolver has returned.
enum OwnedSamples {
    Scalar(f64),
    PerTick(Vec<f64>),
}

impl OwnedSamples {
    fn read(input: &mut SplitWhitespace<'_>) -> Self {
        match token(input) {
            "scalar" => Self::Scalar(number(input)),
            count => Self::PerTick(
                (0..count.parse::<usize>().unwrap())
                    .map(|_| number(input))
                    .collect(),
            ),
        }
    }

    fn view(&self) -> Samples<'_> {
        match self {
            Self::Scalar(value) => Samples::Scalar(*value),
            Self::PerTick(values) => Samples::PerTick(values),
        }
    }
}

fn regions<T>(
    input: &mut SplitWhitespace<'_>,
    read: impl Fn(&mut SplitWhitespace<'_>) -> T,
) -> Vec<Region<T>> {
    (0..number::<usize>(input))
        .map(|_| Region {
            start: number(input),
            end: number(input),
            prescription: read(input),
        })
        .collect()
}

fn angular(input: &mut SplitWhitespace<'_>) -> (Quantity, OwnedSamples) {
    use Quantity::*;
    let quantity = match token(input) {
        "normalG" => NormalG,
        "lateralG" => LateralG,
        "pitchRadPerSecond" => PitchRadPerSecond,
        "yawRadPerSecond" => YawRadPerSecond,
        "rollRadPerSecond" => RollRadPerSecond,
        "pitchRadPerMeter" => PitchRadPerMeter,
        "yawRadPerMeter" => YawRadPerMeter,
        "rollRadPerMeter" => RollRadPerMeter,
        other => panic!("unknown angular quantity: {other}"),
    };
    (quantity, OwnedSamples::read(input))
}

fn view<'a, T, U>(regions: &'a [Region<T>], borrow: impl Fn(&'a T) -> U) -> Vec<Region<U>> {
    regions
        .iter()
        .map(|r| Region {
            start: r.start,
            end: r.end,
            prescription: borrow(&r.prescription),
        })
        .collect()
}

fn main() {
    let mut data = String::new();
    io::stdin().read_to_string(&mut data).unwrap();
    let mut input = data.split_whitespace();
    let length = number(&mut input);
    let pitch = regions(&mut input, angular);
    let yaw = regions(&mut input, angular);
    let roll = regions(&mut input, angular);
    let speed = regions(&mut input, |input| match token(input) {
        "free" => None,
        "speedMps" => Some((OwnedSamples::read(input), OwnedSamples::read(input))),
        other => panic!("unknown speed quantity: {other}"),
    });
    assert!(input.next().is_none(), "excess input");
    fn angular_view((quantity, samples): &(Quantity, OwnedSamples)) -> (Quantity, Samples<'_>) {
        (*quantity, samples.view())
    }
    let lanes = Lanes {
        pitch: &view(&pitch, angular_view),
        yaw: &view(&yaw, angular_view),
        roll: &view(&roll, angular_view),
        speed: &view(&speed, |samples| match samples {
            None => Speed::Free,
            Some((target, accel)) => Speed::Driven {
                target: target.view(),
                accel: accel.view(),
            },
        }),
    };
    let mut output = vec![
        Intent {
            shape: Shape::Rates([0.0; 3]),
            energy: Energy::Free
        };
        length
    ];
    if let Err(error) = resolve(lanes, &mut output) {
        println!("error {error}");
        return;
    }
    for Intent { shape, energy } in output {
        let (tag, [x, y, z]) = match shape {
            Shape::Rates(vector) => ("rates", vector),
            Shape::Geometry(vector) => ("geometry", vector),
            Shape::Forces {
                normal,
                lateral,
                roll,
            } => ("forces", [normal, lateral, roll]),
        };
        print!("{tag} {x:?} {y:?} {z:?} ");
        match energy {
            Energy::Free => println!("free"),
            Energy::Driven { target, accel } => println!("driven {target:?} {accel:?}"),
        }
    }
}
