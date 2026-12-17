//! Oracle transport for decoded legacy fields; no saved-document parser.
use crate::legacy_keys::{Ease, Pin, SamplingKey};
use crate::legacy_regions::{self, Handoff, LaneView, LegacyRegions, Span, Transition};
use kexedit_trajectory_kernel::{
    policy::{Energy, Intent, Shape},
    prescriptions::{resolve, Lanes, Region, Samples, Speed},
};
use std::fmt::Write;

/// Decode one fixture payload, then resolve the entire ride before returning.
pub fn decode(fields: &str, len: usize) -> Result<(String, Vec<Intent>), String> {
    let mut lines = fields.lines();
    let header: Vec<_> = lines.next().unwrap().split('\t').collect();
    match header.as_slice() {
        [version @ ("1" | "2")] => {
            let regions = keyed(version, lines).map_err(|e| e.to_string())?;
            compile(regions.view().lanes(), len, true)
        }
        [version @ ("3" | "4"), energy @ ..] => {
            let (end, regions) = constant(version, energy, lines);
            assert_eq!(end, len);
            compile(regions.lanes(), len, false)
        }
        _ => panic!("invalid version header"),
    }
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

fn compile(lanes: Lanes<'_>, len: usize, keyed: bool) -> Result<(String, Vec<Intent>), String> {
    let mut intents = vec![
        Intent {
            shape: Shape::Rates([0.0; 3]),
            energy: Energy::Free
        };
        len
    ];
    let mut rows = String::new();
    for (lane, regions) in [
        ("pitch", lanes.pitch),
        ("yaw", lanes.yaw),
        ("roll", lanes.roll),
    ] {
        for region in regions {
            let (quantity, values) = region.prescription;
            writeln!(
                rows,
                "{lane}\t{}\t{}\t{}\t{}",
                quantity.label(),
                region.start,
                region.end,
                samples(values)
            )
            .unwrap();
        }
    }
    for region in lanes.speed {
        let (start, end) = (region.start, region.end);
        match region.prescription {
            Speed::Free => writeln!(rows, "speed\tfree\t{start}\t{end}"),
            Speed::Driven { target, accel } => writeln!(
                rows,
                "speed\tspeedMps\t{start}\t{end}\t{}\t{}",
                samples(target),
                samples(accel)
            ),
        }
        .unwrap();
    }
    resolve(lanes, &mut intents).map_err(|e| e.to_string())?;
    // Keep the two pinned TSV layouts so no region or intent goldens change.
    for (tick, &Intent { shape, energy }) in intents.iter().enumerate() {
        let (kind, [x, y, z]) = match shape {
            Shape::Rates(values) => ("rates", values),
            Shape::Geometry(values) => ("geometry", values),
            Shape::Forces {
                normal,
                lateral,
                roll,
            } => ("forces", [normal, lateral, roll]),
        };
        if keyed && (kind != "forces" || !matches!(energy, Energy::Driven { .. })) {
            return Err(format!("tick {tick}: expected force/driven intent"));
        }
        write!(rows, "intent\t{tick}\t").unwrap();
        if !keyed {
            write!(rows, "{kind}\t").unwrap();
        }
        write!(rows, "{x}\t{y}\t{z}").unwrap();
        match energy {
            Energy::Free => writeln!(rows, "\tfree"),
            Energy::Driven { target, accel } => {
                if !keyed {
                    write!(rows, "\tdriven").unwrap();
                }
                writeln!(rows, "\t{target}\t{accel}")
            }
        }
        .unwrap();
    }
    Ok((rows, intents))
}

pub fn keyed<'a>(
    version: &str,
    lines: impl Iterator<Item = &'a str>,
) -> Result<LegacyRegions, crate::legacy_keys::NonfiniteSample> {
    let mut spans = Vec::new();
    let mut transitions = Vec::new();
    for line in lines {
        let parts: Vec<_> = line.split('\t').collect();
        let start = parts[1].parse().unwrap();
        let end = parts[2].parse().unwrap();
        match parts[0] {
            "S" => spans.push((
                start,
                end,
                <&[_; 5]>::try_from(&parts[3..]).unwrap().map(keys),
            )),
            "T" | "R" => {
                assert_eq!(version, "2");
                transitions.push((start, end, parts));
            }
            other => panic!("unknown row {other}"),
        }
    }
    let spans: Vec<_> = spans
        .iter()
        .map(
            |(start, end, [normal, lateral, roll, target, accel])| Span {
                start: *start,
                end: *end,
                normal,
                lateral,
                roll,
                target,
                accel,
            },
        )
        .collect();
    let pins: Vec<_> = transitions
        .iter()
        .map(|(_, _, parts)| {
            parts.get(6).map_or_else(Vec::new, |text| {
                text.split(',')
                    .map(|pin| {
                        let (offset, value) = pin.split_once(':').unwrap();
                        Pin {
                            offset: offset.parse().unwrap(),
                            value: value.parse().unwrap(),
                        }
                    })
                    .collect()
            })
        })
        .collect();
    let (mut target, mut roll) = (Vec::new(), Vec::new());
    for ((start, end, parts), pins) in transitions.iter().zip(&pins) {
        let ease = match parts.get(4).copied() {
            None | Some("linear") => Ease::Linear,
            Some("cubic") => Ease::Cubic {
                bias: parts.get(5).map_or(0.0, |n| n.parse().unwrap()),
            },
            Some("custom") => Ease::Quartic {
                seed: parts[5]
                    .split(':')
                    .map(|n| n.parse().unwrap())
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
            start: *start,
            end: *end,
            destination: parts[3].parse().unwrap(),
            ease,
        });
    }
    legacy_regions::build(&spans, &target, &roll)
}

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

pub fn constant<'a>(
    version: &str,
    energy: &[&str],
    rows: impl Iterator<Item = &'a str>,
) -> (usize, LaneView<'static>) {
    let parse = |s: &str| s.parse::<f64>().unwrap();
    let energy = match energy {
        ["free"] => Energy::Free,
        ["driven", target, accel] => Energy::Driven {
            target: parse(target),
            accel: parse(accel),
        },
        _ => panic!("invalid energy fixture"),
    };
    let spans: Vec<_> = rows
        .map(|line| {
            let parts: Vec<_> = line.split('\t').collect();
            let [kind, start, end, x, y, z] = parts.try_into().unwrap();
            (
                kind,
                start.parse::<usize>().unwrap(),
                end.parse::<usize>().unwrap(),
                [parse(x), parse(y), parse(z)],
            )
        })
        .collect();
    let length = spans.last().unwrap().2;
    let view = match (version, spans.as_slice()) {
        ("3", [("body-rates", 0, end, rates)]) => legacy_regions::body_rates(*end, *rates, energy),
        ("4", _) => {
            let spans: Vec<_> = spans
                .iter()
                .map(|&(kind, start, end, values)| Region {
                    start,
                    end,
                    prescription: match kind {
                        "forces" => Handoff::Forces(values),
                        "geometry" => Handoff::Geometry(values),
                        _ => panic!("invalid v4 span {kind}"),
                    },
                })
                .collect();
            legacy_regions::handoffs(&spans, energy)
        }
        _ => panic!("spans do not match version {version}"),
    };
    (length, view)
}
