#![cfg(feature = "policy-test")]

use kexedit_trajectory_kernel::shapes::{Shape, ShapeParams};

// Only for the two sine interior fixtures; see oracle/rust-core/shapes.md.
const SINE_BOUND: f64 = 1.0 / (1_u64 << 44) as f64;

fn compare(label: &str, actual: f64, expected: f64, bound: f64) {
    if bound == 0.0 {
        assert!(
            actual.to_bits() == expected.to_bits(),
            "{label}: expected {expected:?} exactly, got {actual:?}"
        );
    } else {
        assert!(
            (actual - expected).abs() <= bound,
            "{label}: expected {expected:?} ± {bound}, got {actual:?}"
        );
    }
}

#[test]
fn pinned_samples_and_diagnostics() {
    let cases = include_str!("../../../../oracle/rust-core/shape-cases.tsv");
    let reference = include_str!("../../../../oracle/rust-core/shape-reference.tsv");
    assert_eq!(cases.lines().count(), reference.lines().count());
    for (case, expected) in cases.lines().zip(reference.lines()) {
        let fields: Vec<_> = case.split('\t').collect();
        let [name, id, params, u, from, to] = fields[..] else {
            panic!("invalid fixture: {case}");
        };
        let (reference_name, expected) = expected.split_once('\t').unwrap();
        assert_eq!(name, reference_name);
        let number = |text: &str| text.parse::<f64>().unwrap();
        // Adapt fixture fields, not saved documents. Only pairs of numeric
        // elements can reach ShapeParams::Pair, even if not finite.
        let params = match params {
            "null" => ShapeParams::Null,
            other => match other
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .and_then(|s| s.split_once(','))
                .map(|(a, b)| (a.parse(), b.parse()))
            {
                Some((Ok(a), Ok(b))) => ShapeParams::Pair([a, b]),
                _ => ShapeParams::Other,
            },
        };
        let (u, from, to) = (number(u), number(from), number(to));
        let actual = Shape::new(id, params).and_then(|shape| {
            shape.check_endpoints(from, to)?;
            Ok(shape.sample(u, from, to))
        });
        match actual {
            Ok(value) => {
                let expected = expected
                    .parse()
                    .unwrap_or_else(|_| panic!("{name}: expected {expected}, got {value:?}"));
                let bound = if id == "sineInOut" && matches!(u, 0.25 | 0.75) {
                    SINE_BOUND
                } else {
                    0.0
                };
                compare(name, value, expected, bound);
            }
            Err(error) => assert_eq!(format!("error: {error}"), expected, "{name}"),
        }
    }
}

#[test]
fn independent_asymmetric_samples() {
    let root_two = std::f64::consts::SQRT_2;
    // Closed-form polynomial/Bernstein values and cosine quarter angles;
    // these expectations are not read from the pin or computed by the sampler.
    for (id, params, expected, bound) in [
        ("linear", ShapeParams::Null, [0.0, 4.0], 0.0),
        ("smoothstep", ShapeParams::Null, [-0.75, 4.75], 0.0),
        (
            "sineInOut",
            ShapeParams::Null,
            [2.0 - 2.0 * root_two, 2.0 + 2.0 * root_two],
            SINE_BOUND,
        ),
        ("quadIn", ShapeParams::Null, [-1.5, 2.5], 0.0),
        ("quadOut", ShapeParams::Null, [1.5, 5.5], 0.0),
        (
            "smootherstep",
            ShapeParams::Null,
            [-75.0 / 64.0, 331.0 / 64.0],
            0.0,
        ),
        (
            "bezier",
            ShapeParams::Pair([10.0, -4.0]),
            [93.0 / 32.0, 71.0 / 32.0],
            0.0,
        ),
    ] {
        let shape = Shape::new(id, params).unwrap();
        for (u, expected) in [0.25, 0.75].into_iter().zip(expected) {
            compare(
                &format!("analytic {id} at {u}"),
                shape.sample(u, -2.0, 6.0),
                expected,
                bound,
            );
        }
    }
}
