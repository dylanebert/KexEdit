#[path = "../../src/authoring/legacy_keys.rs"]
mod legacy_keys;
#[path = "../../src/authoring/legacy_regions.rs"]
mod legacy_regions;
mod legacy_spans;

use kexedit_trajectory_kernel::{
    policy::{Energy, Intent, Shape},
    prescriptions::{resolve, Samples, Speed},
};
use legacy_keys::{Ease, Pin, SamplingKey};
use legacy_regions::{build, Span, Transition};

const CASES: &str = include_str!("legacy-region-cases.tsv");
const REFERENCE: &str = include_str!("legacy-region-reference.tsv");

fn keys(text: &str) -> Vec<SamplingKey<'static>> {
    text.split(',')
        .map(|key| {
            let parts: Vec<_> = key.split(':').collect();
            SamplingKey {
                tick: parts[0].parse().unwrap(),
                value: parts[1].parse().unwrap(),
                ease: match parts[2] {
                    "h" => Ease::Hold,
                    "l" => Ease::Linear,
                    other => panic!("unknown key ease {other}"),
                },
            }
        })
        .collect()
}

fn pins(text: &str) -> Vec<Pin> {
    text.split(',')
        .map(|pin| {
            let (offset, value) = pin.split_once(':').unwrap();
            Pin {
                offset: offset.parse().unwrap(),
                value: value.parse().unwrap(),
            }
        })
        .collect()
}

fn samples(values: Samples<'_>) -> String {
    match values {
        Samples::Scalar(value) => value.to_string(),
        Samples::PerTick(values) => format!(
            "[{}]",
            values
                .iter()
                .map(f64::to_string)
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}

fn main() {
    let mut reference = REFERENCE.lines();
    for case in CASES.split("\ncase\t").skip(1) {
        let mut lines = case.lines();
        let (name, version) = lines.next().unwrap().split_once('\t').unwrap();
        assert_eq!(reference.next(), Some(name));
        let mut span_keys = Vec::new();
        let mut span_bounds = Vec::new();
        let mut transitions = Vec::new();
        for line in lines {
            let parts: Vec<_> = line.split('\t').collect();
            let start = parts[1].parse().unwrap();
            let end = parts[2].parse().unwrap();
            match parts[0] {
                "S" => {
                    span_bounds.push((start, end));
                    span_keys.push(<&[_; 5]>::try_from(&parts[3..]).unwrap().map(keys));
                }
                "T" | "R" => {
                    assert_eq!(version, "2");
                    transitions.push((parts, start, end));
                }
                other => panic!("unknown row {other}"),
            }
        }
        let spans: Vec<_> = span_bounds
            .into_iter()
            .zip(&span_keys)
            .map(
                |((start, end), [normal, lateral, roll, target, accel])| Span {
                    start,
                    end,
                    normal,
                    lateral,
                    roll,
                    target,
                    accel,
                },
            )
            .collect();
        let pin_lists: Vec<_> = transitions
            .iter()
            .map(|(parts, _, _)| parts.get(6).map_or_else(Vec::new, |text| pins(text)))
            .collect();
        let (mut target, mut roll) = (Vec::new(), Vec::new());
        for ((parts, start, end), pins) in transitions.into_iter().zip(&pin_lists) {
            let ease = match parts.get(4).copied() {
                None | Some("linear") => Ease::Linear,
                Some("cubic") => Ease::Cubic {
                    bias: parts.get(5).map_or(0.0, |value| value.parse().unwrap()),
                },
                Some("custom") => Ease::Quartic {
                    seed: parts[5]
                        .split(':')
                        .map(|value| value.parse().unwrap())
                        .collect::<Vec<_>>()
                        .try_into()
                        .unwrap(),
                    pins,
                },
                other => panic!("unknown transition ease {other:?}"),
            };
            let lane = if parts[0] == "T" {
                &mut target
            } else {
                &mut roll
            };
            lane.push(Transition {
                start,
                end,
                destination: parts[3].parse().unwrap(),
                ease,
            });
        }
        let regions = build(&spans, &target, &roll).unwrap_or_else(|e| panic!("{name}: {e}"));
        let view = regions.view();
        let lanes = view.lanes();
        let mut compare = |actual: String| {
            assert_eq!(
                reference.next(),
                Some(actual.as_str()),
                "{name}: first differing row (left: pin; right: native)"
            );
        };
        for (lane, regions) in [
            ("pitch", lanes.pitch),
            ("yaw", lanes.yaw),
            ("roll", lanes.roll),
        ] {
            for region in regions {
                let (quantity, values) = region.prescription;
                compare(format!(
                    "{lane}\t{}\t{}\t{}\t{}",
                    quantity.label(),
                    region.start,
                    region.end,
                    samples(values)
                ));
            }
        }
        for region in lanes.speed {
            let Speed::Driven { target, accel } = region.prescription else {
                panic!("{name}: expected driven speed");
            };
            compare(format!(
                "speed\tspeedMps\t{}\t{}\t{}\t{}",
                region.start,
                region.end,
                samples(target),
                samples(accel)
            ));
        }
        let mut intents = vec![
            Intent {
                shape: Shape::Rates([0.0; 3]),
                energy: Energy::Free
            };
            spans.last().unwrap().end as usize
        ];
        resolve(lanes, &mut intents).unwrap_or_else(|e| panic!("{name}: {e}"));
        for (tick, intent) in intents.into_iter().enumerate() {
            let Intent {
                shape:
                    Shape::Forces {
                        normal,
                        lateral,
                        roll,
                    },
                energy: Energy::Driven { target, accel },
            } = intent
            else {
                panic!("{name} tick {tick}: expected force/driven intent");
            };
            compare(format!(
                "intent\t{tick}\t{normal}\t{lateral}\t{roll}\t{target}\t{accel}"
            ));
        }
    }
    assert_eq!(reference.next(), None);
    println!("v1-spans and v2-seams: native regions and intents match pin");
    legacy_spans::check();
}
