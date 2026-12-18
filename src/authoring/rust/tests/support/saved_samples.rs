use kexedit_authoring::{SampledPrescription, open_saved_ride};
use kexedit_trajectory_kernel::{observation::extrema, publication::Verdict};
use serde_json::Value;

const PIN: &str = include_str!("../../../../../oracle/rust-core/saved-samples-reference.jsonl");

fn number(actual: f64, expected: &Value, rounded: bool, field: &str) {
    let expected = expected.as_f64().unwrap();
    if actual.to_bits() != expected.to_bits() {
        assert!(
            rounded
                && actual != 0.0
                && expected != 0.0
                && (actual - expected).abs() <= 2f64.powi(-40),
            "{field}: expected {expected:?}, got {actual:?}"
        );
    }
}

pub(crate) fn check() {
    for line in PIN.lines() {
        let case: Value = serde_json::from_str(line).unwrap();
        let name = format!("v{} {}", case["version"], case["name"].as_str().unwrap());
        let ride = open_saved_ride(case["text"].as_str().unwrap()).unwrap();
        for request in case["samples"].as_array().unwrap() {
            let tick = request["tick"].as_i64().unwrap();
            let result = ride.sample(tick);
            if let Some(error) = request["error"].as_str() {
                assert_eq!(result, Err(error.into()), "{name} tick {tick} range");
                continue;
            }
            let samples = result.unwrap_or_else(|error| panic!("{name} tick {tick}: {error}"));
            for (i, (lane, sample)) in ["pitch", "yaw", "roll", "speed"]
                .into_iter()
                .zip(samples)
                .enumerate()
            {
                let label = format!("{name} tick {tick} {lane}");
                let expected = &request["lanes"][i];
                let rounded = request["rounded"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r == lane);
                let quantity = match sample {
                    SampledPrescription::Free => "free",
                    SampledPrescription::Angular { quantity, .. } => quantity,
                    SampledPrescription::Driven { .. } => "speedMps",
                };
                assert_eq!(quantity, expected["quantity"], "{label} quantity");
                match sample {
                    SampledPrescription::Free => (),
                    SampledPrescription::Angular { value, .. } => {
                        number(value, &expected["value"], rounded, &label)
                    }
                    SampledPrescription::Driven {
                        target,
                        acceleration_limit,
                    } => {
                        number(
                            target,
                            &expected["value"],
                            rounded,
                            &format!("{label} target"),
                        );
                        number(
                            acceleration_limit,
                            &expected["accelerationLimit"],
                            false,
                            &format!("{label} acceleration limit"),
                        );
                    }
                }
            }
        }
        if let Some(expected) = case.get("extremes") {
            let solved = ride.solve().unwrap();
            let t = &solved.prefix.trajectory;
            assert!(matches!(t.verdict, Verdict::Complete), "{name} verdict");
            assert_eq!(t.end_tick(), 6, "{name} end tick");
            // Vertical straight at 100 Hz: trapezoids with endpoint speeds
            // [1,2,2,1,0,0,0] travel 0.055 m by tick 4 and then hold.
            for (tick, height, speed) in [
                (1, 0.015, 2.0),
                (2, 0.035, 2.0),
                (4, 0.055, 0.0),
                (5, 0.055, 0.0),
                (6, 0.055, 0.0),
            ] {
                assert_eq!(
                    (t.rows[tick].position[1], t.rows[tick].speed),
                    (height, speed),
                    "{name} row {tick}"
                );
            }
            let e = extrema(&t.rows, t.constants.g).unwrap();
            for (field, range) in [
                ("height", e.height),
                ("speed", e.speed),
                ("normal", e.normal),
                ("lateral", e.lateral),
            ] {
                for (side, bound) in [("min", range.min), ("max", range.max)] {
                    let expected = &expected[field][side];
                    let label = format!("{name} {field} {side}");
                    assert_eq!(
                        Some(bound.tick as u64),
                        expected["tick"].as_u64(),
                        "{label} tick"
                    );
                    number(bound.value, &expected["value"], false, &label);
                }
            }
        }
    }
}
