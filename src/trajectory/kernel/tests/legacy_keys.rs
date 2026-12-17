#![cfg(feature = "policy-test")]

#[path = "../../../authoring/legacy_keys.rs"]
mod legacy_keys;

use legacy_keys::{Ease, Pin, Sampler, SamplingKey};

const CASES: &str = include_str!("../../../../oracle/rust-core/legacy-key-cases.tsv");
const REFERENCE: &str = include_str!("../../../../oracle/rust-core/legacy-key-reference.tsv");

fn pins(key: &str) -> Vec<Pin> {
    key.split(',').nth(4).map_or_else(Vec::new, |pins| {
        pins.split('|')
            .map(|pin| {
                let (offset, value) = pin.split_once(':').unwrap();
                Pin {
                    offset: offset.parse().unwrap(),
                    value: value.parse().unwrap(),
                }
            })
            .collect()
    })
}

fn key<'a>(encoded: &str, pins: &'a [Pin]) -> SamplingKey<'a> {
    let mut fields = encoded.split(',');
    let tick = fields.next().unwrap().parse().unwrap();
    let value = fields.next().unwrap().parse().unwrap();
    let ease = match fields.next().unwrap() {
        "h" => Ease::Hold,
        "l" => Ease::Linear,
        "c" => Ease::Cubic {
            bias: fields.next().map_or(0.0, |bias| bias.parse().unwrap()),
        },
        "s" => Ease::Quartic {
            seed: fields
                .next()
                .unwrap()
                .split(':')
                .map(|p| p.parse().unwrap())
                .collect::<Vec<_>>()
                .try_into()
                .unwrap(),
            pins,
        },
        other => panic!("unknown ease {other}"),
    };
    SamplingKey { tick, value, ease }
}

#[test]
fn native_matches_pin_and_closed_forms() {
    let mut reference = REFERENCE.lines();
    let mut cases = CASES
        .lines()
        .filter(|line| !line.starts_with('#'))
        .peekable();
    while let Some(first) = cases.peek() {
        let (name, rest) = first.split_once('\t').unwrap();
        let (encoded, _) = rest.split_once('\t').unwrap();
        let pins: Vec<_> = encoded.split(';').map(pins).collect();
        let keys: Vec<_> = encoded
            .split(';')
            .zip(&pins)
            .map(|(s, pins)| key(s, pins))
            .collect();
        let mut sampler = Sampler::new(&keys);
        while let Some(line) = cases.next_if(|line| line.split_once('\t').unwrap().0 == name) {
            let fields: Vec<_> = line.split('\t').collect();
            let [_, repeated, tick, analytic, bound] = fields.as_slice() else {
                panic!("bad case: {line}")
            };
            assert_eq!(*repeated, encoded, "{name}: keys changed within case");
            let expected_line = reference.next().expect("missing pinned result");
            let pinned = expected_line
                .strip_prefix(&format!("{name}\t{tick}\t"))
                .unwrap_or_else(|| {
                    panic!("{name} tick {tick}: unexpected pinned row {expected_line}")
                });
            let actual = sampler.sample(tick.parse().unwrap());
            let bound: f64 = bound.parse().unwrap();
            for (source, expected, limit) in [
                ("analytic", *analytic, bound),
                ("pinned", pinned, 2.0 * bound),
            ] {
                let matches = match (actual, expected.parse::<f64>()) {
                    (Ok(value), Ok(expected)) if limit == 0.0 => {
                        value.to_bits() == expected.to_bits()
                    }
                    (Ok(value), Ok(expected)) => (value - expected).abs() <= limit,
                    (Err(error), Err(_)) => error.to_string() == expected,
                    _ => false,
                };
                assert!(
                    matches,
                    "{name} tick {tick} ({source}): expected {expected} ± {limit}, got {actual:?}"
                );
            }
        }
    }
    assert_eq!(reference.next(), None, "extra pinned results");
}
